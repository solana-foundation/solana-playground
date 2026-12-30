import { bufferLeftLine, readBufferUrlFor } from "@/entities/deploy-stop";
import { createLogger } from "@/shared/lib/logger";

import type { SyncOrAsync } from "../../utils";
import { PgWeb3 } from "../../utils";
import { DeployUnknownError } from "./deploy-unknown";

const log = createLogger("commands:deploy");

/** The start of a ProgramData account: a u32 tag, then the deploy slot as a u64 */
const DEPLOY_SLOT_END = 12;

/**
 * The slot of a program's last deploy, upgrade or extend, from its ProgramData
 * account's data; `undefined` for data too short to be one.
 */
export const deploySlotOf = (data: Uint8Array) =>
  data.length < DEPLOY_SLOT_END
    ? undefined
    : Number(
        new DataView(
          data.buffer,
          data.byteOffset,
          data.byteLength
        ).getBigUint64(4, true)
      );

/**
 * The slot of the program's last deploy, upgrade or extend; `undefined` when
 * it is not on chain. Throws when only its program account shows: the RPC is
 * behind on the other.
 */
export const fetchDeploySlotFor =
  (connection: PgWeb3.Connection) => async (programPk: PgWeb3.PublicKey) => {
    const program = await connection.getAccountInfo(programPk);
    if (!program) return undefined;
    // The program account names its ProgramData account after a u32 tag
    const data = await connection.getAccountInfo(
      new PgWeb3.PublicKey(program.data.subarray(4, 36)),
      // Only the slot is needed, and a large program's data runs to megabytes
      { dataSlice: { offset: 0, length: DEPLOY_SLOT_END } }
    );
    const slot = data ? deploySlotOf(data.data) : undefined;
    if (slot === undefined) {
      throw new Error("The program's data account reads as missing");
    }
    return slot;
  };

/** The deploy slot read before the final send; no slot, no program yet */
type SlotBefore =
  | { kind: "read"; slot: number | undefined }
  | { kind: "unread"; cause: unknown };

/** What the chain says of a final transaction whose confirmation failed */
type Outcome =
  /** One of the run's own transactions succeeded */
  | { kind: "landed"; signature: string }
  /** The buffer still shows, so nothing consumed it */
  | { kind: "failed" }
  /** The buffer reads as missing, and the program did not change */
  | { kind: "buffer-missing" }
  | { kind: "unknown"; cause: unknown };

interface FinalSend {
  program: PgWeb3.PublicKey;
  buffer: PgWeb3.PublicKey;
  isUpgrade: boolean;
  /** Send the deploy or upgrade; answers its signature */
  send: () => Promise<string>;
}

interface FinalSendDeps {
  /** The run's own: it sends, and the program is read, here */
  connection: PgWeb3.Connection;
  /** Reads the buffer: the platform RPC may answer none for a fresh one */
  bufferConnection: PgWeb3.Connection;
  /** `sendAndConfirmTxWithRetriesFor` on `connection` */
  sendAndConfirm: (
    sendTx: () => Promise<string>,
    checkConfirmation: () => SyncOrAsync<boolean>
  ) => Promise<string | undefined>;
}

/** The one of `signatures` that succeeded, if the RPC knows of one */
const fetchLandedFor =
  (connection: PgWeb3.Connection) =>
  async (signatures: string[]): Promise<string | undefined> => {
    if (!signatures.length) return undefined;
    try {
      const { value } = await connection.getSignatureStatuses(signatures, {
        // The retries can outlast the RPC's cache of recent transactions
        searchTransactionHistory: true,
      });
      const landed = value.findIndex(
        // A fork can still drop a transaction that is only processed
        (status) =>
          status && !status.err && status.confirmationStatus !== "processed"
      );
      return signatures[landed];
    } catch (e) {
      // The program and the buffer still tell a failure from an unknown
      log.warn("could not read the status of the deploy's transactions", {
        context: { error: String(e) },
      });
      return undefined;
    }
  };

/** The program's slot before the final send, for {@link fetchOutcomeFor} */
const fetchSlotBeforeFor =
  (connection: PgWeb3.Connection) =>
  async (final: FinalSend): Promise<SlotBefore> => {
    try {
      const slot = await fetchDeploySlotFor(connection)(final.program);
      if (slot === undefined && final.isUpgrade) {
        throw new Error("The program read as missing before its upgrade");
      }
      return { kind: "read", slot };
    } catch (cause) {
      // The send can still confirm, which needs no comparison
      log.warn("could not read the program before its deploy", {
        context: { error: String(cause) },
      });
      return { kind: "unread", cause };
    }
  };

/**
 * What became of a final transaction that did not confirm. Only the run's own
 * transactions prove a deploy: an RPC can answer no account for a buffer that
 * exists, and an extend or a deploy from another tab moves the deploy slot
 * too. An unchanged slot tells a failure; any other leaves it unknown.
 */
const fetchOutcomeFor =
  (deps: FinalSendDeps) =>
  (final: FinalSend) =>
  (before: SlotBefore) =>
  async (sent: string[]): Promise<Outcome> => {
    const signature = await fetchLandedFor(deps.connection)(sent);
    if (signature) return { kind: "landed", signature };
    try {
      if (await deps.bufferConnection.getAccountInfo(final.buffer)) {
        return { kind: "failed" };
      }
      if (before.kind === "unread") {
        return { kind: "unknown", cause: before.cause };
      }
      const slot = await fetchDeploySlotFor(deps.connection)(final.program);
      return slot === before.slot
        ? { kind: "buffer-missing" }
        : {
            kind: "unknown",
            cause: new Error(
              `The deploy slot went from ${before.slot} to ${slot} without a known transaction of this run`
            ),
          };
    } catch (cause) {
      return { kind: "unknown", cause };
    }
  };

/**
 * Send a deploy or upgrade, the transaction that consumes the buffer. The
 * first try can land while its confirmation times out, and every retry then
 * fails on the consumed buffer, so after a failed confirmation every
 * transaction the run sent is looked up.
 *
 * @returns the signature of the transaction that landed, never a failed
 * retry's
 * @throws {DeployUnknownError} when the chain did not tell whether it landed
 */
export const sendFinalFor =
  (deps: FinalSendDeps) =>
  async (final: FinalSend): Promise<string> => {
    const { connection, bufferConnection } = deps;
    const before = await fetchSlotBeforeFor(connection)(final);
    const sent: string[] = [];
    const fetchOutcome = () => fetchOutcomeFor(deps)(final)(before)(sent);

    let landed: string | undefined;
    let failure: unknown;
    try {
      const signature = await deps.sendAndConfirm(
        async () => {
          const sentSignature = await final.send();
          if (sentSignature) sent.push(sentSignature);
          return sentSignature;
        },
        async () => {
          const outcome = await fetchOutcome();
          if (outcome.kind === "failed") return false;
          if (outcome.kind === "landed") {
            landed = outcome.signature;
            return true;
          }
          // Thrown, so the retry waits first and the RPC can catch up
          throw outcome.kind === "unknown"
            ? new Error("Could not tell whether the transaction landed", {
                cause: outcome.cause,
              })
            : new Error(
                "The transaction failed, and its buffer could not be found"
              );
        }
      );
      // Not `signature` first: after a failed confirmation it is the failed one
      if (landed) return landed;
      if (signature) return signature;
      failure = new Error("The deploy sent no transaction");
    } catch (e) {
      failure = e;
    }

    const outcome = await fetchOutcome();
    if (outcome.kind === "landed") return outcome.signature;
    if (outcome.kind !== "unknown") throw failure;
    const program = final.program.toBase58();
    const buffer = final.buffer.toBase58();
    log.error(outcome.cause, {
      report: true,
      context: { action: "check whether the deploy landed", program, buffer },
    });
    throw new DeployUnknownError(
      `Could not confirm whether the program was deployed. ${bufferLeftLine({
        state: "unseen",
        address: buffer,
        program,
        readBufferUrl: readBufferUrlFor(connection)(bufferConnection),
      })}`,
      { cause: failure }
    );
  };
