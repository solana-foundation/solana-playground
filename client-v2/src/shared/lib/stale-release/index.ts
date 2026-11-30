/**
 * A tab opened before a deploy still runs the old release, and asks for its
 * chunks by the old names; the deploy removed them, so the load fails (HOO-3026).
 * Nothing in the page can fix that, but a reload brings the new release.
 */

/**
 * What the toast, the view's callout and the crash screen say about a chunk
 * that failed with a network. The callout and the crash screen show it for
 * any such failure, also in the moment before the one automatic reload; the
 * toast only when the page will not reload by itself (the one reload did not
 * help, or the tab cannot record that it reloaded).
 */
export const STALE_RELEASE_MESSAGE =
  "Part of Playground didn't load, likely because a new version is out. Reload to get it.";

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

/** Why the page asked the user to reload instead of reloading itself */
type NoticeReason = "reloaded-recently" | "storage-unavailable";

/**
 * Whether `error` is a chunk a release removed: a chunk failure with a
 * network. Offline, the network is to blame and the page's usual fallback
 * stands; `navigator.onLine` is what `recover` goes by too.
 *
 * @param error what was thrown
 */
export const isStaleChunkError = (error: unknown): boolean =>
  globalThis.navigator.onLine && isChunkLoadError(error);

/**
 * What a recovery did. `offline`: nothing, since a reload without a network
 * loses the app (there is no service worker) and no release is to blame.
 * `leaving`: nothing, since the page is on its way out and its chunk loads
 * fail with it; Firefox does that.
 * `notice`: asked the user to reload, saying why it did not itself; `first`
 * is the page's first notice, the one worth a report.
 */
export type StaleReleaseRecovery =
  | { outcome: "reload" }
  | { outcome: "offline" }
  | { outcome: "leaving" }
  | { outcome: "notice"; reason: NoticeReason; first: boolean };

export interface StaleReleaseDeps {
  /** The tab's session storage; may throw where storage is blocked */
  storage: () => Pick<Storage, "getItem" | "setItem">;
  reload: () => void;
  now: () => number;
  isOnline: () => boolean;
  /**
   * The page has started to go away (a reload, a link, a closed tab). Firefox
   * then fails the chunks still loading, and a reload of ours would replace
   * wherever the user was going.
   */
  isLeaving: () => boolean;
}

/** What shows the notice; it gets what its Reload button calls */
export type ShowStaleReleaseNotice = (reload: () => void) => void;

/** When this tab last reloaded for a removed chunk; per tab, so it outlives the reload */
const RELOADED_AT_KEY = "pg:stale-release-reloaded-at";

/**
 * A reload this recent did not bring the chunk back (a cached page, a deploy
 * still rolling out), so another would loop: the user is asked instead
 */
const RELOAD_GUARD_MS = 5 * 60 * 1000;

/**
 * This page's progress: a reload under way, or the one notice owed or shown.
 * Both notice states are final for the page: the user decides when to reload.
 */
type State =
  | { kind: "idle" }
  | { kind: "reloading" }
  | { kind: "notice-due"; reason: NoticeReason }
  | { kind: "notice-shown"; reason: NoticeReason };

/**
 * One page's recovery from removed chunks: reloads once, stamped in session
 * storage, and asks the user after that. A stamp from the future (a clock set
 * back) does not count as recent.
 */
export const createStaleRelease = (deps: StaleReleaseDeps) => {
  let state: State = { kind: "idle" };
  let show: ShowStaleReleaseNotice | undefined;

  const showIfDue = () => {
    if (state.kind !== "notice-due" || !show) return;
    state = { kind: "notice-shown", reason: state.reason };
    show(deps.reload);
  };

  /** Stamps the reload, or says why it may not go ahead */
  const stamp = () => {
    try {
      const store = deps.storage();
      const age = deps.now() - Number(store.getItem(RELOADED_AT_KEY) ?? 0);
      if (age >= 0 && age < RELOAD_GUARD_MS) return "reloaded-recently";
      store.setItem(RELOADED_AT_KEY, String(deps.now()));
      return "stamped";
    } catch {
      // Without a stamp the next load could not tell it reloaded: no guard, no reload
      return "storage-unavailable";
    }
  };

  /**
   * Reloads the page once for a chunk the deploy removed. If this tab
   * reloaded for one a moment ago, or cannot record that it did, it shows the
   * notice instead, once per page; after that it only answers `notice`, and
   * never reloads or stamps again on its own. Call it only for an error
   * `isChunkLoadError` recognised.
   */
  const recover = (): StaleReleaseRecovery => {
    if (state.kind === "reloading") return { outcome: "reload" };
    if (state.kind === "notice-due" || state.kind === "notice-shown") {
      return { outcome: "notice", reason: state.reason, first: false };
    }
    if (!deps.isOnline()) return { outcome: "offline" };
    if (deps.isLeaving()) return { outcome: "leaving" };
    const stamped = stamp();
    if (stamped === "stamped") {
      state = { kind: "reloading" };
      deps.reload();
      return { outcome: "reload" };
    }
    state = { kind: "notice-due", reason: stamped };
    showIfDue();
    return { outcome: "notice", reason: stamped, first: true };
  };

  /**
   * Registers what shows the notice; a notice already due shows at once.
   * Returns the unregister.
   */
  const setNotice = (next: ShowStaleReleaseNotice) => {
    show = next;
    showIfDue();
    return () => {
      if (show === next) show = undefined;
    };
  };

  return { recover, setNotice };
};

/**
 * How long after `beforeunload` the page still counts as going away. The
 * event can be cancelled and the page stay; a removed chunk in that window is
 * then only logged, and the view's own fallback offers the reload.
 */
const LEAVING_GRACE_MS = 10 * 1000;

let leftAt: number | undefined;
globalThis.addEventListener?.("beforeunload", () => {
  leftAt = Date.now();
});
globalThis.addEventListener?.("pageshow", () => {
  leftAt = undefined;
});

const thisPage = createStaleRelease({
  storage: () => globalThis.sessionStorage,
  reload: () => globalThis.location.reload(),
  now: () => Date.now(),
  isOnline: () => globalThis.navigator.onLine,
  isLeaving: () =>
    leftAt !== undefined && Date.now() - leftAt < LEAVING_GRACE_MS,
});

/**
 * `createStaleRelease`'s `recover` for this page. Callers go through
 * `recoverFromStaleChunk` (`shared/lib/logger`), which also logs it.
 */
export const recoverFromStaleRelease = thisPage.recover;

/** `createStaleRelease`'s `setNotice` for this page */
export const setStaleReleaseNotice = thisPage.setNotice;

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

    describe("isStaleChunkError", () => {
      const goOnline = (isOnline: boolean) =>
        vi.spyOn(navigator, "onLine", "get").mockReturnValue(isOnline);

      it("should take a chunk failure online for a stale release", () => {
        goOnline(true);
        expect(isStaleChunkError(jsChunkError())).toBe(true);
      });

      it("should not blame a release for a chunk failure offline", () => {
        goOnline(false);
        expect(isStaleChunkError(jsChunkError())).toBe(false);
      });

      it("should not take another error for one", () => {
        goOnline(true);
        expect(isStaleChunkError(new Error("view broke"))).toBe(false);
      });
    });

    describe("createStaleRelease", () => {
      let store: Map<string, string>;
      let reload: ReturnType<typeof vi.fn<() => void>>;
      let clock: number;
      let online: boolean;
      let leaving: boolean;
      const tabStorage = () => ({
        // eslint-disable-next-line unicorn/no-null -- Storage's own answer for a missing key
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      });
      /** A page load in this tab: fresh module state, the tab's storage */
      const load = () =>
        createStaleRelease({
          storage: tabStorage,
          reload,
          now: () => clock,
          isOnline: () => online,
          isLeaving: () => leaving,
        });

      beforeEach(() => {
        store = new Map();
        reload = vi.fn<() => void>();
        clock = 1_000_000;
        online = true;
        leaving = false;
      });

      it("should reload the first time", () => {
        expect(load().recover()).toEqual({ outcome: "reload" });
        expect(reload).toHaveBeenCalledOnce();
      });

      it("should not reload again when the reload brought no fix", () => {
        load().recover();
        clock += 3000;
        const page = load();
        const show = vi.fn();
        page.setNotice(show);

        expect(page.recover()).toEqual({
          outcome: "notice",
          reason: "reloaded-recently",
          first: true,
        });
        expect(reload).toHaveBeenCalledOnce();
        expect(show).toHaveBeenCalledWith(reload);
      });

      it("should reload again once the last reload is long past", () => {
        load().recover();
        clock += 60 * 60 * 1000;

        expect(load().recover()).toEqual({ outcome: "reload" });
        expect(reload).toHaveBeenCalledTimes(2);
      });

      it("should reload when the stamp is from the future, as after a clock set back", () => {
        store.set(RELOADED_AT_KEY, String(clock + 60_000));

        expect(load().recover()).toEqual({ outcome: "reload" });
      });

      it("should reload once when several chunks fail together", () => {
        const page = load();
        page.recover();

        expect(page.recover()).toEqual({ outcome: "reload" });
        expect(reload).toHaveBeenCalledOnce();
      });

      it("should leave a page that is going away alone", () => {
        leaving = true;
        const page = load();
        const show = vi.fn();
        page.setNotice(show);

        expect(page.recover()).toEqual({ outcome: "leaving" });
        expect(reload).not.toHaveBeenCalled();
        expect(show).not.toHaveBeenCalled();
        expect(store.size).toBe(0);
      });

      it("should still reload once the page stayed after all", () => {
        leaving = true;
        const page = load();
        page.recover();
        leaving = false;

        expect(page.recover()).toEqual({ outcome: "reload" });
        expect(reload).toHaveBeenCalledOnce();
      });

      it("should neither reload nor ask while offline", () => {
        online = false;
        const page = load();
        const show = vi.fn();
        page.setNotice(show);

        expect(page.recover()).toEqual({ outcome: "offline" });
        expect(reload).not.toHaveBeenCalled();
        expect(show).not.toHaveBeenCalled();
        expect(store.size).toBe(0);
      });

      it("should ask, not reload, when storage is unavailable", () => {
        const page = createStaleRelease({
          storage: () => {
            throw new DOMException("denied", "SecurityError");
          },
          reload,
          now: () => clock,
          isOnline: () => true,
          isLeaving: () => false,
        });
        const show = vi.fn();
        page.setNotice(show);

        expect(page.recover()).toEqual({
          outcome: "notice",
          reason: "storage-unavailable",
          first: true,
        });
        expect(reload).not.toHaveBeenCalled();
        expect(show).toHaveBeenCalledOnce();
      });

      it("should ask, not reload, when the stamp cannot be written", () => {
        const page = createStaleRelease({
          storage: () => ({
            // eslint-disable-next-line unicorn/no-null -- Storage's own answer for a missing key
            getItem: () => null,
            setItem: () => {
              throw new DOMException("full", "QuotaExceededError");
            },
          }),
          reload,
          now: () => clock,
          isOnline: () => true,
          isLeaving: () => false,
        });

        expect(page.recover().outcome).toBe("notice");
        expect(reload).not.toHaveBeenCalled();
      });

      it("should show a notice raised before anyone listened once someone does", () => {
        store.set(RELOADED_AT_KEY, String(clock));
        const page = load();
        page.recover();
        const show = vi.fn();
        page.setNotice(show);

        expect(show).toHaveBeenCalledOnce();
      });

      it("should show the notice once per page however many chunks fail", () => {
        store.set(RELOADED_AT_KEY, String(clock));
        const page = load();
        const show = vi.fn();
        page.setNotice(show);
        page.recover();
        page.recover();

        expect(show).toHaveBeenCalledOnce();
      });

      it("should mark only the page's first notice as first", () => {
        store.set(RELOADED_AT_KEY, String(clock));
        const page = load();

        expect(page.recover()).toEqual({
          outcome: "notice",
          reason: "reloaded-recently",
          first: true,
        });
        expect(page.recover()).toEqual({
          outcome: "notice",
          reason: "reloaded-recently",
          first: false,
        });
      });

      it("should neither reload nor stamp once the notice is due, even when the guard has passed", () => {
        store.set(RELOADED_AT_KEY, String(clock));
        const page = load();
        page.recover();
        clock += 60 * 60 * 1000;

        expect(page.recover().outcome).toBe("notice");
        expect(reload).not.toHaveBeenCalled();
        expect(store.get(RELOADED_AT_KEY)).toBe(String(clock - 60 * 60 * 1000));
      });

      it("should not show the notice through an unregistered listener", () => {
        store.set(RELOADED_AT_KEY, String(clock));
        const page = load();
        const show = vi.fn();
        page.setNotice(show)();
        page.recover();

        expect(show).not.toHaveBeenCalled();
      });
    });
  });
}
