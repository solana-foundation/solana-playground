import type { Connection, Keypair, PublicKey } from "@solana/web3.js";

import { createLogger, toError } from "@/shared/lib/logger";

import { READ_LIMIT_MS, waitFor, withinFor } from "../bounded";
import {
  CONFIRM_INTERVAL_MS,
  CONFIRM_LIMIT_MS,
  KoraUnconfirmedError,
} from "./confirm";
import { getCloseBufferInstruction } from "./instructions";
import type { senderWith } from "./send";
import { KoraRefusedError } from "./transport";

const log = createLogger("deploy:kora-buffer");

export const CLOSED_BUFFER_LINE = "Closed the unfinished buffer.";

/** Closes sent before the buffer is left to the team, {@link CLOSE_BACKOFF_MS} apart at first, then twice as long each time */
const MAX_CLOSE_ATTEMPTS = 4;
const CLOSE_BACKOFF_MS = 1000;

/**
 * What a run knows of its buffer, and so of who has to close it.
 *
 * - `none`: no create was sent.
 * - `mayExist`: a create left for the deployer, and may still land until its
 *   blockhash expires.
 * - `exists`: the create landed.
 * - `handedOff`: the final transaction left, and closes the buffer when it
 *   lands. Past this a stop cannot undo the deploy.
 * - `consumed`: the final transaction landed.
 *
 * `lastValidBlockHeight` is the last height the transaction that left is good for.
 */
export type BufferState =
  | { kind: "none" }
  | { kind: "mayExist"; lastValidBlockHeight: number }
  | { kind: "exists" }
  | { kind: "handedOff"; lastValidBlockHeight: number }
  | { kind: "consumed" };

/** Whether the final transaction may still land and take the buffer, though the run ended with `error` */
export const mayBeConsumedBy = (error: unknown) => (buffer: BufferState) =>
  buffer.kind === "handedOff" && error instanceof KoraUnconfirmedError;

/** Whether a create that left never landed for certain: the deployer refused it, and so sent nothing */
const isCreateRefusedBy = (error: unknown) => (buffer: BufferState) =>
  buffer.kind === "mayExist" &&
  error instanceof KoraRefusedError &&
  error.kind !== "unreachable";

/** Whether a run that ended with `error` has to close its buffer */
export const shouldCloseAfter = (error: unknown) => (buffer: BufferState) =>
  buffer.kind !== "none" &&
  buffer.kind !== "consumed" &&
  !isCreateRefusedBy(error)(buffer) &&
  !mayBeConsumedBy(error)(buffer);

interface CloseDeps {
  connection: Pick<Connection, "getBlockHeight">;
  /** Buffers are read here: a provider's RPC may answer no account for one that exists */
  bufferConnection: Pick<Connection, "getAccountInfo">;
  payer: PublicKey;
  onLine(line: string): void;
  sendConfirmedWith: ReturnType<
    ReturnType<typeof senderWith>
  >["sendConfirmedWith"];
}

/** The run's stop must not cut the close short */
const never = new AbortController().signal;

const isHeldWith =
  (connection: CloseDeps["bufferConnection"]) => async (buffer: PublicKey) =>
    Boolean(
      await withinFor(READ_LIMIT_MS)(
        connection.getAccountInfo(buffer, "confirmed")
      )
    );

/**
 * Whether the create landed: the buffer shows, or the create's blockhash
 * expired without it. The deployer answers once it sent, so one read may come
 * before the create does.
 *
 * @throws {Error} when devnet tells neither in time
 */
const hasLandedWith =
  (deps: CloseDeps) =>
  async (buffer: PublicKey, lastValidBlockHeight: number) => {
    const isHeld = isHeldWith(deps.bufferConnection);
    const deadline = Date.now() + CONFIRM_LIMIT_MS;
    while (Date.now() < deadline) {
      try {
        // The height first: a buffer absent after it passed the expiry never comes
        const height = await withinFor(READ_LIMIT_MS)(
          deps.connection.getBlockHeight()
        );
        if (await isHeld(buffer)) return true;
        if (height > lastValidBlockHeight) return false;
      } catch (e) {
        log.debug("could not read whether the buffer exists; reading again", {
          context: { error: toError(e).message },
        });
      }
      await waitFor(never)(CONFIRM_INTERVAL_MS);
    }
    throw new Error("devnet did not tell whether the buffer was created");
  };

/** Whether another close may do what `error` ended: a rate limit, a lost answer or an unread outcome */
const isWorthRetrying = (error: unknown) =>
  error instanceof KoraUnconfirmedError ||
  (error instanceof KoraRefusedError &&
    (error.kind === "rate-limit" || error.kind === "unreachable"));

/** Send the close until it lands; one whose answer was lost is done once the buffer is gone */
const sendCloseWith = (deps: CloseDeps) => async (buffer: Keypair) => {
  for (let attempt = 1; ; attempt++) {
    try {
      await deps.sendConfirmedWith(never)(() => undefined)({
        instructions: [
          getCloseBufferInstruction({
            buffer: buffer.publicKey,
            payer: deps.payer,
          }),
        ],
        keypairs: [buffer],
        isOwnerSigned: false,
      });
      return;
    } catch (e) {
      if (attempt >= MAX_CLOSE_ATTEMPTS || !isWorthRetrying(e)) throw e;
      log.info("the buffer's close failed; it is sent again", {
        context: { attempt, error: toError(e).message },
      });
      await waitFor(never)(CLOSE_BACKOFF_MS * 2 ** (attempt - 1));
      if (!(await isHeldWith(deps.bufferConnection)(buffer.publicKey))) return;
    }
  }
};

/**
 * Close `buffer` through the paymaster, whose SOL it holds. A buffer whose
 * create never landed needs none; a failure is reported, not thrown.
 */
export const closeBufferWith =
  (deps: CloseDeps) => async (buffer: Keypair, state: BufferState) => {
    try {
      if (
        state.kind === "mayExist" &&
        !(await hasLandedWith(deps)(
          buffer.publicKey,
          state.lastValidBlockHeight
        ))
      ) {
        return;
      }
      await sendCloseWith(deps)(buffer);
      deps.onLine(CLOSED_BUFFER_LINE);
    } catch (e) {
      // The paymaster's SOL stays in the buffer: the team must hear of it
      log.error("could not close the unfinished buffer", {
        report: true,
        context: {
          buffer: buffer.publicKey.toBase58(),
          error: toError(e).message,
        },
      });
    }
  };
