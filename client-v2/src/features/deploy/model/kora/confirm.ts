import type { Connection, PublicKey } from "@solana/web3.js";

import { createLogger, toError } from "@/shared/lib/logger";

import { waitFor, withinFor, withinOrStopFor } from "./bounded";
import type { KoraRefusedError } from "./transport";

const log = createLogger("deploy:kora-confirm");

/** The sentence for a final transaction whose outcome devnet did not tell */
export const getUnconfirmedSentence = (signature: string) =>
  `The Kora paymaster sent the deploy, but devnet has not confirmed it yet: ${signature}. Look it up in the explorer before deploying again.`;

export const ANSWER_LOST_SENTENCE =
  "The Kora paymaster may have sent the deploy, but its answer was lost and devnet did not tell in time whether it landed. Look the program up in the explorer before deploying again.";

/** A final transaction that was sent and may still land: the buffer is kept, and the outcome is not known */
export class KoraUnconfirmedError extends Error {
  override name = "KoraUnconfirmedError";
}

/** A signature is polled this often until it lands or its blockhash expires */
const CONFIRM_INTERVAL_MS = 500;

/** The longest a confirmation waits without learning whether the blockhash expired: an RPC that stops answering */
const CONFIRM_LIMIT_MS = 120_000;

/** A transaction handed to the deployer, with the last block height its blockhash is good for */
export interface Sent {
  signature: string;
  lastValidBlockHeight: number;
}

/**
 * Wait until the cluster confirms a sent transaction, as `kora-deploy` does
 * after each send: the deployer answers once it sent, not once it landed.
 * Answers `expired` once the block height passes the blockhash's last valid
 * one with no status, so the transaction can no longer land; `undefined` once
 * `signal` aborts.
 *
 * Each read is bounded by the time left and ends on a stop, so a stalled RPC
 * holds neither the deploy nor the wallet past the limit.
 *
 * @throws {Error} when the transaction failed
 * @throws {KoraUnconfirmedError} after {@link CONFIRM_LIMIT_MS} with neither
 * a status nor a block height past the expiry: the outcome is not known
 */
export const confirmWith =
  (connection: Pick<Connection, "getSignatureStatuses" | "getBlockHeight">) =>
  (signal: AbortSignal) =>
  async (sent: Sent): Promise<"confirmed" | "expired" | undefined> => {
    const wait = waitFor(signal);
    const deadline = Date.now() + CONFIRM_LIMIT_MS;
    const bounded = <T>(read: Promise<T>) =>
      withinOrStopFor(signal)(Math.max(deadline - Date.now(), 0))(read);
    while (Date.now() < deadline) {
      if (signal.aborted) return undefined;
      let failure: string | undefined;
      try {
        const { value } = await bounded(
          connection.getSignatureStatuses([sent.signature])
        );
        const status = value[0];
        if (status?.err) failure = JSON.stringify(status.err);
        const level = status?.confirmationStatus;
        if (!failure && (level === "confirmed" || level === "finalized")) {
          return "confirmed";
        }
        if (!failure && !status) {
          const height = await bounded(connection.getBlockHeight());
          if (height > sent.lastValidBlockHeight) return "expired";
        }
      } catch (e) {
        log.debug("could not read a signature's status; reading it again", {
          context: { error: toError(e).message },
        });
      }
      if (failure) {
        throw new Error(`Transaction ${sent.signature} failed: ${failure}`);
      }
      await wait(CONFIRM_INTERVAL_MS);
    }
    if (signal.aborted) return undefined;
    throw new KoraUnconfirmedError(getUnconfirmedSentence(sent.signature));
  };

/**
 * The final transaction's signature when it landed though its answer was
 * lost: the deploy and the upgrade both close the buffer, so a buffer gone
 * means it landed. Rethrows `lost` once the blockhash expired with the buffer
 * still there, as nothing can land any more.
 *
 * @throws {KoraUnconfirmedError} when devnet did not tell in time
 */
export const findLostFinalWith =
  (
    connection: Pick<
      Connection,
      "getAccountInfo" | "getBlockHeight" | "getSignaturesForAddress"
    >
  ) =>
  (buffer: PublicKey) =>
  async (final: { lastValidBlockHeight: number; lost: KoraRefusedError }) => {
    const { lastValidBlockHeight, lost } = final;
    const deadline = Date.now() + CONFIRM_LIMIT_MS;
    const never = new AbortController().signal;
    const bounded = <T>(read: Promise<T>) =>
      withinFor(Math.max(deadline - Date.now(), 0))(read);
    while (Date.now() < deadline) {
      try {
        // The height first: a buffer still held after it passed the expiry
        // can no longer be taken
        const height = await bounded(connection.getBlockHeight());
        // At the history's commitment: the writes are confirmed, and a
        // buffer read behind them would take the last write for the deploy
        const held = await bounded(
          connection.getAccountInfo(buffer, "confirmed")
        );
        if (!held) {
          const [latest] = await bounded(
            connection.getSignaturesForAddress(
              buffer,
              { limit: 1 },
              "confirmed"
            )
          );
          if (latest) return latest.signature;
        } else if (height > lastValidBlockHeight) {
          throw lost;
        }
      } catch (e) {
        if (e === lost) throw e;
        log.debug("could not read whether the deploy landed; reading again", {
          context: { error: toError(e).message },
        });
      }
      await waitFor(never)(CONFIRM_INTERVAL_MS);
    }
    throw new KoraUnconfirmedError(ANSWER_LOST_SENTENCE);
  };
