import type { Connection, TransactionInstruction } from "@solana/web3.js";
import { Keypair, Transaction } from "@solana/web3.js";

import type { DeployResult } from "@/commands/deploy/run";
import { PgDeployRun } from "@/commands/deploy/run";
import { deployStoppedLine } from "@/commands/deploy/stopped";
import {
  DEVNET,
  fetchClusterByGenesisHash,
  getKnownCluster,
  isDevnet,
  UnknownClusterError,
} from "@/entities/cluster";
import { createLogger, toError } from "@/shared/lib/logger";
import type { Wallet } from "@/utils";
import { StoppedError, throwIfStopped } from "@/utils/stopped";

import {
  CLOSED_PROGRAM_SENTENCE,
  fetchProgramStateWith,
  OWN_AUTHORITY_SENTENCE,
} from "../path";
import {
  getCloseBufferInstruction,
  getCreateBufferInstructions,
  getDeployInstructions,
  getRegisterInstruction,
  getUpgradeInstruction,
  getWriteInstruction,
} from "./instructions";
import { fetchRegistryOwnerWith } from "./registry";
import type { KoraTransport } from "./transport";
import { writeBufferWith } from "./writer";

const log = createLogger("deploy:kora-flow");

export const DEVNET_ONLY_SENTENCE = "Kora deploys run on devnet only.";

export const NOT_OWNER_SENTENCE =
  "Only the wallet that first deployed this program can upgrade it.";

export const CLOSED_BUFFER_LINE = "Closed the unfinished buffer.";

/** How long a custom RPC's genesis read may take before the deploy is refused */
const CLUSTER_READ_MS = 15_000;

/** A blockhash is reused for this long: the writes are many, and a blockhash lives about a minute */
const BLOCKHASH_REUSE_MS = 20_000;

/** `kora-deploy` polls a signature 120 times, 500 ms apart (`await_tx`) */
const CONFIRM_POLLS = 120;
const CONFIRM_INTERVAL_MS = 500;

/** What the flow reads and sends through: a connection with these calls */
export type KoraConnection = Pick<
  Connection,
  | "rpcEndpoint"
  | "getAccountInfo"
  | "getLatestBlockhash"
  | "getMinimumBalanceForRentExemption"
  | "getSignatureStatuses"
>;

/** What the flow asks of a wallet: its address, and a partial signature on a legacy transaction it does not pay for */
export type KoraWallet = Pick<Wallet, "publicKey" | "signTransaction">;

/** What stays the same across Kora deploys of one session */
export interface KoraDeployDeps {
  transport: KoraTransport;
  /** Sends are confirmed, rent and the program read, on this connection; its cluster is the one checked */
  connection: KoraConnection;
  /** The connection the buffer is read back through (`PgConnection.getReadBufferConnection(connection)`) */
  bufferConnection: Pick<Connection, "getAccountInfo">;
  /** The current wallet: it owns what is deployed, signs the registration and the upgrade, and pays nothing */
  wallet: KoraWallet;
  /** A line for the terminal, such as {@link CLOSED_BUFFER_LINE} */
  onLine(line: string): void;
}

/** One deploy */
export interface KoraDeployInput {
  /** The grant's `user_id`, carried by every request */
  userId: string;
  /** The program id: a new one deploys it, one deployed through Kora upgrades it */
  programKeypair: Keypair;
  bytes: Uint8Array;
  /** Aborts the run: it closes its buffer and ends with a `StoppedError` */
  signal: AbortSignal;
}

/** `read`, or a rejection once `ms` pass */
const withinFor =
  (ms: number) =>
  <T>(read: Promise<T>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer in ${ms / 1000} s`)),
        ms
      );
    });
    return Promise.race([read, timedOut]).finally(() => clearTimeout(timer));
  };

/**
 * Whether the connection's endpoint serves devnet: known by its URL, else read
 * from its genesis hash. A network of its own, or an endpoint that does not
 * answer, is not devnet: nothing is sent to the deployer for it.
 */
const isDevnetEndpoint = async (endpoint: string) => {
  const known = getKnownCluster(endpoint);
  if (known) return isDevnet(known);
  try {
    const cluster = await withinFor(CLUSTER_READ_MS)(
      fetchClusterByGenesisHash(endpoint)
    );
    return isDevnet(cluster);
  } catch (e) {
    if (!(e instanceof UnknownClusterError)) {
      log.warn("could not read the endpoint's network; Kora deploy refused", {
        context: { error: toError(e).message },
      });
    }
    return false;
  }
};

/** Sleeps `ms`, ending early once `signal` aborts */
const waitFor = (signal: AbortSignal) => (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });

/**
 * Wait until the cluster confirms `signature`, as `kora-deploy` does after each
 * send: the deployer answers once it sent, not once it landed. Throws when the
 * transaction failed, and when it did not land in time. Returns early, quietly,
 * once `signal` aborts.
 */
const confirmWith =
  (connection: Pick<KoraConnection, "getSignatureStatuses">) =>
  (signal: AbortSignal) =>
  async (signature: string) => {
    const wait = waitFor(signal);
    for (let poll = 0; poll < CONFIRM_POLLS; poll++) {
      if (signal.aborted) return;
      try {
        const { value } = await connection.getSignatureStatuses([signature]);
        const status = value[0];
        if (status?.err) {
          throw new Error(
            `Transaction ${signature} failed: ${JSON.stringify(status.err)}`
          );
        }
        const level = status?.confirmationStatus;
        if (level === "confirmed" || level === "finalized") return;
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("Transaction ")) throw e;
        log.debug("could not read a signature's status; reading it again", {
          context: { error: toError(e).message },
        });
      }
      await wait(CONFIRM_INTERVAL_MS);
    }
    if (signal.aborted) return;
    throw new Error(`Timed out waiting for transaction ${signature}`);
  };

/** A transaction of the flow: what it runs, who signs it besides the payer and the wallet, and whether the wallet signs */
interface Step {
  instructions: TransactionInstruction[];
  /** Keypairs of the run: the buffer, the program */
  keypairs: Keypair[];
  /** The wallet is an owner signer of an instruction (Register, Upgrade) */
  isOwnerSigned: boolean;
}

/**
 * Run a Kora deploy: a first deploy of a program no account holds on devnet, or
 * an upgrade of one the paymaster is the authority of (design D4).
 *
 * A first deploy creates a buffer with the payer as rent payer and authority,
 * writes the binary into it, and deploys it with the wallet registered as the
 * program's owner, in one transaction. An upgrade writes a buffer and sends
 * `Upgrade`, signed by the wallet: the loader resizes the program data to the
 * new binary from the buffer's rent (SIMD-0433), so no extend comes first, and
 * the deployer has none it accepts (`ExtendProgramChecked` was removed from
 * the loader, and its plugin refuses plain `ExtendProgram`). A run that fails or is stopped after its buffer exists
 * closes the buffer through the paymaster.
 *
 * It reports through `PgDeployRun.update`; the caller begins and resets the
 * run. Fixed dependencies come first so a caller binds them once.
 *
 * @returns the deploy or upgrade signature; `cost` is 0, since the paymaster pays
 * @throws {StoppedError} when `signal` aborts
 * @throws {KoraRefusedError} when the deployer refuses or does not answer
 * @throws {Error} with a sentence of the spec when the cluster is not devnet,
 * the program is closed, or the wallet may not upgrade it
 */
export const runKoraDeployWith =
  (deps: KoraDeployDeps) =>
  async (input: KoraDeployInput): Promise<DeployResult> => {
    const { transport, connection, bufferConnection, wallet, onLine } = deps;
    const { userId, programKeypair, bytes, signal } = input;
    const stopLine = deployStoppedLine({ state: "none" });
    const checkStop = () => throwIfStopped(signal, stopLine);

    // Before any request to the deployer
    if (!(await isDevnetEndpoint(connection.rpcEndpoint))) {
      throw new Error(DEVNET_ONLY_SENTENCE);
    }
    checkStop();

    const payer = await transport.getPayer();
    const program = programKeypair.publicKey;
    const state = await fetchProgramStateWith(connection)(program);
    if (state.kind === "closed") throw new Error(CLOSED_PROGRAM_SENTENCE);

    const isUpgrade = state.kind === "deployed";
    if (state.kind === "deployed") {
      if (!state.authority?.equals(payer)) {
        throw new Error(OWN_AUTHORITY_SENTENCE);
      }
      const owner = await fetchRegistryOwnerWith(connection)(program);
      if (!owner?.equals(wallet.publicKey)) throw new Error(NOT_OWNER_SENTENCE);
    }
    checkStop();

    let blockhash: { value: string; at: number } | undefined;
    const getBlockhash = async () => {
      const now = Date.now();
      if (blockhash && now - blockhash.at < BLOCKHASH_REUSE_MS) {
        return blockhash.value;
      }
      const latest = await connection.getLatestBlockhash();
      blockhash = { value: latest.blockhash, at: now };
      return latest.blockhash;
    };

    /** Build, sign with the keypairs and, when it owns an instruction, the wallet, and hand it to the deployer */
    const send = async (step: Step) => {
      const transaction = new Transaction({
        feePayer: payer,
        recentBlockhash: await getBlockhash(),
      }).add(...step.instructions);
      if (step.keypairs.length > 0) transaction.partialSign(...step.keypairs);
      let signed = transaction;
      if (step.isOwnerSigned) {
        signed = await wallet.signTransaction(transaction);
        // A wallet may hand back a transaction of its own: the run's keypairs sign it again, with the same signatures
        if (step.keypairs.length > 0) signed.partialSign(...step.keypairs);
      }
      // The payer's signature slot stays empty: the deployer fills it
      const base64 = signed
        .serialize({ requireAllSignatures: false, verifySignatures: false })
        .toString("base64");
      return transport.signAndSend(base64, userId);
    };

    const confirm = confirmWith(connection)(signal);
    const buffer = Keypair.generate();
    let bufferMayExist = false;
    let isConsumed = false;

    const closeBuffer = async () => {
      try {
        const signature = await send({
          instructions: [
            getCloseBufferInstruction({ buffer: buffer.publicKey, payer }),
          ],
          keypairs: [buffer],
          isOwnerSigned: false,
        });
        // The run's stop must not cut the close short
        await confirmWith(connection)(new AbortController().signal)(signature);
        onLine(CLOSED_BUFFER_LINE);
      } catch (e) {
        log.warn("could not close the unfinished buffer", {
          context: {
            buffer: buffer.publicKey.toBase58(),
            error: toError(e).message,
          },
        });
      }
    };

    try {
      PgDeployRun.update({ step: "buffer", percent: 0, upgrade: isUpgrade });

      const bufferLamports = await connection.getMinimumBalanceForRentExemption(
        37 + bytes.length
      );
      const createSignature = await send({
        instructions: getCreateBufferInstructions({
          payer,
          buffer: buffer.publicKey,
          lamports: bufferLamports,
          programLen: bytes.length,
        }),
        keypairs: [buffer],
        isOwnerSigned: false,
      });
      // The deployer sent it: the buffer may exist from here on
      bufferMayExist = true;
      await confirm(createSignature);
      checkStop();

      PgDeployRun.update({ step: "write", percent: 0 });
      await writeBufferWith({
        send: (chunk) =>
          send({
            instructions: [
              getWriteInstruction({
                buffer: buffer.publicKey,
                payer,
                offset: chunk.offset,
                bytes: chunk.bytes,
              }),
            ],
            keypairs: [buffer],
            isOwnerSigned: false,
          }),
        confirm,
        fetchBufferData: async () =>
          (
            await bufferConnection.getAccountInfo(buffer.publicKey)
          )?.data,
        onProgress: (written, total) =>
          PgDeployRun.update({
            step: "write",
            percent: Math.floor((100 * written) / total),
          }),
        signal,
      })(bytes);
      checkStop();

      PgDeployRun.update({ step: "deploy", percent: 100 });
      const finalStep: Step = isUpgrade
        ? {
            instructions: [
              getUpgradeInstruction({
                payer,
                program,
                buffer: buffer.publicKey,
                owner: wallet.publicKey,
              }),
            ],
            keypairs: [buffer],
            isOwnerSigned: true,
          }
        : {
            instructions: [
              ...getDeployInstructions({
                payer,
                program,
                buffer: buffer.publicKey,
                programLamports:
                  await connection.getMinimumBalanceForRentExemption(36),
                maxDataLen: bytes.length,
              }),
              getRegisterInstruction({
                payer,
                program,
                owner: wallet.publicKey,
              }),
            ],
            keypairs: [programKeypair, buffer],
            isOwnerSigned: true,
          };
      const signature = await send(finalStep);
      // A stop now cannot undo what the deployer sent: wait for what it did
      await confirmWith(connection)(new AbortController().signal)(signature);
      isConsumed = true;

      return {
        signature,
        // The paymaster paid: the wallet spent nothing
        cost: 0,
        upgraded: isUpgrade,
        cluster: DEVNET,
      };
    } catch (e) {
      if (bufferMayExist && !isConsumed) await closeBuffer();
      if (signal.aborted && !(e instanceof StoppedError)) {
        throw new StoppedError(stopLine, { cause: e });
      }
      throw e;
    }
  };
