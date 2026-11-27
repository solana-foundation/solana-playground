import type { StaleReleaseRecovery } from "@/shared/lib/stale-release";
import { recoverFromStaleRelease } from "@/shared/lib/stale-release";

import type { Log } from "./logger";

/**
 * Recovers from a chunk the deploy removed (`recoverFromStaleRelease`) and
 * logs what it did as `log`'s warning. A reload or an offline failure is no
 * bug: a breadcrumb only (HOO-3026). A notice is reported, once per page: the
 * one reload did not bring the chunk back, which may be more than a release
 * changing under the tab.
 */
export const recoverFromStaleChunk = (log: Log): StaleReleaseRecovery => {
  const recovery = recoverFromStaleRelease();
  log.warn("A chunk of an older release is gone", {
    report: recovery.outcome === "notice",
    context: recovery,
  });
  return recovery;
};
