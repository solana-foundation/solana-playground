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

/**
 * Why the page asked the user to reload instead of reloading itself:
 * `run-under-way` is a build or deploy a reload would cut off,
 * `unsaved-project` a project held only in memory that a reload would drop,
 * and `reload-cancelled` a reload of ours the page outlived (a `beforeunload`
 * prompt the user answered by staying)
 */
type NoticeReason =
  | "reloaded-recently"
  | "storage-unavailable"
  | "run-under-way"
  | "unsaved-project"
  | "reload-cancelled";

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
  /**
   * Reloads the page. The automatic reload passes `mayGoOn`, to call just
   * before the page goes: whatever came before it (the editor's saves) can
   * take a while, and a run started or a network lost meanwhile stops it.
   * The notice's Reload is the user's own word and passes nothing.
   */
  reload: (mayGoOn?: () => boolean) => void;
  now: () => number;
  isOnline: () => boolean;
  /**
   * The page has started to go away (a reload, a link, a closed tab). Firefox
   * then fails the chunks still loading, and a reload of ours would replace
   * wherever the user was going.
   */
  isLeaving: () => boolean;
  /**
   * A build or deploy is running. A reload would cut it off partway, and a
   * deploy cut off leaves its buffer account funded, so the page asks instead.
   */
  isBusy: () => boolean;
  /**
   * The open project lives only in memory: a shared link not saved as a
   * project. A reload fetches the link again and drops every edit made to it.
   */
  isUnsavedProject: () => boolean;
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
 * How long a page may take to go away after `reload()`, and after
 * `beforeunload`. Past it the page has stayed: the reload or the leaving was
 * cancelled.
 */
const LEAVING_GRACE_MS = 10 * 1000;

/**
 * This page's progress: a reload under way, or the one notice owed or shown.
 * Both notice states are final for the page: the user decides when to reload.
 */
type State =
  | { kind: "idle" }
  | { kind: "reloading"; since: number }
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
    show(() => deps.reload());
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
   * The automatic reload's last word, once the saves before it are done: a
   * run started during the wait asks instead, and a network lost during it
   * leaves the page as `recover` would have offline. Its stamp stays, so a
   * removed chunk soon after asks rather than reloads.
   */
  const mayGoOn = () => {
    if (state.kind !== "reloading") return false;
    if (!deps.isOnline()) {
      state = { kind: "idle" };
      return false;
    }
    if (deps.isBusy()) {
      ask("run-under-way");
      return false;
    }
    return true;
  };

  /**
   * Reloads the page once for a chunk the deploy removed. If this tab
   * reloaded for one a moment ago, cannot record that it did, is running a
   * build or deploy, or holds a project only in memory, it shows the notice
   * instead; so it does if the page is still here `LEAVING_GRACE_MS` after
   * its reload. It shows it once per page; after that it only answers
   * `notice`, and never reloads or stamps again on its own. Call it only for
   * an error `isChunkLoadError` recognised.
   */
  const recover = (): StaleReleaseRecovery => {
    if (state.kind === "reloading") {
      if (deps.now() - state.since < LEAVING_GRACE_MS) {
        return { outcome: "reload" };
      }
      return ask("reload-cancelled");
    }
    if (state.kind === "notice-due" || state.kind === "notice-shown") {
      return { outcome: "notice", reason: state.reason, first: false };
    }
    if (!deps.isOnline()) return { outcome: "offline" };
    if (deps.isLeaving()) return { outcome: "leaving" };
    // Before the stamp: no reload happens, so none is recorded
    if (deps.isBusy()) return ask("run-under-way");
    if (deps.isUnsavedProject()) return ask("unsaved-project");
    const stamped = stamp();
    if (stamped !== "stamped") return ask(stamped);
    state = { kind: "reloading", since: deps.now() };
    deps.reload(mayGoOn);
    return { outcome: "reload" };
  };

  /** Owes the page's one notice, and shows it if something listens */
  const ask = (reason: NoticeReason): StaleReleaseRecovery => {
    state = { kind: "notice-due", reason };
    showIfDue();
    return { outcome: "notice", reason, first: true };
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

/*
 * A removed chunk within `LEAVING_GRACE_MS` of `beforeunload` is only logged;
 * if the page stayed after all, the view's own fallback offers the reload.
 */
let leftAt: number | undefined;
globalThis.addEventListener?.("beforeunload", () => {
  leftAt = Date.now();
});
globalThis.addEventListener?.("pageshow", () => {
  leftAt = undefined;
});

/** No run until the flow registers its own check */
let isBusy = () => false;

/**
 * Registers what says a build or deploy is running; the flow's state lives
 * above this layer. Returns the unregister.
 */
export const setStaleReleaseBusy = (next: () => boolean) => {
  isBusy = next;
  return () => {
    if (isBusy === next) isBusy = () => false;
  };
};

/** No project held only in memory until the explorer registers its check */
let isUnsavedProject = () => false;

/**
 * Registers what says the open project lives only in memory; the explorer
 * lives above this layer. Returns the unregister.
 */
export const setStaleReleaseUnsaved = (next: () => boolean) => {
  isUnsavedProject = next;
  return () => {
    if (isUnsavedProject === next) isUnsavedProject = () => false;
  };
};

/**
 * Saves that must land before this page reloads for a removed chunk: the
 * editor's debounced autosave, which a reload would otherwise drop, since a
 * reload never disposes the models it flushes on
 */
const beforeReload = new Set<() => Promise<void> | void>();

/** How long a reload waits for those saves; a hung write must not keep it back */
const SAVE_WAIT_MS = 2000;

/**
 * Registers a save the page's stale-release reload waits for, the automatic
 * one and the notice's Reload alike. It hands back a promise while it has
 * writing to do or under way, and nothing once it has none: the reload asks
 * again until every save hands back nothing. Returns the unregister.
 */
export const onBeforeStaleReload = (save: () => Promise<void> | void) => {
  beforeReload.add(save);
  return () => void beforeReload.delete(save);
};

/**
 * Starts every save at once and waits until all have settled, then asks them
 * again, in rounds, until a round finds none with anything to write: typing
 * during a slow write is a new edit the first round never saw. Once a round
 * comes back empty, or `waitMs` has passed since the first, it reloads,
 * unless the page has started to go away meanwhile (a link the user followed
 * during the wait is where they are going, and a reload would replace it) or
 * `mayGoOn` says no. A save that throws or rejects counts as done: each save
 * reports its own failure, and the reload goes ahead either way.
 */
export const reloadAfterSaves = async (
  waitMs: number,
  page: {
    saves: Iterable<() => Promise<void> | void>;
    isLeaving: () => boolean;
    reload: () => void;
    mayGoOn?: () => boolean;
  }
) => {
  let stop = () => {};
  const outOfTime = new Promise<"out-of-time">((resolve) => {
    const timer = setTimeout(() => resolve("out-of-time"), waitMs);
    stop = () => clearTimeout(timer);
  });
  /** One round: whether any save had something to write */
  const round = async () => {
    const started = [...page.saves].map(async (save) => {
      const work = save();
      if (work === undefined) return false;
      await work;
      return true;
    });
    const settled = await Promise.allSettled(started);
    return settled.some((one) => one.status === "fulfilled" && one.value);
  };
  while ((await Promise.race([round(), outOfTime])) === true);
  stop();
  if (page.isLeaving()) return;
  if (page.mayGoOn?.() === false) return;
  page.reload();
};

const isLeaving = () =>
  leftAt !== undefined && Date.now() - leftAt < LEAVING_GRACE_MS;

const thisPage = createStaleRelease({
  storage: () => globalThis.sessionStorage,
  reload: (mayGoOn) =>
    void reloadAfterSaves(SAVE_WAIT_MS, {
      saves: beforeReload,
      isLeaving,
      reload: () => globalThis.location.reload(),
      mayGoOn,
    }),
  now: () => Date.now(),
  isOnline: () => globalThis.navigator.onLine,
  isLeaving,
  isBusy: () => isBusy(),
  isUnsavedProject: () => isUnsavedProject(),
});

/**
 * `createStaleRelease`'s `recover` for this page. Callers go through
 * `recoverFromStaleChunk` (`shared/lib/logger`), which also logs it.
 */
export const recoverFromStaleRelease = thisPage.recover;

/** `createStaleRelease`'s `setNotice` for this page */
export const setStaleReleaseNotice = thisPage.setNotice;

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeEach, afterEach } = import.meta
    .vitest;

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
      let reload: ReturnType<typeof vi.fn<(mayGoOn?: () => boolean) => void>>;
      let clock: number;
      let isPageOnline: boolean;
      let isPageLeaving: boolean;
      let isRunning: boolean;
      let isInMemory: boolean;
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
          isOnline: () => isPageOnline,
          isLeaving: () => isPageLeaving,
          isBusy: () => isRunning,
          isUnsavedProject: () => isInMemory,
        });
      /** What the automatic reload was told to ask before the page goes */
      const lastMayGoOn = () => {
        const mayGoOn = reload.mock.lastCall?.[0];
        if (!mayGoOn) throw new Error("no automatic reload");
        return mayGoOn;
      };

      beforeEach(() => {
        store = new Map();
        reload = vi.fn<(mayGoOn?: () => boolean) => void>();
        clock = 1_000_000;
        isPageOnline = true;
        isPageLeaving = false;
        isRunning = false;
        isInMemory = false;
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
        expect(show).toHaveBeenCalledOnce();
        show.mock.calls[0][0]();
        expect(reload).toHaveBeenCalledTimes(2);
        expect(reload).toHaveBeenLastCalledWith();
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
        isPageLeaving = true;
        const page = load();
        const show = vi.fn();
        page.setNotice(show);

        expect(page.recover()).toEqual({ outcome: "leaving" });
        expect(reload).not.toHaveBeenCalled();
        expect(show).not.toHaveBeenCalled();
        expect(store.size).toBe(0);
      });

      it("should still reload once the page stayed after all", () => {
        isPageLeaving = true;
        const page = load();
        page.recover();
        isPageLeaving = false;

        expect(page.recover()).toEqual({ outcome: "reload" });
        expect(reload).toHaveBeenCalledOnce();
      });

      it("should neither reload nor ask while offline", () => {
        isPageOnline = false;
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
          isBusy: () => false,
          isUnsavedProject: () => false,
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
          isBusy: () => false,
          isUnsavedProject: () => false,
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

      it("should ask, not reload, while a build or deploy runs", () => {
        isRunning = true;
        const page = load();
        const show = vi.fn();
        page.setNotice(show);

        expect(page.recover()).toEqual({
          outcome: "notice",
          reason: "run-under-way",
          first: true,
        });
        expect(reload).not.toHaveBeenCalled();
        expect(show).toHaveBeenCalledOnce();
        expect(store.size).toBe(0);
      });

      it("should ask, not reload, over a project held only in memory", () => {
        isInMemory = true;
        const page = load();
        const show = vi.fn();
        page.setNotice(show);

        expect(page.recover()).toEqual({
          outcome: "notice",
          reason: "unsaved-project",
          first: true,
        });
        expect(reload).not.toHaveBeenCalled();
        expect(show).toHaveBeenCalledOnce();
        expect(store.size).toBe(0);
      });

      it("should let its reload go on when nothing changed during the wait", () => {
        load().recover();

        expect(lastMayGoOn()()).toBe(true);
      });

      it("should ask instead when a run started during the wait", () => {
        const page = load();
        const show = vi.fn();
        page.setNotice(show);
        page.recover();
        isRunning = true;

        expect(lastMayGoOn()()).toBe(false);
        expect(show).toHaveBeenCalledOnce();
        expect(page.recover()).toEqual({
          outcome: "notice",
          reason: "run-under-way",
          first: false,
        });
      });

      it("should stay put, as offline, when the network went during the wait", () => {
        const page = load();
        const show = vi.fn();
        page.setNotice(show);
        page.recover();
        isPageOnline = false;

        expect(lastMayGoOn()()).toBe(false);
        expect(show).not.toHaveBeenCalled();
        expect(page.recover()).toEqual({ outcome: "offline" });
      });

      it("should ask once the page is still here a while after its reload", () => {
        const page = load();
        const show = vi.fn();
        page.setNotice(show);
        page.recover();
        clock += 10 * 1000;

        expect(page.recover()).toEqual({
          outcome: "notice",
          reason: "reload-cancelled",
          first: true,
        });
        expect(reload).toHaveBeenCalledOnce();
        expect(show).toHaveBeenCalledOnce();
      });

      it("should not ask while its reload may still be on its way", () => {
        const page = load();
        page.recover();
        clock += 9 * 1000;

        expect(page.recover()).toEqual({ outcome: "reload" });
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

    describe("reloadAfterSaves", () => {
      let reload: ReturnType<typeof vi.fn<() => void>>;
      let isPageLeaving: boolean;
      const run = (saves: Array<() => Promise<void> | void>) => {
        let hasSettled = false;
        void reloadAfterSaves(2000, {
          saves,
          isLeaving: () => isPageLeaving,
          reload,
        }).then(() => (hasSettled = true));
        return () => hasSettled;
      };

      /**
       * A save like the editor's: a write it holds open until `finish`, for
       * each edit `edit` makes; nothing once none is waiting or under way
       */
      const slowSave = () => {
        let edits = 1;
        let writing: Promise<void> | undefined;
        let finish = () => {};
        const save = vi.fn(() => {
          if (edits > 0) {
            edits = 0;
            writing = new Promise<void>((resolve) => (finish = resolve)).then(
              () => (writing = undefined)
            );
          }
          return writing;
        });
        return {
          save,
          edit: () => void (edits += 1),
          finish: () => finish(),
        };
      };

      beforeEach(() => {
        vi.useFakeTimers();
        reload = vi.fn();
        isPageLeaving = false;
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it("should start every save at once and reload once they land", async () => {
        const { save, finish } = slowSave();
        run([save]);

        expect(save).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(100);
        expect(reload).not.toHaveBeenCalled();
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(reload).toHaveBeenCalledOnce();
      });

      it("should save typing done during the wait before it reloads", async () => {
        const { save, edit, finish } = slowSave();
        run([save]);
        edit();
        finish();
        await vi.advanceTimersByTimeAsync(0);

        expect(save).toHaveBeenCalledTimes(2);
        expect(reload).not.toHaveBeenCalled();
        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(reload).toHaveBeenCalledOnce();
      });

      it("should reload at the deadline however long the typing goes on", async () => {
        const { save, edit, finish } = slowSave();
        run([save]);
        for (let ms = 0; ms < 2000; ms += 100) {
          edit();
          finish();
          await vi.advanceTimersByTimeAsync(100);
        }

        expect(reload).toHaveBeenCalledOnce();
      });

      it("should stop waiting for a save that hangs", async () => {
        run([() => new Promise<void>(() => {})]);

        await vi.advanceTimersByTimeAsync(1999);
        expect(reload).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(reload).toHaveBeenCalledOnce();
      });

      it("should not let a save that throws keep the others or the reload back", async () => {
        const other = vi.fn();
        run([
          () => {
            throw new Error("disk full");
          },
          other,
        ]);

        await vi.advanceTimersByTimeAsync(0);
        expect(other).toHaveBeenCalledOnce();
        expect(reload).toHaveBeenCalledOnce();
      });

      it("should not reload when told not to go on", async () => {
        const mayGoOn = vi.fn(() => false);
        void reloadAfterSaves(2000, {
          saves: [],
          isLeaving: () => false,
          reload,
          mayGoOn,
        });
        await vi.advanceTimersByTimeAsync(0);

        expect(mayGoOn).toHaveBeenCalledOnce();
        expect(reload).not.toHaveBeenCalled();
      });

      it("should not ask whether to go on over a navigation already under way", async () => {
        const mayGoOn = vi.fn(() => true);
        isPageLeaving = true;
        void reloadAfterSaves(2000, {
          saves: [],
          isLeaving: () => isPageLeaving,
          reload,
          mayGoOn,
        });
        await vi.advanceTimersByTimeAsync(0);

        expect(mayGoOn).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
      });

      it("should not reload over a navigation the user started during the wait", async () => {
        const { save, finish } = slowSave();
        const hasSettled = run([save]);
        isPageLeaving = true;
        finish();
        await vi.advanceTimersByTimeAsync(0);

        expect(hasSettled()).toBe(true);
        expect(reload).not.toHaveBeenCalled();
      });
    });
  });
}
