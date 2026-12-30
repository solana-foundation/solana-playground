import type { Disposable } from "../../../utils/types";
import { report } from "./diagnostics";
import type { SyncMark } from "./sync-mark";
import { PgSyncMark } from "./sync-mark";

/**
 * Sync itself, loaded on first use. The slice's entry exports this module, and
 * `project-sync` subscribes to the explorer as it loads (`tab-reload`): a
 * static import would hand that to everything importing the entry for `report`
 */
const sync = () => import("./project-sync");
const snapshot = () => import("./snapshot");

/**
 * Where a project in the navigation says its work lives (Spec 02, "A row shows
 * a marker only when it is not in the account"). `this-browser`: the account
 * has no record of it from here. `not-synced`: the account holds the project
 * but not this browser's latest work, or a conflict waits on the person. No
 * marker is the account holding what this browser holds. Another account's
 * copy of a tutorial reads `this-browser` too, though the banner is up over it.
 */
export type SyncMarker = "this-browser" | "not-synced";

/** What sync already knows of one project, in the order reconcile asks it */
interface MarkerFacts {
  /** Signed in, not signing out, against a deployment with a database */
  available: boolean;
  /** A conflict waits on the person, over a copy of this account's own */
  conflict: boolean;
  /** This account has a mark for it, readable or not (`PgSyncMark.existsOrThrow`) */
  hasMark: boolean;
  /** The mark, or `undefined` when it cannot be read (`PgSyncMark.read` swallows why) */
  mark: SyncMark | undefined;
}

/**
 * The marker for a project, from what sync knows. `isClean` hashes the local
 * copy and is asked when the mark is dirty or unreadable. A mark that is not
 * dirty skips the hash, as reconcile's cheap path does for a project nothing
 * flagged: every local write flags the mark before its upload is tried
 * (`effects/project-sync`), and a flagged mark is always hashed.
 */
const decideWith =
  (isClean: (mark: SyncMark | undefined) => Promise<boolean>) =>
  async (facts: MarkerFacts): Promise<SyncMarker | undefined> => {
    if (!facts.available) return undefined;
    if (facts.conflict) return "not-synced";
    if (!facts.hasMark) return "this-browser";
    if (facts.mark && !facts.mark.dirty) return undefined;
    // A mark that cannot be read is an agreement nobody can check: the account
    // has the project, and reconcile merges it against an empty base
    return (await isClean(facts.mark)) ? undefined : "not-synced";
  };

/**
 * The marker for one project, read from the sync mark and the open conflicts,
 * never from state of its own. `undefined` while signed out or where sync is off:
 * the account row says that once, so the rows stay clean. A session that ended is
 * not signed out: its projects keep their markers.
 *
 * Rejects when it cannot tell whether a mark exists (`existsOrThrow`): "This
 * browser" or `undefined` would both be guesses, so the caller keeps whatever the
 * row showed before. A mark that exists but cannot be read, for any reason,
 * reads "Not synced": the account holds the project, and the agreement this
 * browser holds with it is unknown.
 *
 * @param localName the workspace's name here, which the mark's name is held to
 */
export const syncMarkerOf = async (
  projectId: string,
  localName: string
): Promise<SyncMarker | undefined> => {
  const { PgProjectSync, isCleanAgainst } = await sync();
  const available =
    (await PgProjectSync.isAvailable()) ||
    (await PgProjectSync.hasExpiredMarks());
  const hasMark = available && (await PgSyncMark.existsOrThrow(projectId));
  const conflict = PgProjectSync.conflictFor(projectId);
  const isClean = async (mark: SyncMark | undefined) => {
    const { snapshotOf } = await snapshot();
    return isCleanAgainst(
      // eslint-disable-next-line unicorn/no-null -- `isCleanAgainst` takes `PgSyncMark.read`'s `null`
      mark ?? null,
      localName,
      (await snapshotOf(localName)).files
    );
  };
  return await decideWith(isClean)({
    available,
    conflict: !!conflict && conflict.kind !== "other-account",
    hasMark,
    mark: hasMark ? (await PgSyncMark.read(projectId)) ?? undefined : undefined,
  });
};

/**
 * How long a mark flagged dirty waits before its row is read again, while the
 * browser is online: past the editor's upload debounce (`DEBOUNCE_MS` in
 * `effects/project-sync`, 3 s) and the upload itself
 */
const PENDING_GRACE_MS = 10_000;

/**
 * Calls `cb` when a marker may have moved: a mark written or removed, a
 * conflict raised or settled, the network lost or back.
 *
 * A mark flagged dirty is read again at once only while offline. Online, the
 * editor uploads within its debounce and the accepted mark fires on its own,
 * so the open project would otherwise read "Not synced" for every pause in
 * typing; it is read again after `PENDING_GRACE_MS` instead, so an upload the
 * server refused, or one that never left, still shows.
 */
export const onDidChangeSyncMarkers = (cb: () => void): Disposable => {
  let disposed = false;
  let conflicts: Disposable | undefined;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = () => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      cb();
    }, PENDING_GRACE_MS);
    timers.add(timer);
  };
  const marks = PgSyncMark.onDidChange((_, change) => {
    if (change === "dirtied" && navigator.onLine) later();
    else cb();
  });
  sync()
    .then(({ PgProjectSync }) => {
      if (!disposed) conflicts = PgProjectSync.onDidChangeConflicts(cb);
    })
    .catch((e) => report("sync markers: listen for conflicts", e));
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return {
    dispose: () => {
      disposed = true;
      timers.forEach(clearTimeout);
      timers.clear();
      marks.dispose();
      conflicts?.dispose();
      window.removeEventListener("online", cb);
      window.removeEventListener("offline", cb);
    },
  };
};

if (import.meta.vitest) {
  const { describe, it, expect, vi, afterEach, beforeAll } = import.meta.vitest;

  describe("features/persistence/model/sync-marker", () => {
    let PgProjectSync: typeof import("./project-sync").PgProjectSync;
    beforeAll(async () => {
      ({ PgProjectSync } = await sync());
    });
    afterEach(() => vi.restoreAllMocks());

    /** Every field named: an explicit copy, not a spread over a base */
    const facts = (fields: Partial<MarkerFacts>): MarkerFacts => ({
      available: fields.available ?? true,
      conflict: fields.conflict ?? false,
      hasMark: fields.hasMark ?? true,
      mark: "mark" in fields ? fields.mark : MARK,
    });
    const MARK: SyncMark = {
      files: { "/src/lib.rs": "h1" },
      name: "counter",
      updatedAt: "2026-10-29T00:00:00.000Z",
      dirty: false,
    };
    const DIRTY: SyncMark = {
      files: MARK.files,
      name: MARK.name,
      updatedAt: MARK.updatedAt,
      dirty: true,
    };
    const clean = (answer: boolean) => vi.fn(async () => answer);

    describe("decideWith", () => {
      it("marks nothing where sync is off or nobody is signed in", async () => {
        const isClean = clean(false);
        expect(
          await decideWith(isClean)(facts({ available: false, conflict: true }))
        ).toBeUndefined();
        expect(isClean).not.toHaveBeenCalled();
      });

      it("says Not synced while a conflict waits, whatever the mark", async () => {
        expect(
          await decideWith(clean(true))(
            facts({ conflict: true, hasMark: false })
          )
        ).toBe("not-synced");
      });

      it("says This browser for a project the account has no mark for", async () => {
        expect(
          await decideWith(clean(true))(
            facts({ hasMark: false, mark: undefined })
          )
        ).toBe("this-browser");
      });

      it("trusts a clean mark without hashing the project", async () => {
        const isClean = clean(false);
        expect(await decideWith(isClean)(facts({}))).toBeUndefined();
        expect(isClean).not.toHaveBeenCalled();
      });

      it("hashes a dirty mark's project and lets the hash decide", async () => {
        expect(
          await decideWith(clean(true))(facts({ mark: DIRTY }))
        ).toBeUndefined();
        expect(await decideWith(clean(false))(facts({ mark: DIRTY }))).toBe(
          "not-synced"
        );
      });

      it("says Not synced for a mark that exists but cannot be read", async () => {
        expect(await decideWith(clean(false))(facts({ mark: undefined }))).toBe(
          "not-synced"
        );
      });
    });

    describe("syncMarkerOf", () => {
      it("rejects rather than claim the account holds a project it cannot read", async () => {
        vi.spyOn(PgProjectSync, "isAvailable").mockRejectedValue(
          new Error("probe failed")
        );
        await expect(syncMarkerOf("p1", "counter")).rejects.toThrow(
          "probe failed"
        );
      });

      it("reads Not synced while a conflict waits on the project", async () => {
        vi.spyOn(PgProjectSync, "isAvailable").mockResolvedValue(true);
        vi.spyOn(PgSyncMark, "existsOrThrow").mockResolvedValue(true);
        vi.spyOn(PgProjectSync, "conflictFor").mockReturnValue({
          projectId: "p1",
          kind: "deleted-elsewhere",
        });
        expect(await syncMarkerOf("p1", "counter")).toBe("not-synced");
      });

      it("reads This browser for another account's copy", async () => {
        vi.spyOn(PgProjectSync, "isAvailable").mockResolvedValue(true);
        vi.spyOn(PgSyncMark, "existsOrThrow").mockResolvedValue(false);
        vi.spyOn(PgProjectSync, "conflictFor").mockReturnValue({
          projectId: "tut:hello",
          kind: "other-account",
        });
        expect(await syncMarkerOf("tut:hello", "Hello")).toBe("this-browser");
      });

      it("reads This browser for a project with no mark", async () => {
        vi.spyOn(PgProjectSync, "isAvailable").mockResolvedValue(true);
        vi.spyOn(PgSyncMark, "existsOrThrow").mockResolvedValue(false);
        expect(await syncMarkerOf("p1", "counter")).toBe("this-browser");
      });

      it("rejects when the store cannot say whether a mark exists, never This browser", async () => {
        vi.spyOn(PgProjectSync, "isAvailable").mockResolvedValue(true);
        vi.spyOn(PgSyncMark, "existsOrThrow").mockRejectedValue(
          new Error("store locked")
        );
        await expect(syncMarkerOf("p1", "counter")).rejects.toThrow(
          "store locked"
        );
      });

      it("keeps a project's marker after a session ended", async () => {
        vi.spyOn(PgProjectSync, "isAvailable").mockResolvedValue(false);
        vi.spyOn(PgProjectSync, "hasExpiredMarks").mockResolvedValue(true);
        vi.spyOn(PgSyncMark, "existsOrThrow").mockResolvedValue(false);
        expect(await syncMarkerOf("p1", "counter")).toBe("this-browser");
      });

      it("reads no marker where sync is unavailable or nobody is signed in", async () => {
        vi.spyOn(PgProjectSync, "isAvailable").mockResolvedValue(false);
        expect(await syncMarkerOf("p1", "counter")).toBeUndefined();
      });

      it("reads a clean mark as no marker", async () => {
        vi.spyOn(PgProjectSync, "isAvailable").mockResolvedValue(true);
        vi.spyOn(PgSyncMark, "existsOrThrow").mockResolvedValue(true);
        vi.spyOn(PgSyncMark, "read").mockResolvedValue(MARK);
        expect(await syncMarkerOf("p1", "counter")).toBeUndefined();
      });
    });

    describe("onDidChangeSyncMarkers", () => {
      const listen = () => {
        let fire: (
          id: string,
          change: "written" | "dirtied" | "removed"
        ) => void = () => {};
        vi.spyOn(PgSyncMark, "onDidChange").mockImplementation((cb) => {
          fire = cb;
          return { dispose: () => {} };
        });
        const cb = vi.fn();
        const sub = onDidChangeSyncMarkers(cb);
        return {
          cb,
          sub,
          fire: (change: "written" | "dirtied" | "removed") =>
            fire("p1", change),
        };
      };

      it("re-reads on an accepted or removed mark, and on the network", () => {
        const { cb, sub, fire } = listen();
        fire("written");
        fire("removed");
        window.dispatchEvent(new Event("offline"));
        window.dispatchEvent(new Event("online"));
        expect(cb).toHaveBeenCalledTimes(4);
        sub.dispose();
        window.dispatchEvent(new Event("online"));
        expect(cb).toHaveBeenCalledTimes(4);
      });

      it("re-reads on a conflict raised or settled, once sync has loaded", async () => {
        const { cb, sub } = listen();
        // The subscription lands a task after the module's import settles
        await new Promise((resolve) => setTimeout(resolve, 0));
        PgProjectSync.raise({ projectId: "p1", kind: "deleted-elsewhere" });
        expect(cb).toHaveBeenCalledOnce();
        sub.dispose();
        PgProjectSync.reset();
      });

      it("listens to no conflict once disposed before sync loaded", async () => {
        const { cb, sub } = listen();
        sub.dispose();
        await new Promise((resolve) => setTimeout(resolve, 0));
        PgProjectSync.raise({ projectId: "p1", kind: "deleted-elsewhere" });
        expect(cb).not.toHaveBeenCalled();
        PgProjectSync.reset();
      });

      it("reads a dirty flag at once offline, and after the grace online", () => {
        vi.useFakeTimers();
        try {
          const { cb, sub, fire } = listen();
          vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
          fire("dirtied");
          vi.advanceTimersByTime(PENDING_GRACE_MS - 1);
          expect(cb).not.toHaveBeenCalled();
          // An upload that never landed still shows
          vi.advanceTimersByTime(1);
          expect(cb).toHaveBeenCalledOnce();

          vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
          fire("dirtied");
          expect(cb).toHaveBeenCalledTimes(2);
          sub.dispose();
        } finally {
          vi.useRealTimers();
        }
      });

      it("drops a pending re-read once disposed", () => {
        vi.useFakeTimers();
        try {
          const { cb, sub, fire } = listen();
          vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
          fire("dirtied");
          sub.dispose();
          vi.advanceTimersByTime(PENDING_GRACE_MS);
          expect(cb).not.toHaveBeenCalled();
        } finally {
          vi.useRealTimers();
        }
      });
    });
  });
}
