import type { Connection, Keypair, PublicKey } from "@solana/web3.js";
import type { TransactionInstruction } from "@solana/web3.js";
import { Transaction } from "@solana/web3.js";

import { deployStoppedLine } from "@/entities/deploy-stop";
import { createLogger, toError } from "@/shared/lib/logger";
import type { Wallet } from "@/utils";
import { throwIfStopped } from "@/utils/stopped";

import {
  orStopFor,
  READ_LIMIT_MS,
  withinFor,
  withinOrStopFor,
} from "../bounded";
import type { Sent } from "./confirm";
import { confirmWith } from "./confirm";
import type { KoraTransport } from "./transport";

const log = createLogger("deploy:kora-send");

export const EXPIRED_SENTENCE =
  "Devnet did not take the transaction before its blockhash expired, several times in a row. Try again, or deploy with your own SOL.";

/** The blockhash of a transaction could not be read, so the transaction was not sent */
export class BlockhashUnreadError extends Error {
  override name = "BlockhashUnreadError";
}

/** A blockhash is reused for this long: the writes are many, and a blockhash lives about a minute */
const BLOCKHASH_REUSE_MS = 20_000;

/** Sends of one transaction, each with a fresh blockhash, before the run gives up on an expiring one */
const MAX_SEND_ATTEMPTS = 3;

/** What the flow asks of a wallet: its address, and a partial signature on a legacy transaction it does not pay for */
export type KoraWallet = Pick<Wallet, "publicKey" | "signTransaction">;

/** A transaction of the flow: what it runs, who signs it besides the payer and the wallet, and whether the wallet signs */
export interface Step {
  instructions: TransactionInstruction[];
  /** Keypairs of the run: the buffer, the program */
  keypairs: Keypair[];
  /** The wallet is an owner signer of an instruction (Register, Upgrade) */
  isOwnerSigned: boolean;
}

/**
 * The sends of one run: every transaction is paid by `payer` and counted for
 * `userId`. `signal`, the run's stop, ends every read before a send and the
 * wait for a wallet's approval.
 */
export const senderWith =
  (deps: {
    transport: Pick<KoraTransport, "signAndSend">;
    connection: Pick<
      Connection,
      "getLatestBlockhash" | "getSignatureStatuses" | "getBlockHeight"
    >;
    wallet: KoraWallet;
  }) =>
  (run: { payer: PublicKey; userId: string; signal: AbortSignal }) => {
    const { transport, connection, wallet } = deps;
    const { payer, userId, signal } = run;
    const stopLine = deployStoppedLine({ state: "none" });

    /** Whether a blockhash is spent; an RPC that does not tell leaves it to the deployer, which checks it */
    const hasExpired = async (lastValidBlockHeight: number) => {
      try {
        const height = await withinOrStopFor(signal)(READ_LIMIT_MS)(
          connection.getBlockHeight()
        );
        return height > lastValidBlockHeight;
      } catch (e) {
        log.warn("could not read the block height after the approval", {
          context: { error: toError(e).message },
        });
        return false;
      }
    };

    /** The writes share a blockhash for {@link BLOCKHASH_REUSE_MS}; a transaction sent again takes a fresh one */
    let shared:
      | { blockhash: string; lastValidBlockHeight: number; at: number }
      | undefined;
    const fetchFreshBlockhash = async () => {
      const now = Date.now();
      try {
        const latest = await withinFor(READ_LIMIT_MS)(
          connection.getLatestBlockhash()
        );
        shared = { ...latest, at: now };
        return shared;
      } catch (e) {
        throw new BlockhashUnreadError(toError(e).message, { cause: e });
      }
    };
    const fetchSharedBlockhash = async () =>
      shared && Date.now() - shared.at < BLOCKHASH_REUSE_MS
        ? shared
        : await fetchFreshBlockhash();

    /**
     * Take a blockhash from `fetchBlockhash`, build, sign with the keypairs
     * and, when it owns an instruction, the wallet, and hand it to the
     * deployer. `onHandOff` runs once it is signed,
     * just before it leaves, with the last block height its blockhash is good
     * for: a send whose answer is lost may still land.
     *
     * Answers `undefined`, sending nothing, when the wallet's approval took
     * longer than the blockhash lives. A stop ends the wait for the approval,
     * and once stopped the wallet is not asked.
     */
    const sendWith =
      (fetchBlockhash: typeof fetchFreshBlockhash) =>
      (onHandOff: (lastValidBlockHeight: number) => void) =>
      async (step: Step): Promise<Sent | undefined> => {
        const { blockhash, lastValidBlockHeight } = await orStopFor(signal)(
          fetchBlockhash()
        );
        const transaction = new Transaction({
          feePayer: payer,
          recentBlockhash: blockhash,
        }).add(...step.instructions);
        if (step.keypairs.length > 0) transaction.partialSign(...step.keypairs);
        let signed = transaction;
        if (step.isOwnerSigned) {
          throwIfStopped(signal, stopLine);
          signed = await orStopFor(signal)(wallet.signTransaction(transaction));
          // A wallet may hand back a transaction of its own: the run's keypairs sign it again, with the same signatures
          if (step.keypairs.length > 0) signed.partialSign(...step.keypairs);
          if (await hasExpired(lastValidBlockHeight)) {
            log.info("the wallet's approval outlived its blockhash");
            return undefined;
          }
        }
        // The payer's signature slot stays empty: the deployer fills it
        const base64 = signed
          .serialize({ requireAllSignatures: false, verifySignatures: false })
          .toString("base64");
        onHandOff(lastValidBlockHeight);
        const signature = await transport.signAndSend(base64, userId);
        return { signature, lastValidBlockHeight };
      };

    /** Send a step once, on the blockhash the writes share */
    const sendOnSharedWith = sendWith(fetchSharedBlockhash);

    /**
     * Send `step` and wait until it lands, sending it again with a fresh
     * blockhash when the last one expired, up to {@link MAX_SEND_ATTEMPTS}
     * times. `onHandOff` runs as each send leaves, as `sendWith` says, and
     * `onExpired` once that send can no longer land.
     */
    const sendConfirmedWith =
      (confirmSignal: AbortSignal) =>
      (on: {
        onHandOff: (lastValidBlockHeight: number) => void;
        onExpired: () => void;
      }) =>
      async (step: Step) => {
        const confirmStep = confirmWith(connection)(confirmSignal);
        const send = sendWith(fetchFreshBlockhash)(on.onHandOff);
        for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt++) {
          const sent = await send(step);
          if (!sent) {
            throwIfStopped(confirmSignal, stopLine);
            continue;
          }
          const outcome = await confirmStep(sent);
          if (outcome !== "expired") return sent.signature;
          on.onExpired();
          log.info("a transaction's blockhash expired before it landed", {
            context: { signature: sent.signature, attempt },
          });
          throwIfStopped(confirmSignal, stopLine);
        }
        throw new Error(EXPIRED_SENTENCE);
      };

    return { sendOnSharedWith, sendConfirmedWith };
  };
