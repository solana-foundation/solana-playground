import { getUnretriedConnectionFor } from "@/entities/cluster";
import { createLogger, toError } from "@/shared/lib/logger";
import {
  awaitAnswerWith,
  MAX_WRITES_PER_SECOND,
  nextBackoff,
  paceFor,
  START_WRITES_PER_SECOND,
  UnansweredWriteError,
} from "@/shared/lib/pacing";
import { rateLimitOf } from "@/shared/lib/rpc-rate-limit";

import type { WalletOption } from "../../utils";
import { PgCommon, PgConnection, PgTx, PgWallet, PgWeb3 } from "../../utils";

const log = createLogger("commands:deploy");

/**
 * The wallet that signs and the connection that sends (and, in `loadBuffer`,
 * simulates and confirms). A deploy passes the connection it started on, so
 * a network change mid-run cannot send its later transactions elsewhere.
 */
type SendOption = WalletOption & { connection?: PgWeb3.Connection };

/** Workers enough to reach {@link MAX_WRITES_PER_SECOND} at a few hundred ms per send */
const LOAD_CONCURRENCY = 4;

/** A connection to the same RPC on which web3.js does not retry a 429 itself, so the pace sees the first one */
const withoutRetryOnRateLimit = (connection: PgWeb3.Connection) =>
  getUnretriedConnectionFor(connection.commitment)(connection.rpcEndpoint);

/** Sleeps `ms`, ending early and quietly once `abortController` aborts, as a stopped load returns */
const pauseWith =
  (abortController: AbortController | undefined) => (ms: number) =>
    PgCommon.sleep(ms, abortController).catch((e: unknown) => {
      if (!abortController?.signal.aborted) throw e;
    });

/**
 * How long a buffer write may wait for an answer before it counts as refused. A send is at most 1 + `PgTx`'s
 * `MAX_FRESH_BLOCKHASH_SENDS` `sendRawTransaction` calls with their blockhash fetches and a slot's sleep between the
 * later ones, each under a second on an RPC that answers; 20 s passes a slow one, and the line comes at least 10 s
 * after the `SLOW_RUN_MS` notice.
 */
const WRITE_ANSWER_TIMEOUT_MS = 20_000;

/** Rounds in a row in which no missing chunk lands before `loadBuffer` gives up, so a refusing RPC cannot hang a deploy */
const MAX_STALLED_ROUNDS = 5;

/** Reads of the buffer account, {@link BUFFER_READ_INTERVAL_MS} apart, before a load gives up on the read-buffer RPC */
const MAX_BUFFER_READS = 30;

const BUFFER_READ_INTERVAL_MS = 1000;

/** How Chrome, Safari and Firefox word a fetch they could not make */
const FETCH_FAILURE = /Failed to fetch|Load failed|NetworkError/i;

/** A fetch the browser failed, which is how it reports a 429 sent without CORS headers */
const isFetchFailure = (e: unknown) =>
  e instanceof TypeError && FETCH_FAILURE.test(e.message);

/** The longest message a refused-write line carries: an RPC's error page can put a whole body on one line */
const MAX_REFUSAL_MESSAGE_LENGTH = 200;

/**
 * The cluster's own words for a refused send, on one line: web3.js keeps them in a `SendTransactionError`'s
 * `transactionMessage`, and adds the simulation's logs to its `message`
 */
const clusterMessageOf = (e: unknown) => {
  // Each browser words a fetch it could not make its own way, and web3.js keeps that wording only as text when the
  // blockhash fetch fails ("failed to get recent blockhash: TypeError: Load failed"); the line names it the same in all
  if (isFetchFailure(e) || FETCH_FAILURE.test(toError(e).message)) {
    return "Failed to fetch";
  }
  const message = (e as { transactionMessage?: unknown } | null)
    ?.transactionMessage;
  const words =
    typeof message === "string" && message.trim()
      ? message
      : toError(e).message;
  const line = words.trim().split("\n")[0];
  return line.length > MAX_REFUSAL_MESSAGE_LENGTH
    ? `${line.slice(0, MAX_REFUSAL_MESSAGE_LENGTH)}…`
    : line;
};

/** The host of an RPC URL, for logs and errors: its path or query may carry an API key */
const hostOf = (url: string) => /^[a-z]+:\/\/([^/?#]+)/i.exec(url)?.[1] ?? url;

// TODO: Make use of the `X-Ratelimit-Method-Remaining` response header. The
// default devnet RPC returns 150 for `X-Ratelimit-Method-Limit` but allows 40
// requests; `...Method-Remaining` at 110 (150 - 40) means the next request to
// that method is rate-limited.

/** Wrapper around `BpfLoaderUpgradeableProgram` for easier interactions */
export class BpfLoaderUpgradeable {
  /** Create and initialize a buffer account. */
  static async createBuffer(
    buffer: PgWeb3.Signer,
    lamports: number,
    programLen: number,
    opts?: SendOption
  ) {
    const { wallet, connection } = this._getOptions(opts);

    const ixs = [
      PgWeb3.SystemProgram.createAccount({
        fromPubkey: wallet.publicKey,
        newAccountPubkey: buffer.publicKey,
        lamports,
        space:
          PgWeb3.BpfLoaderUpgradeableProgram.getBufferAccountSize(programLen),
        programId: PgWeb3.BpfLoaderUpgradeableProgram.programId,
      }),
      PgWeb3.BpfLoaderUpgradeableProgram.initializeBuffer({
        bufferPk: buffer.publicKey,
        authorityPk: wallet.publicKey,
      }),
    ];

    return await PgTx.send(ixs, {
      keypairSigners: [buffer],
      wallet,
      connection,
    });
  }

  /** Update the buffer authority. */
  static async setBufferAuthority(
    bufferPk: PgWeb3.PublicKey,
    newAuthorityPk: PgWeb3.PublicKey,
    opts?: SendOption
  ) {
    const { wallet, connection } = this._getOptions(opts);

    const ix = PgWeb3.BpfLoaderUpgradeableProgram.setBufferAuthority({
      bufferPk,
      authorityPk: wallet.publicKey,
      newAuthorityPk,
    });

    return await PgTx.send(ix, { wallet, connection });
  }

  /** Load programData to the initialized buffer account. */
  static async loadBuffer(
    bufferPk: PgWeb3.PublicKey,
    bytes: Uint8Array,
    opts?: {
      loadConcurrency?: number;
      /** The starting rate, at most the cluster's send cap, which rate limits and landed writes then move */
      writesPerSecond?: number;
      abortController?: AbortController;
      onWrite?: (current: number, total: number) => void;
      onMissing?: (missingCount: number) => void;
      /** `reason` names the provider and its message, as in `Helius: Too many requests` */
      onRateLimit?: (retryAfter: number, reason: string) => void;
      /**
       * A write the cluster refused for a reason other than a rate limit, with the cluster's message: called for the
       * first such write of each round. Its refused chunks are sent again in the next round, unless the load is
       * stopped or gives up after rounds that land nothing. A round that reports a refusal skips `onRateLimit`.
       */
      onRefusal?: (message: string) => void;
    } & SendOption
  ) {
    const programBytes = Buffer.from(bytes);
    const { wallet, connection } = this._getOptions(opts);
    const { loadConcurrency, writesPerSecond } = PgCommon.setDefault(opts, {
      loadConcurrency: LOAD_CONCURRENCY,
      writesPerSecond: START_WRITES_PER_SECOND,
    });
    const sendCap = PgConnection.getSendTxPerSecond(connection);
    // A capped plan never starts above its limit
    const pace = sendCap
      ? paceFor(sendCap)(Math.min(writesPerSecond, sendCap))
      : paceFor(MAX_WRITES_PER_SECOND)(writesPerSecond);
    const pause = pauseWith(opts?.abortController);
    const writeConnection = withoutRetryOnRateLimit(connection);
    const bufferConnection = PgConnection.getReadBufferConnection(connection);

    // Maximal chunk of the data per tx
    const WRITE_CHUNK_SIZE =
      PgWeb3.PACKET_DATA_SIZE - // Maximum transaction size
      220 - //                     Data with 1 signature
      44 - //                      `setComputeUnitPrice` instruction size
      40; //                       `setComputeUnitLimit` instruction size

    // Simulate to get the compute unit consumption of a write transaction and
    // reuse it for all writes since they all consume the same amount of CU
    const { unitsConsumed: computeUnitLimit } = await PgTx.simulate(
      PgWeb3.BpfLoaderUpgradeableProgram.write({
        offset: 0,
        bytes: programBytes.slice(0, WRITE_CHUNK_SIZE),
        bufferPk,
        authorityPk: wallet.publicKey,
      }),
      { computeUnitLimit: PgWeb3.MAX_COMPUTE_UNIT_LIMIT, wallet, connection }
    );

    // Counted, not logged per write: a refusing RPC refuses many writes in a row
    let refusedCount = 0;
    let firstRefusal: Error | undefined;
    let lastRefusal: { error: Error; words: string } | undefined;
    const loadBuffer = async (missingIndices: number[]) => {
      if (missingIndices.length < indices.length) {
        opts?.onMissing?.(missingIndices.length);
      }

      let i = 0;
      let successCount = 0;
      let lastTxHash: string | undefined;
      let rateLimitReason: string | undefined;
      // A write with no answer ends the round, so a cluster that stopped answering costs one wait a round, not one a chunk
      let hasUnansweredWrite = false;
      let hasReportedRefusal = false;
      await Promise.all(
        Array.from({ length: loadConcurrency }, async () => {
          let backoff = 0;
          while (1) {
            if (opts?.abortController?.signal.aborted) return;
            if (rateLimitReason || hasUnansweredWrite) break;

            const offset = missingIndices[i] * WRITE_CHUNK_SIZE;
            i++;
            const endOffset = offset + WRITE_CHUNK_SIZE;
            const slice = programBytes.slice(offset, endOffset);
            if (slice.length === 0) break;

            const ix = PgWeb3.BpfLoaderUpgradeableProgram.write({
              offset,
              bytes: slice,
              bufferPk,
              authorityPk: wallet.publicKey,
            });

            await pause(pace.turnIn());
            if (opts?.abortController?.signal.aborted) return;
            // Another worker's write may have gone unanswered during the wait for this turn
            if (hasUnansweredWrite) break;

            try {
              lastTxHash = await awaitAnswerWith(WRITE_ANSWER_TIMEOUT_MS)(
                opts?.abortController
              )(
                PgTx.send(ix, {
                  wallet,
                  computeUnitLimit,
                  connection: writeConnection,
                })
              );
              backoff = 0;
              pace.recordWrite();
              successCount++;
              const total = indices.length;
              const current = total - missingIndices.length + successCount;
              opts?.onWrite?.(current, total);
            } catch (e: unknown) {
              // A send that fails after a stop is not sent again, so it is neither counted nor reported
              if (opts?.abortController?.signal.aborted) return;
              refusedCount++;
              const error = toError(e);
              firstRefusal ??= error;
              if (rateLimitReason) break;

              const rateLimit = rateLimitOf(e);
              if (rateLimit) {
                pace.recordRateLimit();
                rateLimitReason = `${rateLimit.provider}: ${rateLimit.reason}`;
                lastRefusal = {
                  error,
                  words: `last rate limit: ${rateLimitReason}`,
                };
                break;
              }
              lastRefusal = { error, words: `last refusal: ${error.message}` };
              if (!hasReportedRefusal) {
                hasReportedRefusal = true;
                opts?.onRefusal?.(clusterMessageOf(e));
              }

              // The browser hides a 429 without CORS headers behind a failed fetch, so slow down as for one
              if (isFetchFailure(e)) pace.recordRateLimit();
              else pace.recordFailure();
              // No backoff: the round ends here, `loadUntilWritten` reads the buffer and `MAX_STALLED_ROUNDS` counts the round
              if (e instanceof UnansweredWriteError) {
                hasUnansweredWrite = true;
                break;
              }
              // The chunk is written again in the next round; the pause keeps
              // a failing RPC from being sent to at once
              backoff = nextBackoff(backoff);
              await pause(backoff);
            }
          }
        })
      );
      if (opts?.abortController?.signal.aborted) return;

      if (rateLimitReason) {
        // TODO: Make use of the `Retry-After` response header
        const retryAfter = 10; // this is what `Retry-After` returns currently
        // One line a round, printed as it happens: a round whose refusal is already in the terminal waits without a
        // second one, and the rate limit goes to the log
        if (hasReportedRefusal) {
          log.warn("Rate-limited after a refused write; waiting", {
            context: { reason: rateLimitReason, retryAfter },
          });
        } else {
          opts?.onRateLimit?.(retryAfter, rateLimitReason);
        }
        await pause(retryAfter * 1000);
        if (opts?.abortController?.signal.aborted) return;
      }

      // Wait for the last transaction to confirm
      if (lastTxHash) {
        try {
          await PgTx.confirm(lastTxHash, { connection });
        } catch {
          const confirmations = connection.commitment === "finalized" ? 32 : 1;
          await PgCommon.sleep(confirmations * PgWeb3.DEFAULT_MS_PER_SLOT);
        }
      }
    };

    const txCount = Math.ceil(programBytes.length / WRITE_CHUNK_SIZE);
    const indices = Array.from({ length: txCount }, (_, i) => i);

    const readBufferHost = hostOf(bufferConnection.rpcEndpoint);
    /**
     * The buffer account through the read-buffer RPC, as the platform RPC does not return fresh buffers; `undefined`
     * once stopped. The account is confirmed by now, but an RPC that is behind still answers `null` for a while.
     */
    const readBuffer = async () => {
      let failure: unknown;
      for (let read = 0; read < MAX_BUFFER_READS; read++) {
        if (read > 0) await pause(BUFFER_READ_INTERVAL_MS);
        if (opts?.abortController?.signal.aborted) return;
        try {
          const account = await bufferConnection.getAccountInfo(bufferPk);
          if (account) return account;
          failure = new Error("The buffer account was not found");
        } catch (e) {
          failure = e;
        }
        if (read === 0) {
          log.warn("Could not read the buffer account; reading it again", {
            context: {
              endpoint: readBufferHost,
              error: toError(failure).message,
            },
          });
        }
      }
      throw new Error(
        `Could not read the buffer account from the read-buffer RPC (${readBufferHost}) in ${MAX_BUFFER_READS} attempts`,
        { cause: failure }
      );
    };

    const loadUntilWritten = async () => {
      // Retry until all bytes are written, or until rounds stop landing chunks
      let previousMissingCount = Number.POSITIVE_INFINITY;
      let stalledRounds = 0;
      while (1) {
        if (opts?.abortController?.signal.aborted) return;

        const bufferAccount = await readBuffer();
        if (!bufferAccount) return;

        const onChainProgramBytes = bufferAccount.data.slice(
          PgWeb3.BpfLoaderUpgradeableProgram.BUFFER_METADATA_SIZE,
          PgWeb3.BpfLoaderUpgradeableProgram.BUFFER_METADATA_SIZE +
            programBytes.length
        );
        if (onChainProgramBytes.equals(programBytes)) break;

        const missingIndices = indices.filter((i) => {
          const start = i * WRITE_CHUNK_SIZE;
          const end = start + WRITE_CHUNK_SIZE;
          const actualSlice = programBytes.slice(start, end);
          const onChainSlice = onChainProgramBytes.slice(start, end);
          return !actualSlice.equals(onChainSlice);
        });

        stalledRounds =
          missingIndices.length < previousMissingCount ? 0 : stalledRounds + 1;
        previousMissingCount = missingIndices.length;
        if (stalledRounds >= MAX_STALLED_ROUNDS) {
          if (opts?.abortController?.signal.aborted) return;
          const rounds = `no chunk landed in ${MAX_STALLED_ROUNDS} rounds in a row`;
          if (!lastRefusal) {
            throw new Error(
              `The RPC accepted buffer writes that never landed: ${rounds}`
            );
          }
          throw new Error(
            `The RPC kept refusing buffer writes: ${rounds} (${lastRefusal.words})`,
            { cause: lastRefusal.error }
          );
        }
        await loadBuffer(missingIndices);
      }
    };

    let failed = false;
    try {
      await loadUntilWritten();
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      if (firstRefusal) {
        const summary = `Buffer writes: ${refusedCount} refused, each sent again until the load ended; the first: ${firstRefusal.message}`;
        // Refusals a load recovered from are routine; on a failed load they are its cause
        if (failed) log.warn(summary);
        else log.debug(summary);
      }
    }
  }

  /** Close the buffer account and withdraw funds. */
  static async closeBuffer(bufferPk: PgWeb3.PublicKey, opts?: SendOption) {
    const { wallet, connection } = this._getOptions(opts);

    const ix = PgWeb3.BpfLoaderUpgradeableProgram.close({
      closePk: bufferPk,
      recipientPk: wallet.publicKey,
      authorityPk: wallet.publicKey,
    });

    return await PgTx.send(ix, { wallet, connection });
  }

  /** Create a program account from initialized buffer. */
  static async deployProgram(
    program: PgWeb3.Signer,
    bufferPk: PgWeb3.PublicKey,
    maxDataLen: number,
    opts?: SendOption
  ) {
    const { wallet, connection } = this._getOptions(opts);

    const ixs = [
      PgWeb3.SystemProgram.createAccount({
        fromPubkey: wallet.publicKey,
        newAccountPubkey: program.publicKey,
        lamports: await connection.getMinimumBalanceForRentExemption(
          PgWeb3.BpfLoaderUpgradeableProgram.PROGRAM_ACCOUNT_SIZE
        ),
        space: PgWeb3.BpfLoaderUpgradeableProgram.PROGRAM_ACCOUNT_SIZE,
        programId: PgWeb3.BpfLoaderUpgradeableProgram.programId,
      }),
      PgWeb3.BpfLoaderUpgradeableProgram.deployWithMaxProgramLen({
        programPk: program.publicKey,
        bufferPk,
        upgradeAuthorityPk: wallet.publicKey,
        payerPk: wallet.publicKey,
        maxDataLen,
      }),
    ];

    return await PgTx.send(ixs, {
      wallet,
      connection,
      keypairSigners: [program],
    });
  }

  /** Extend the program data account. */
  static async extendProgram(
    programPk: PgWeb3.PublicKey,
    additionalBytes: number,
    opts?: SendOption
  ) {
    const { wallet, connection } = this._getOptions(opts);

    const ix = PgWeb3.BpfLoaderUpgradeableProgram.extendProgram({
      programPk,
      additionalBytes,
      payerPk: wallet.publicKey,
    });

    return await PgTx.send(ix, { wallet, connection });
  }

  /** Upgrade a program. */
  static async upgradeProgram(
    programPk: PgWeb3.PublicKey,
    bufferPk: PgWeb3.PublicKey,
    opts?: SendOption
  ) {
    const { wallet, connection } = this._getOptions(opts);

    const ix = PgWeb3.BpfLoaderUpgradeableProgram.upgrade({
      programPk,
      bufferPk,
      authorityPk: wallet.publicKey,
      spillPk: wallet.publicKey,
    });

    return await PgTx.send(ix, { wallet, connection });
  }

  /** Get the wallet and connection options. */
  private static _getOptions(opts?: SendOption) {
    const wallet = opts?.wallet ?? PgWallet.current;
    if (!wallet) throw new Error("Wallet is not connected");
    return { wallet, connection: opts?.connection ?? PgConnection.current };
  }
}
