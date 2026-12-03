import type { StaleReleaseRecovery } from "@/shared/lib/stale-release";
import { recoverFromStaleRelease } from "@/shared/lib/stale-release";

import type { Log } from "./logger";

/** webpack's `type` and `request` on a chunk error, the ones that are strings */
const chunkDetails = (error: unknown) => {
  if (typeof error !== "object" || error === null) return {};
  const { type, request } = error as { type?: unknown; request?: unknown };
  return {
    ...(typeof type === "string" && { type }),
    ...(typeof request === "string" && { request }),
  };
};

/**
 * The notices worth a report: the one reload did not help, or the tab cannot
 * guard a loop. A run under way or a reload the user cancelled is no bug.
 */
const REPORTED: ReadonlySet<string> = new Set([
  "reloaded-recently",
  "storage-unavailable",
]);

/**
 * Recovers from a chunk the deploy removed (`recoverFromStaleRelease`) and
 * logs what it did as `log`'s warning, with the error, webpack's `type` and
 * `request`, and `context` from the caller. A reload, an offline failure or a page going away is
 * no bug: a breadcrumb only (HOO-3026), and so is a notice for a run under way
 * or a cancelled reload. Otherwise the page's first notice is reported, its
 * `reason` saying which: `reloaded-recently` (the one reload did not bring
 * the chunk back, which may be more than a release changing under the tab) or
 * `storage-unavailable` (no reload happened; the tab cannot guard a loop).
 *
 * @param log the caller's logger
 * @param failure the error `isChunkLoadError` recognised, and what the
 * caller knows, such as the stage that failed
 * @returns what the recovery did
 */
export const recoverFromStaleChunk = (
  log: Log,
  { error, context }: { error: unknown; context?: Record<string, unknown> }
): StaleReleaseRecovery => {
  const recovery = recoverFromStaleRelease();
  log.warn("A chunk of an older release is gone", {
    report:
      recovery.outcome === "notice" &&
      recovery.first &&
      REPORTED.has(recovery.reason),
    context: {
      ...recovery,
      error: String(error),
      ...chunkDetails(error),
      ...context,
    },
  });
  return recovery;
};
