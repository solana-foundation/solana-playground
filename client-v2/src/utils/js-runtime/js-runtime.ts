import { createLogger } from "@/shared/lib/logger";

import { PgCommon } from "../common";
import { PgConnection } from "../connection";
import { PgProgramInfo } from "../program-info";
import { PgTerminal } from "../terminal";
import { PgWallet } from "../wallet";
import { signRequestWith } from "../wallet/sign-bridge";
import { RunBusyError } from "./busy";
import { formatOutputFor } from "./output";
import { serveSandboxWith } from "./page-channel";
import { prepareCode } from "./prepare-code";
import type { SandboxWallet, ToSandbox } from "./protocol";
import { relayRpcWith, sendEncodedOnPage } from "./rpc-relay";
import {
  connectWith,
  HANDSHAKE_GRACE_MS,
  isSlowNetwork,
  LOAD_TIMEOUT_MS,
  RELOADED_ERROR,
  SANDBOX_URL,
  SLOW_LOAD_MS,
  SLOW_LOAD_NOTICE,
  watchReloadsOf,
} from "./sandbox-frame";

const log = createLogger("js-runtime:sandbox");

/** Options to use when running a script/test */
interface ExecuteParams {
  /** Name of the file to execute */
  fileName: string;
  /** JS/TS code to execute */
  code: string;
  /** Whether to run the script as a test */
  isTest: boolean;
}

/**
 * How a run ended: the first uncaught error of a script, or how many of a
 * test file's tests failed, if any
 */
export type RunResult = { ok: true } | { ok: false; error: string };

/** What is running now, if anything */
type Running = "client" | "tests" | undefined;

/**
 * Runs project code for `run` and `test` in a sandboxed frame
 * (`runtime.html`, `sandbox="allow-scripts"`): an opaque origin with no
 * access to the page, its storage or the wallet's keys. The page transpiles
 * the code, sends it with the IDL, the program id, the endpoint and the
 * wallets' public keys, prints what the sandbox prints, signs what it asks
 * to have signed and carries out its RPC requests (`page-channel.ts`).
 */
export class PgJsRuntime {
  /**
   * Run or test JS/TS code.
   *
   * @param params client parameters
   * @throws {RunBusyError} when a client or tests are already running
   */
  static async execute({
    fileName,
    code,
    isTest,
  }: ExecuteParams): Promise<RunResult> {
    if (this._running === "client") {
      throw new RunBusyError(
        isTest
          ? "Please wait for client to finish."
          : "Client is already running!"
      );
    }
    if (this._running === "tests") {
      throw new RunBusyError(
        isTest
          ? "Tests are already running!"
          : "Please wait for tests to finish."
      );
    }

    this._running = isTest ? "tests" : "client";
    try {
      PgTerminal.println(`  ${fileName}:`);

      // `describe` is only available when as test
      if (isTest && !code.includes("describe")) {
        throw new Error(
          `Tests must use '${PgTerminal.bold(
            "describe"
          )}' function. Use '${PgTerminal.bold(
            "run"
          )}' command to run the script.`
        );
      }

      // Under the key-origin provider the wallet may still be loading, and
      // `pg.wallet` is built from `current`
      await PgWallet.untilCurrent();
      const run = this._runMessage(prepareCode(code), isTest);
      const { port, reloaded, stopWatching } = await this._openSandbox();
      const ended = serveSandboxWith({
        print: ({ level, text }) => {
          const line = formatOutputFor(level)(text);
          if (line !== undefined) PgTerminal.println(line);
        },
        sign: async (request) => {
          const reply = await signRequestWith(() =>
            PgWallet.getConnectedWallets()
          )(request);
          if ("error" in reply)
            log.warn(`sign request refused: ${reply.error}`);
          return reply;
        },
        rpc: relayRpcWith(() => window.fetch)(sendEncodedOnPage)(
          window.location.origin
        ),
      })(port);
      port.postMessage(run);
      let error: string | undefined;
      try {
        // A frame that loads another document drops the run's sandbox,
        // which then never posts `end`
        const outcome = await Promise.race([
          ended.then((ending) => ({ ended: true as const, error: ending })),
          reloaded.then(() => ({ ended: false as const })),
        ]);
        if (!outcome.ended) {
          port.close();
          throw new Error(RELOADED_ERROR);
        }
        error = outcome.error;
        // Kept open until the next run replaces the frame: a callback the
        // code did not await may still print, sign or call the cluster, as
        // in the old runtime
        this._lastPort = port;
      } finally {
        stopWatching();
      }

      if (!isTest) PgTerminal.println("");
      return error === undefined ? { ok: true } : { ok: false, error };
    } finally {
      this._running = undefined;
    }
  }

  /** The `run` message: the code and what `pg` is built from */
  private static _runMessage(code: string, isTest: boolean): ToSandbox {
    const current = PgWallet.current;
    const wallets: SandboxWallet[] = current
      ? PgWallet.getConnectedWallets().map((wallet) => ({
          name: wallet.name,
          key: PgCommon.toCamelCase(wallet.name),
          publicKey: wallet.publicKey.toBase58(),
          isPg: !!wallet.isPg,
        }))
      : [];
    const currentIndex = current
      ? wallets.findIndex(
          (wallet) => wallet.publicKey === current.publicKey.toBase58()
        )
      : -1;

    const idl = PgProgramInfo.callableIdl() ?? undefined;
    const isIdlRefused = PgProgramInfo.readIdl()?.kind === "refused";
    // A refused IDL still names the program, so its names can say why
    const refusedName = (
      PgProgramInfo.idl as { metadata?: { name?: unknown } } | null
    )?.metadata?.name;
    const snakeCaseName =
      idl?.name ??
      (isIdlRefused && typeof refusedName === "string"
        ? refusedName
        : undefined);
    const workspaceNames = snakeCaseName
      ? Array.from(
          new Set([
            PgCommon.toPascalFromSnake(snakeCaseName), // default before 0.29.0
            PgCommon.toCamelFromSnake(snakeCaseName),
            PgCommon.toKebabFromSnake(snakeCaseName),
            snakeCaseName,
          ])
        )
      : [];

    return {
      type: "run",
      code,
      isTest,
      idl,
      noIdl: PgProgramInfo.noCallableIdlMessage(),
      isIdlRefused,
      workspaceNames,
      programId: PgProgramInfo.pk?.toBase58(),
      endpoint: PgConnection.current.rpcEndpoint,
      commitment: PgConnection.current.commitment ?? "confirmed",
      wallets,
      current: currentIndex === -1 ? undefined : currentIndex,
    };
  }

  /**
   * Loads a fresh sandbox and opens its private channel. Every run gets a
   * new frame and the last one is removed first, so no run sees another's
   * globals, and the last run's code, gone with its frame, cannot answer the
   * handshake meant for this one: a reused frame keeps its window, which the
   * handshake's `source` check would accept from the old document too.
   *
   * @returns the page's side of the channel, a promise that resolves if the
   * frame loads another document during the run, and what stops watching
   */
  private static async _openSandbox() {
    // The previous run's frame is about to be replaced
    this._lastPort?.close();
    this._lastPort = undefined;
    this._frame?.remove();
    const frame = this._createFrame();
    // Watched before the frame is pointed at the sandbox, so the sandbox's
    // own `load` is the first one counted
    const reloads = watchReloadsOf(frame);
    const connected = connectWith(window)(SLOW_LOAD_MS)(LOAD_TIMEOUT_MS)(
      HANDSHAKE_GRACE_MS
    )(() => PgTerminal.println(PgTerminal.info(SLOW_LOAD_NOTICE)))({
      window: () => frame.contentWindow,
      element: frame,
    });
    frame.src = SANDBOX_URL;
    // Attached only now, with its `src` set: a frame attached without one
    // loads `about:blank` first, which would count as a reload
    document.body.appendChild(frame);
    try {
      const port = await connected;
      return { port, reloaded: reloads.reloaded, stopWatching: reloads.stop };
    } catch (error) {
      reloads.stop();
      // A slow network is the user's to retry, and too common to page anyone
      // as an error; a runtime that arrived and did not start is ours
      if (isSlowNetwork(error)) log.warn(error, { report: true });
      else log.error(error, { report: true });
      throw error;
    }
  }

  /** The sandbox's frame, not yet attached to the page */
  private static _createFrame() {
    const frame = document.createElement("iframe");
    // Scripts only: no same-origin access, top-level navigation, popups
    // or forms, so the frame's origin is opaque
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("aria-hidden", "true");
    frame.title = "Project code runtime";
    frame.style.display = "none";
    this._frame = frame;
    return frame;
  }

  /** What is running now */
  private static _running: Running;

  /** The channel of the last run that ended, served until the next run */
  private static _lastPort: MessagePort | undefined;

  /** The current run's frame, or the last run's until the next one */
  private static _frame: HTMLIFrameElement | undefined;
}
