import type { Connection, PublicKey } from "@solana/web3.js";

import { createLogger, toError } from "@/shared/lib/logger";

import { waitFor, withinFor, withinOrStopFor } from "../bounded";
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
export const CONFIRM_INTERVAL_MS = 500;

/** The longest a confirmation waits without learning whether the blockhash expired: an RPC that stops answering */
export const CONFIRM_LIMIT_MS = 120_000;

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
        const readStatus = async () =>
          (await bounded(connection.getSignatureStatuses([sent.signature])))
            .value[0];
        let status = await readStatus();
        if (!status) {
          const height = await bounded(connection.getBlockHeight());
          if (height > sent.lastValidBlockHeight) {
            // It may have landed between the two reads; past the expiry, no
            // later read can tell more than this one
            status = await readStatus();
            if (!status) return "expired";
          }
        }
        if (status?.err) failure = JSON.stringify(status.err);
        const level = status?.confirmationStatus;
        if (!failure && (level === "confirmed" || level === "finalized")) {
          return "confirmed";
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

/** Newest signatures of an address read to find the final transaction, which is the last of its run */
const HISTORY_LIMIT = 20;

/**
 * The final transaction's signature when it landed though its answer was
 * lost: the only transaction that names both the program and the buffer, since
 * a write names the buffer alone and an earlier deploy another buffer. Rethrows
 * `lost` once the blockhash expired with the buffer still there, as nothing
 * can land any more. The buffer is read through `bufferConnection`: a
 * provider's RPC may answer no account for one that exists.
 *
 * @throws {KoraUnconfirmedError} when devnet did not tell in time
 */
export const findLostFinalWith =
  (deps: {
    connection: Pick<Connection, "getBlockHeight" | "getSignaturesForAddress">;
    bufferConnection: Pick<Connection, "getAccountInfo">;
  }) =>
  async (final: {
    program: PublicKey;
    buffer: PublicKey;
    lastValidBlockHeight: number;
    lost: KoraRefusedError;
  }) => {
    const { connection, bufferConnection } = deps;
    const { program, buffer, lastValidBlockHeight, lost } = final;
    const deadline = Date.now() + CONFIRM_LIMIT_MS;
    const never = new AbortController().signal;
    const bounded = <T>(read: Promise<T>) =>
      withinFor(Math.max(deadline - Date.now(), 0))(read);
    const fetchLanded = async (address: PublicKey) => {
      const history = await bounded(
        connection.getSignaturesForAddress(
          address,
          { limit: HISTORY_LIMIT },
          "confirmed"
        )
      );
      return history.filter(({ err }) => !err).map((entry) => entry.signature);
    };
    while (Date.now() < deadline) {
      try {
        // The height first: a buffer still held after it passed the expiry
        // can no longer be taken
        const height = await bounded(connection.getBlockHeight());
        const [ofProgram, ofBuffer] = await Promise.all([
          fetchLanded(program),
          fetchLanded(buffer),
        ]);
        const landed = ofProgram.find((entry) => ofBuffer.includes(entry));
        if (landed) return landed;
        if (height > lastValidBlockHeight) {
          const held = await bounded(
            bufferConnection.getAccountInfo(buffer, "confirmed")
          );
          if (held) throw lost;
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

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("features/deploy/model/kora/confirm", () => {
    it("takes a transaction that lands between the status and the height for confirmed", async () => {
      let hasLanded = false;
      const confirm = confirmWith({
        getSignatureStatuses: (async () => ({
          value: [hasLanded ? { confirmationStatus: "confirmed" } : undefined],
        })) as unknown as Connection["getSignatureStatuses"],
        getBlockHeight: async () => {
          hasLanded = true;
          return 10;
        },
      })(new AbortController().signal);

      expect(await confirm({ signature: "sig", lastValidBlockHeight: 9 })).toBe(
        "confirmed"
      );
    });
  });
}
