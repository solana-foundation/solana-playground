/**
 * The browser can delete the files database under an open page (site data
 * cleared, Safari's storage eviction), and another tab can then create it
 * afresh. The files backend refuses that database from then on, so nothing
 * the page writes is saved until a reload (HOO-3087); a database the backend
 * cannot tell from a recreated one still reads, but takes no write either.
 * On a full disk or quota the page goes on with files kept in memory, where
 * writes succeed and none is saved (HOO-3109). Every refusal is the same, so
 * the page reports the first failure once, here, and keeps the user told.
 */
import type { StorageLostCause } from "@/shared/lib/indexeddb-retry";
import { storageLostCauseOf } from "@/shared/lib/indexeddb-retry";
import { createLogger } from "@/shared/lib/logger";

const log = createLogger("persistence:storage-lost");

/** What the notice says, by why nothing is saved */
export const STORAGE_LOST_MESSAGE: Readonly<Record<StorageLostCause, string>> =
  {
    deleted:
      "Your browser cleared this site's storage, so the open files are no longer being saved. Copy your work, then reload.",
    replaced:
      "Your browser cleared this site's storage, so the open files are no longer being saved. Copy your work, then reload.",
    // The first open had no room for the marker: storage may be intact
    unverified:
      "Playground can't confirm your browser kept this site's storage, so the open files are no longer being saved. Copy your work, then reload.",
    // The open can fail for it too, and then no saved project shows
    full: "This browser is out of storage space, so it isn't saving your changes, and saved projects may not show. Copy your work, free up some space, then reload.",
  };

/** What the page's one report says, by cause; error tracking groups by it */
const REPORT: Readonly<Record<StorageLostCause, string>> = {
  deleted: "The files database is no longer the one the page loaded",
  replaced: "The files database is no longer the one the page loaded",
  unverified: "The files database is no longer the one the page loaded",
  full: "The browser has no room left for the files database",
};

/** What the notice adds for someone signed in */
export const STORAGE_LOST_SYNCED_MESSAGE =
  "Work synced to your account is safe.";

/**
 * How long after the notice is shown a later refusal shows it again. The
 * user may close it while every save still fails; shown again by its id, a
 * notice still on screen stays one.
 */
export const RESHOW_AFTER_MS = 60_000;

/** What shows the notice; it gets the cause and what its Reload button calls */
export type ShowStorageLostNotice = (
  cause: StorageLostCause,
  reload: () => void
) => void;

/**
 * This page's progress: nothing lost yet, or the notice owed, or shown at
 * `shownAt`. Once lost, the page stays lost: only a reload brings the files
 * back.
 */
type State =
  | { kind: "fine" }
  | { kind: "notice-due"; cause: StorageLostCause }
  | { kind: "notice-shown"; cause: StorageLostCause; shownAt: number };

let state: State = { kind: "fine" };
let show: ShowStorageLostNotice | undefined;
let reload = () => globalThis.location.reload();

const showIfDue = () => {
  if (state.kind !== "notice-due" || !show) return;
  state = { kind: "notice-shown", cause: state.cause, shownAt: Date.now() };
  show(state.cause, () => reload());
};

/** A name and a message, when `error` has them as strings */
const detailsOf = (error: unknown) => {
  if (typeof error !== "object" || error === null) return {};
  const { name, message } = error as { name?: unknown; message?: unknown };
  return {
    ...(typeof name === "string" && { name }),
    ...(typeof message === "string" && { message }),
  };
};

/** What the browser failed with, when `error` wraps it */
const browserErrorOf = (error: unknown) => {
  const { name, message } = detailsOf((error as { cause?: unknown }).cause);
  return {
    ...(name !== undefined && { browserError: name }),
    ...(message !== undefined && { browserMessage: message }),
  };
};

/**
 * Records a refusal of the files database, or a lack of room in it
 * (`storageLostErrorFor`). The first one
 * reports it and shows the notice, or owes it until something registers to
 * show it. A later one shows the notice again once `RESHOW_AFTER_MS` has
 * passed since it was last shown, and reports nothing: the logger reports no
 * other copy of these errors either (`isStorageLost`). Any other error is
 * ignored.
 *
 * @param error what the backend refused the database with
 */
export const noticeStorageLost = (error: unknown) => {
  const cause = storageLostCauseOf(error);
  if (!cause) return;
  if (state.kind === "fine") {
    state = { kind: "notice-due", cause };
    log.warn(REPORT[cause], {
      report: true,
      context: { cause, ...detailsOf(error), ...browserErrorOf(error) },
    });
  } else if (
    state.kind === "notice-shown" &&
    Date.now() - state.shownAt >= RESHOW_AFTER_MS
  ) {
    state = { kind: "notice-due", cause: state.cause };
  }
  showIfDue();
};

/**
 * Registers what shows the notice; a notice already owed shows at once.
 * Returns the unregister, which leaves a later registration in place.
 */
export const setStorageLostNotice = (next: ShowStorageLostNotice) => {
  show = next;
  showIfDue();
  return () => {
    if (show === next) show = undefined;
  };
};

/** Test seam: nothing lost, nothing registered, the page's own reload */
export const resetStorageLost = () => {
  state = { kind: "fine" };
  show = undefined;
  reload = () => globalThis.location.reload();
};

/** Test seam: what the notice's Reload calls, until `resetStorageLost` */
export const setStorageLostReload = (next: () => void) => {
  reload = next;
};

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeAll, beforeEach, afterEach } =
    import.meta.vitest;

  describe("shared/lib/storage-lost", () => {
    let retry: typeof import("@/shared/lib/indexeddb-retry");
    let logger: typeof import("@/shared/lib/logger");
    beforeAll(async () => {
      retry = await import("@/shared/lib/indexeddb-retry");
      logger = await import("@/shared/lib/logger");
    });

    let logged: ReturnType<typeof logger.memoryProvider>;
    const deleted = () => retry.storageLostErrorFor("deleted")("x was deleted");

    beforeEach(() => {
      vi.useFakeTimers();
      resetStorageLost();
      logged = logger.memoryProvider();
      logger.initLogger({ providers: [logged] });
    });

    afterEach(() => {
      vi.useRealTimers();
      logger.resetLogger();
    });

    it("reports the first refusal once, naming its cause, and no later one", () => {
      noticeStorageLost(deleted());
      vi.advanceTimersByTime(RESHOW_AFTER_MS);
      noticeStorageLost(deleted());

      expect(logged.entries).toEqual([
        expect.objectContaining({
          ns: "persistence:storage-lost",
          report: true,
          context: {
            cause: "deleted",
            name: "DatabaseDeletedError",
            message: "x was deleted",
          },
        }),
      ]);
    });

    it("reports a full disk as its own message, not a lost database", () => {
      noticeStorageLost(
        retry.withCause(
          retry.storageLostErrorFor("full")("no room"),
          retry.namedError("QuotaExceededError", "quota")
        )
      );

      expect(logged.entries).toEqual([
        expect.objectContaining({
          level: "warn",
          report: true,
          message: "The browser has no room left for the files database",
          context: {
            cause: "full",
            name: "DatabaseFullError",
            message: "no room",
            browserError: "QuotaExceededError",
            browserMessage: "quota",
          },
        }),
      ]);
    });

    it("ignores an error that is no refusal", () => {
      const showNotice = vi.fn();
      setStorageLostNotice(showNotice);

      noticeStorageLost(new Error("quota"));

      expect(showNotice).not.toHaveBeenCalled();
      expect(logged.entries).toEqual([]);
    });

    it("shows the notice again only once a minute has passed", () => {
      const showNotice = vi.fn();
      setStorageLostNotice(showNotice);

      noticeStorageLost(deleted());
      noticeStorageLost(deleted());
      vi.advanceTimersByTime(RESHOW_AFTER_MS - 1);
      noticeStorageLost(deleted());
      expect(showNotice).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1);
      noticeStorageLost(deleted());
      expect(showNotice).toHaveBeenCalledTimes(2);
    });

    it("keeps the first cause for the page", () => {
      const showNotice = vi.fn();
      setStorageLostNotice(showNotice);

      noticeStorageLost(retry.storageLostErrorFor("unverified")("no marker"));
      vi.advanceTimersByTime(RESHOW_AFTER_MS);
      noticeStorageLost(deleted());

      expect(showNotice.mock.calls.map(([cause]) => cause)).toEqual([
        "unverified",
        "unverified",
      ]);
    });

    it("gives the notice a reload that calls the page's", () => {
      const pageReload = vi.fn();
      setStorageLostReload(pageReload);
      const showNotice = vi.fn<ShowStorageLostNotice>();
      setStorageLostNotice(showNotice);

      noticeStorageLost(deleted());
      showNotice.mock.calls[0][1]();

      expect(pageReload).toHaveBeenCalledOnce();
    });

    it("keeps a later registration when an earlier one unregisters", () => {
      const first = vi.fn();
      const second = vi.fn();
      const unregisterFirst = setStorageLostNotice(first);
      setStorageLostNotice(second);

      unregisterFirst();
      noticeStorageLost(deleted());

      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledOnce();
    });

    it("owes the notice while nothing shows it", () => {
      const showNotice = vi.fn();
      setStorageLostNotice(showNotice)();

      noticeStorageLost(deleted());
      setStorageLostNotice(showNotice);

      expect(showNotice).toHaveBeenCalledOnce();
    });
  });
}
