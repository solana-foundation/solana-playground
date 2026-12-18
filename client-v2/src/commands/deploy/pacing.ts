// The pace and timeouts of buffer writes, shared by `BpfLoaderUpgradeable.loadBuffer` and the Kora writer
// (`features/deploy/model/kora/writer.ts`). A leaf module: importing `../../utils` here would load the settings with
// the slice's index, which component tests cannot.

import { createLogger, toError } from "@/shared/lib/logger";

const log = createLogger("commands:deploy");

// The write rates are guesses for an RPC whose cluster has no send cap (`PgConnection.getSendTxPerSecond`)

/** Buffer writes per second across all workers when a load starts */
export const START_WRITES_PER_SECOND = 4;

/** The rate a run of rate limits halves it down to */
const MIN_WRITES_PER_SECOND = 1;

/** The rate a run of landed writes raises it up to, when the cluster has no send cap */
export const MAX_WRITES_PER_SECOND = 20;

/** Writes per second added after {@link WRITES_PER_STEP} landed writes in a row */
const WRITES_PER_SECOND_STEP = 1;

const WRITES_PER_STEP = 10;

/** A worker's first pause after a failed write that is not a parsed 429; each failure in a row doubles it */
const FAILED_WRITE_BACKOFF_MS = 500;

const MAX_FAILED_WRITE_BACKOFF_MS = 8000;

/**
 * A pace shared by all workers, starting at `startPerSecond`: `turnIn` is the ms a caller waits so turns come
 * `1000 / rate` ms apart; a rate limit halves the rate, and {@link WRITES_PER_STEP} landed writes in a row raise it
 * up to `maxPerSecond`.
 */
export const paceFor = (maxPerSecond: number) => (startPerSecond: number) => {
  let perSecond = startPerSecond;
  let landedInRow = 0;
  let next = 0;
  return {
    turnIn: () => {
      const now = Date.now();
      const at = Math.max(now, next);
      next = at + 1000 / perSecond;
      return at - now;
    },
    recordWrite: () => {
      landedInRow++;
      if (landedInRow < WRITES_PER_STEP) return;
      landedInRow = 0;
      // A start above the ceiling is kept, not lowered by a landed write
      if (perSecond >= maxPerSecond) return;
      perSecond = Math.min(perSecond + WRITES_PER_SECOND_STEP, maxPerSecond);
    },
    recordFailure: () => {
      landedInRow = 0;
    },
    recordRateLimit: () => {
      landedInRow = 0;
      perSecond = Math.max(
        perSecond / 2,
        Math.min(perSecond, MIN_WRITES_PER_SECOND)
      );
    },
  };
};

/** The pause after `previous` ms, for one more failed write in a row */
export const nextBackoff = (previous: number) =>
  Math.min(
    previous ? previous * 2 : FAILED_WRITE_BACKOFF_MS,
    MAX_FAILED_WRITE_BACKOFF_MS
  );

/** A buffer write that got no answer within the time `awaitAnswerWith` was given */
export class UnansweredWriteError extends Error {}

/**
 * `send`, or a rejection with {@link UnansweredWriteError} once `ms` pass, or with the stop's reason once
 * `abortController` aborts. The request is not aborted: `PgTx.send` goes on, fresh-blockhash resends included. A write
 * that lands late is found by a later buffer read, and may already have been sent again (a second fee), so its late
 * outcome goes to the debug log only.
 */
export const awaitAnswerWith =
  (ms: number) =>
  (abortController: AbortController | undefined) =>
  <T>(send: Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        reject(new UnansweredWriteError(`No answer in ${ms / 1000} s`));
      }, ms);
      const signal = abortController?.signal;
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      if (signal?.aborted) onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      send
        .then(
          (value) => {
            if (timedOut) {
              log.debug("A buffer write answered after its time limit", {
                context: { ms },
              });
            }
            resolve(value);
          },
          (e: unknown) => {
            if (timedOut) {
              log.debug("A buffer write failed after its time limit", {
                context: { ms, error: toError(e).message },
              });
            }
            reject(e);
          }
        )
        .finally(() => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
        });
    });
