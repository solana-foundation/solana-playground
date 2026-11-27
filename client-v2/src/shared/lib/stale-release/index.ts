/**
 * A tab opened before a deploy still runs the old release, and asks for its
 * chunks by the old names; the deploy removed them, so the load fails (HOO-3026).
 * Nothing in the page can fix that, but a reload brings the new release.
 */

/** webpack's message for a JS or a CSS chunk it could not load */
const CHUNK_FAILED = /Loading (CSS )?chunk [\w-]+ failed/;

/**
 * Whether `error` is webpack failing to load a chunk: a `ChunkLoadError` for
 * JS, `CSS_CHUNK_LOAD_FAILED` from mini-css-extract for CSS, or either one's
 * message, which is all an error event carries when its error is lost
 */
export const isChunkLoadError = (error: unknown): boolean => {
  if (typeof error === "string") return CHUNK_FAILED.test(error);
  if (typeof error !== "object" || error === null) return false;
  const { name, code, message } = error as {
    name?: unknown;
    code?: unknown;
    message?: unknown;
  };
  return (
    name === "ChunkLoadError" ||
    code === "CSS_CHUNK_LOAD_FAILED" ||
    (typeof message === "string" && CHUNK_FAILED.test(message))
  );
};

/** What `recoverFromStaleRelease` did: reloaded the page, or asked the user to */
export type StaleReleaseOutcome = "reload" | "notice";

export interface StaleReleaseDeps {
  /** The tab's session storage; may throw where storage is blocked */
  storage: () => Pick<Storage, "getItem" | "setItem">;
  reload: () => void;
  now: () => number;
}

/** When this tab last reloaded for a removed chunk; per tab, so it outlives the reload */
const RELOADED_AT_KEY = "pg:stale-release-reloaded-at";

/**
 * A reload this recent did not bring the chunk back (a cached page, a deploy
 * still rolling out), so another would loop: the user is asked instead
 */
const RELOAD_GUARD_MS = 5 * 60 * 1000;

const defaults: StaleReleaseDeps = {
  storage: () => globalThis.sessionStorage,
  reload: () => globalThis.location.reload(),
  now: () => Date.now(),
};

/** What shows the notice; it gets what its Reload button calls */
type ShowNotice = (reload: () => void) => void;

/** Whether this page has already started a reload */
let reloading = false;
/** The reload a notice this page owes would offer; unset while none is owed */
let noticeDue: (() => void) | undefined;
let noticeShown = false;
let showNotice: ShowNotice | undefined;

const notify = (reload: () => void) => {
  noticeDue = reload;
  if (noticeShown || !showNotice) return;
  noticeShown = true;
  showNotice(reload);
};

/** Stamps the reload and says whether it may go ahead; no storage, no guard, no reload */
const mayReload = ({ storage, now }: StaleReleaseDeps) => {
  try {
    const store = storage();
    const last = Number(store.getItem(RELOADED_AT_KEY));
    if (last && now() - last < RELOAD_GUARD_MS) return false;
    store.setItem(RELOADED_AT_KEY, String(now()));
    return true;
  } catch {
    return false;
  }
};

/**
 * Reloads the page once for a chunk the deploy removed. If this tab reloaded
 * for one a moment ago, or cannot record that it did, it does not reload
 * again: it shows the notice `setStaleReleaseNotice` registered, once per page.
 * Call it only for an error `isChunkLoadError` recognised.
 */
export const recoverFromStaleReleaseWith =
  (deps: StaleReleaseDeps) => (): StaleReleaseOutcome => {
    if (reloading) return "reload";
    if (mayReload(deps)) {
      reloading = true;
      deps.reload();
      return "reload";
    }
    notify(deps.reload);
    return "notice";
  };

/** `recoverFromStaleReleaseWith` on this tab's storage, clock and reload */
export const recoverFromStaleRelease = recoverFromStaleReleaseWith(defaults);

/**
 * Registers what shows the "new version" notice; a notice already due shows
 * at once. Returns the unregister.
 */
export const setStaleReleaseNotice = (show: ShowNotice) => {
  showNotice = show;
  if (noticeDue) notify(noticeDue);
  return () => {
    if (showNotice === show) showNotice = undefined;
  };
};

/** Forgets this page's state, as a fresh page load would; tests only */
export const resetStaleRelease = () => {
  reloading = false;
  noticeDue = undefined;
  noticeShown = false;
  showNotice = undefined;
};

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeEach } = import.meta.vitest;

  /** webpack's own shapes: `ChunkLoadError` for JS, `CSS_CHUNK_LOAD_FAILED` for CSS */
  const jsChunkError = () => {
    const error = new Error(
      "Loading chunk 812 failed.\n(error: https://beta.solpg.io/static/js/812.js)"
    );
    error.name = "ChunkLoadError";
    return error;
  };
  const cssChunkError = () => {
    const error = new Error(
      "Loading CSS chunk 1076 failed.\n(/static/css/1076.css)"
    ) as Error & { code?: string };
    error.code = "CSS_CHUNK_LOAD_FAILED";
    return error;
  };

  describe("shared/lib/stale-release", () => {
    describe("isChunkLoadError", () => {
      it.each([
        ["a ChunkLoadError", jsChunkError()],
        ["a CSS chunk failure", cssChunkError()],
        [
          "a CSS chunk failure by message alone",
          new Error("Loading CSS chunk 1076 failed.\n(/static/css/1076.css)"),
        ],
        [
          "an error event's message, with no error object",
          "Uncaught ChunkLoadError: Loading chunk 812 failed.",
        ],
      ])("should recognise %s", (_, error) => {
        expect(isChunkLoadError(error)).toBe(true);
      });

      it.each([
        ["a TypeError", new TypeError("x is undefined")],
        ["a failed fetch", new TypeError("Failed to fetch")],
        ["a user's program output", new Error("Loading accounts failed")],
        // eslint-disable-next-line unicorn/no-null -- what a thrown null arrives as
        ["null", null],
        ["undefined", undefined],
        ["a number", 42],
      ])("should not recognise %s", (_, error) => {
        expect(isChunkLoadError(error)).toBe(false);
      });
    });

    describe("recoverFromStaleRelease", () => {
      let store: Map<string, string>;
      let reload: ReturnType<typeof vi.fn<() => void>>;
      let clock: number;
      const deps = (): StaleReleaseDeps => ({
        storage: () => ({
          // eslint-disable-next-line unicorn/no-null -- Storage's own answer for a missing key
          getItem: (key) => store.get(key) ?? null,
          setItem: (key, value) => void store.set(key, value),
        }),
        reload,
        now: () => clock,
      });

      beforeEach(() => {
        resetStaleRelease();
        store = new Map();
        reload = vi.fn<() => void>();
        clock = 1_000_000;
      });

      it("should reload the first time", () => {
        expect(recoverFromStaleReleaseWith(deps())()).toBe("reload");
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it("should not reload again when the reload brought no fix", () => {
        recoverFromStaleReleaseWith(deps())();
        // The reloaded page: a fresh module, the same tab's storage
        resetStaleRelease();
        clock += 3_000;
        const show = vi.fn();
        setStaleReleaseNotice(show);

        expect(recoverFromStaleReleaseWith(deps())()).toBe("notice");
        expect(reload).toHaveBeenCalledTimes(1);
        expect(show).toHaveBeenCalledTimes(1);
      });

      it("should reload again once the last reload is long past", () => {
        recoverFromStaleReleaseWith(deps())();
        resetStaleRelease();
        clock += 60 * 60 * 1000;

        expect(recoverFromStaleReleaseWith(deps())()).toBe("reload");
        expect(reload).toHaveBeenCalledTimes(2);
      });

      it("should reload once when several chunks fail together", () => {
        recoverFromStaleReleaseWith(deps())();
        expect(recoverFromStaleReleaseWith(deps())()).toBe("reload");
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it("should show the notice, not reload, when storage is unavailable", () => {
        const show = vi.fn();
        setStaleReleaseNotice(show);
        const outcome = recoverFromStaleReleaseWith({
          storage: () => {
            throw new DOMException("denied", "SecurityError");
          },
          reload,
          now: () => clock,
        })();

        expect(outcome).toBe("notice");
        expect(reload).not.toHaveBeenCalled();
        expect(show).toHaveBeenCalledWith(reload);
      });

      it("should show the notice, not reload, when the stamp cannot be written", () => {
        const outcome = recoverFromStaleReleaseWith({
          storage: () => ({
            // eslint-disable-next-line unicorn/no-null -- Storage's own answer for a missing key
            getItem: () => null,
            setItem: () => {
              throw new DOMException("full", "QuotaExceededError");
            },
          }),
          reload,
          now: () => clock,
        })();

        expect(outcome).toBe("notice");
        expect(reload).not.toHaveBeenCalled();
      });

      it("should show a notice raised before anyone listened once someone does", () => {
        store.set("pg:stale-release-reloaded-at", String(clock));
        recoverFromStaleReleaseWith(deps())();
        const show = vi.fn();
        setStaleReleaseNotice(show);

        expect(show).toHaveBeenCalledTimes(1);
      });

      it("should show the notice once per page however many chunks fail", () => {
        store.set("pg:stale-release-reloaded-at", String(clock));
        const show = vi.fn();
        setStaleReleaseNotice(show);
        recoverFromStaleReleaseWith(deps())();
        recoverFromStaleReleaseWith(deps())();

        expect(show).toHaveBeenCalledTimes(1);
      });
    });
  });
}
