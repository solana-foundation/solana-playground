import { BUFFER_METADATA_LEN } from "@/entities/bpf-loader";
import { createLogger, toError } from "@/shared/lib/logger";
import { awaitAnswerWith, nextBackoff, paceFor } from "@/shared/lib/pacing";

import { withinOrStopFor } from "../bounded";
import { KoraRefusedError } from "./transport";

const log = createLogger("deploy:kora-writer");

/**
 * Sleeps `ms`, ending early and quietly once `abortController` aborts, as
 * `pauseWith` in `bpf-loader-upgradeable.ts` does; kept here so the slice does
 * not load that module's `../../utils` barrel
 */
const pauseWith = (abortController: AbortController) => (ms: number) =>
  new Promise<void>((resolve) => {
    if (abortController.signal.aborted) return resolve();
    const timer = setTimeout(() => {
      abortController.signal.removeEventListener("abort", done);
      resolve();
    }, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    abortController.signal.addEventListener("abort", done, { once: true });
  });

/** The most a legacy transaction may serialize to (`PACKET_DATA_SIZE` of web3.js) */
export const PACKET_SIZE = 1232;

/**
 * What a legacy `Write` takes besides its chunk, for a payer that is fee payer
 * and authority and a buffer that signs: 129 bytes of signatures (a count and
 * two of 64), a 3-byte header, 3 account keys with their count (97), the
 * blockhash (32), and one instruction of 1 + 1 + 2 account indices + 2 length
 * bytes + 16 data bytes (variant, offset, the `Vec` length) plus its count (1):
 * 129 + 3 + 97 + 32 + 1 + 22 = 284. `loadBuffer` reserves 220 for one
 * signature, and the two ComputeBudget instructions this path may not send.
 */
const WRITE_OVERHEAD = 284;

/** The bytes of the program one Kora write carries */
export const KORA_WRITE_CHUNK_SIZE = PACKET_SIZE - WRITE_OVERHEAD;

/** Buffer writes per second a deploy starts at, and the most a run of landed writes raises it to; the deployer's limits are unknown */
const START_WRITES_PER_SECOND = 4;
const MAX_WRITES_PER_SECOND = 10;

/** Writes in flight at once */
const WRITE_CONCURRENCY = 4;

/** How long one write may wait for the deployer before it counts as failed */
const WRITE_ANSWER_TIMEOUT_MS = 20_000;

/** Failed writes after which a round with no landed write ends, so a deployer that stopped answering costs a few waits, not one a chunk */
const MAX_ROUND_FAILURES = 2 * WRITE_CONCURRENCY;

/** Rounds in a row in which no missing chunk lands before the writer gives up */
const MAX_STALLED_ROUNDS = 5;

/** How long the writer reads the buffer, {@link BUFFER_READ_INTERVAL_MS} apart, before it gives up on the read-back RPC */
const BUFFER_READ_LIMIT_MS = 60_000;
const BUFFER_READ_INTERVAL_MS = 1000;

/** What the writer needs of the world; the flow binds them to a transport and a connection */
export interface BufferWriterDeps {
  /** Send the write of `bytes` at `offset`, and answer its signature once the deployer sent it */
  send(chunk: { offset: number; bytes: Uint8Array }): Promise<string>;
  /** Wait until `signature` is confirmed; throw when it failed or never landed */
  confirm(signature: string): Promise<void>;
  /** The buffer's data through the read-back RPC, `undefined` while it has no account there */
  fetchBufferData(): Promise<Uint8Array | undefined>;
  /** `written` of `total` chunks are on chain */
  onProgress(written: number, total: number): void;
  signal: AbortSignal;
}

/**
 * A deployer answer that retrying cannot change: a rejected transaction or a
 * usage limit. A rate limit and a deployer that did not answer are worth
 * another try, slower.
 */
const isFinal = (e: unknown): e is KoraRefusedError =>
  e instanceof KoraRefusedError &&
  (e.kind === "rejected" || e.kind === "usage-limit");

/**
 * Write `bytes` into the buffer through the deployer: plain `Write`s, paced as
 * `loadBuffer` paces its own, each failed one backed off and sent again in
 * the next round, and the buffer read back after each round to find what is
 * missing. It ends quietly when `deps.signal` aborts, and throws on a final
 * refusal of the deployer or after {@link MAX_STALLED_ROUNDS} rounds in a row
 * that land nothing.
 */
export const writeBufferWith =
  (deps: BufferWriterDeps) => async (bytes: Uint8Array) => {
    const program = Buffer.from(bytes);
    const total = Math.ceil(program.length / KORA_WRITE_CHUNK_SIZE);
    const indices = Array.from({ length: total }, (_, i) => i);
    const abortController = new AbortController();
    const onAbort = () => abortController.abort(deps.signal.reason);
    if (deps.signal.aborted) onAbort();
    deps.signal.addEventListener("abort", onAbort, { once: true });

    /** Why the deployer took no write lately, `undefined` once it took one */
    let lastRefusal: KoraRefusedError | undefined;
    const pace = paceFor(MAX_WRITES_PER_SECOND)(START_WRITES_PER_SECOND);
    const pause = pauseWith(abortController);
    const sliceAt = (index: number) =>
      program.subarray(
        index * KORA_WRITE_CHUNK_SIZE,
        (index + 1) * KORA_WRITE_CHUNK_SIZE
      );

    /** The buffer's data, `undefined` once stopped */
    const readBuffer = async () => {
      let failure: unknown;
      // One limit for all the reads, so an RPC that stalls holds the wallet no longer than one that refuses
      const deadline = Date.now() + BUFFER_READ_LIMIT_MS;
      for (let read = 0; Date.now() < deadline; read++) {
        if (read > 0) await pause(BUFFER_READ_INTERVAL_MS);
        if (abortController.signal.aborted) return undefined;
        try {
          const data = await withinOrStopFor(abortController.signal)(
            Math.max(deadline - Date.now(), 0)
          )(deps.fetchBufferData());
          if (data) return Buffer.from(data);
          failure = new Error("The buffer account was not found");
        } catch (e) {
          failure = e;
        }
        if (read === 0) {
          log.warn("Could not read the buffer account; reading it again", {
            context: { error: toError(failure).message },
          });
        }
      }
      throw new Error(
        `Could not read the buffer account in ${BUFFER_READ_LIMIT_MS / 1000} s`,
        { cause: failure }
      );
    };

    /** Pace what follows a write that failed but is sent again */
    const recordFailedWrite = (e: unknown) => {
      if (e instanceof KoraRefusedError) lastRefusal = e;
      if (e instanceof KoraRefusedError && e.kind === "rate-limit") {
        pace.recordRateLimit();
      } else {
        pace.recordFailure();
      }
      log.info("A buffer write failed; it is sent again next round", {
        context: { error: toError(e).message },
      });
    };

    /** Send the chunks `missing` names once, through {@link WRITE_CONCURRENCY} workers */
    const sendRound = async (missing: number[]) => {
      let next = 0;
      let landed = 0;
      let failures = 0;
      let lastSignature: string | undefined;
      let final: KoraRefusedError | undefined;
      await Promise.all(
        Array.from({ length: WRITE_CONCURRENCY }, async () => {
          let backoff = 0;
          for (;;) {
            if (abortController.signal.aborted || final) return;
            if (landed === 0 && failures >= MAX_ROUND_FAILURES) return;
            const index = missing[next];
            next++;
            if (index === undefined) return;

            await pause(pace.turnIn());
            if (abortController.signal.aborted || final) return;

            try {
              lastSignature = await awaitAnswerWith(WRITE_ANSWER_TIMEOUT_MS)(
                abortController
              )(
                deps.send({
                  offset: index * KORA_WRITE_CHUNK_SIZE,
                  bytes: sliceAt(index),
                })
              );
              landed++;
              lastRefusal = undefined;
              backoff = 0;
              pace.recordWrite();
            } catch (e) {
              // A send that fails after a stop is not sent again
              if (abortController.signal.aborted) return;
              if (isFinal(e)) {
                final = e;
                return;
              }
              failures++;
              recordFailedWrite(e);
              backoff = nextBackoff(backoff);
              await pause(backoff);
            }
          }
        })
      );
      if (final) throw final;
      if (abortController.signal.aborted || !lastSignature) return;
      try {
        await deps.confirm(lastSignature);
      } catch (e) {
        // The read-back finds what did not land; a slot's wait lets the cluster catch up
        log.info("The last write of a round was not confirmed", {
          context: { error: toError(e).message },
        });
        await pause(BUFFER_READ_INTERVAL_MS);
      }
    };

    try {
      let previousMissing = Number.POSITIVE_INFINITY;
      let stalledRounds = 0;
      for (;;) {
        if (abortController.signal.aborted) return;
        const onChain = await readBuffer();
        if (!onChain) return;

        const missing = indices.filter(
          (i) =>
            !sliceAt(i).equals(
              onChain.subarray(
                BUFFER_METADATA_LEN + i * KORA_WRITE_CHUNK_SIZE,
                BUFFER_METADATA_LEN + (i + 1) * KORA_WRITE_CHUNK_SIZE
              )
            )
        );
        deps.onProgress(total - missing.length, total);
        if (missing.length === 0) return;

        stalledRounds =
          missing.length < previousMissing ? 0 : stalledRounds + 1;
        previousMissing = missing.length;
        if (stalledRounds >= MAX_STALLED_ROUNDS) {
          // The deployer took no write since: its own answer says why
          if (lastRefusal) throw lastRefusal;
          throw new Error(
            `The Kora paymaster accepted buffer writes that never landed: no chunk landed in ${MAX_STALLED_ROUNDS} rounds in a row`
          );
        }
        await sendRound(missing);
      }
    } finally {
      deps.signal.removeEventListener("abort", onAbort);
    }
  };
