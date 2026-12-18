import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { storageFallback } from "@/shared/lib/blocked-storage";
import {
  resetStorageLost,
  RESHOW_AFTER_MS,
  setStorageLostNotice,
} from "@/shared/lib/storage-lost";

import {
  FILES_DB_NAME,
  filesBackend,
  isFilesLockHeldElsewhere,
  LOCK_QUERY_TIMEOUT_MS,
} from "./files-lock";

/**
 * The part of the Web Locks API lightning-fs and `isFilesLockHeldElsewhere`
 * use: exclusive locks granted in request order, `ifAvailable`, and `query`.
 * jsdom has none, and without it lightning-fs falls back to a lock it keeps
 * in IndexedDB, which is not what Chrome runs.
 */
class FakeLockManager {
  private _held = new Map<string, number>();
  private _queues = new Map<string, Array<() => void>>();
  private _nextClient = 1;

  // The shape of `LockManager.request`, which lightning-fs calls
  // eslint-disable-next-line max-params -- the browser API's own signature
  request(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    // eslint-disable-next-line layers/curry-order -- the browser API's own order
    callback: (lock: { name: string } | undefined) => Promise<unknown>
  ): Promise<unknown> {
    const client = this._nextClient++;
    const run = () => {
      this._held.set(name, client);
      return callback({ name }).finally(() => {
        this._held.delete(name);
        this._queues.get(name)?.shift()?.();
      });
    };
    if (!this._held.has(name)) return run();
    if (options.ifAvailable) return callback(undefined);
    return new Promise((resolve, reject) => {
      const queue = this._queues.get(name) ?? [];
      this._queues.set(name, queue);
      const grant = () => run().then(resolve, reject);
      queue.push(grant);
      // As the browser does, an abort counts only while still waiting
      options.signal?.addEventListener("abort", () => {
        const at = queue.indexOf(grant);
        if (at < 0) return;
        queue.splice(at, 1);
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  }

  /** Replaceable, so a test can make the browser never answer */
  query = async () => ({
    held: Array.from(this._held, ([name, client]) => ({
      name,
      clientId: String(client),
    })),
    pending: Array.from(this._queues).flatMap(([name, queue]) =>
      queue.map(() => ({ name, clientId: "waiting" }))
    ),
  });
}

/** The IndexedDB backend lightning-fs is given, with a save that can fail */
const fakeDb = () => {
  const db = {
    shouldFailSave: false,
    shouldFailLoad: false,
    saves: 0,
    loadSuperblock: async () => {
      if (db.shouldFailLoad) throw new Error("load failed");
      return undefined;
    },
    /** What a failing save rejects with */
    saveFailure: new Error("save failed") as Error,
    saveSuperblock: async () => {
      if (db.shouldFailSave) throw db.saveFailure;
      db.saves++;
    },
    readFile: async () => undefined,
    writeFile: async () => undefined,
    unlink: async () => undefined,
    wipe: async () => undefined,
    close: async () => undefined,
  };
  return db;
};

/** Let every pending promise chain run */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** How `promise` stands once nothing else is left to run */
const stateOf = async (promise: Promise<unknown>) => {
  let state: "pending" | "resolved" | "rejected" = "pending";
  promise.then(
    () => (state = "resolved"),
    () => (state = "rejected")
  );
  await settle();
  return state;
};

describe("utils/explorer/files-lock", () => {
  let locks: FakeLockManager;

  beforeEach(() => {
    locks = new FakeLockManager();
    Object.defineProperty(navigator, "locks", {
      value: locks,
      configurable: true,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "locks");
    resetStorageLost();
    vi.useRealTimers();
  });

  const activeBackend = async (db: ReturnType<typeof fakeDb>) => {
    const backend = filesBackend();
    await backend.init(FILES_DB_NAME, { db });
    await backend.activate();
    return backend;
  };

  it("frees the lock when the tree save on deactivation fails", async () => {
    const db = fakeDb();
    const failing = await activeBackend(db);
    db.shouldFailSave = true;
    await failing.deactivate().catch(() => undefined);

    const other = filesBackend();
    await other.init(FILES_DB_NAME, { db: fakeDb() });

    expect(await stateOf(other.activate())).toBe("resolved");
    expect(await other._mutex?.has()).toBe(true);
  });

  it("still fails the deactivation, so lightning-fs keeps that tab's stale tree out", async () => {
    const db = fakeDb();
    const failing = await activeBackend(db);
    db.shouldFailSave = true;

    await expect(failing.deactivate()).rejects.toThrow("save failed");
  });

  it("never saves that tab's tree again once it gave the lock up", async () => {
    const db = fakeDb();
    const failing = await activeBackend(db);
    db.shouldFailSave = true;
    await failing.deactivate().catch(() => undefined);
    db.shouldFailSave = false;

    // lightning-fs's debounced save and `PgFs.flush` reach the backend
    // without activating it first
    await expect(failing.flush()).rejects.toThrow("files lock");
    expect(db.saves).toBe(0);
  });

  it("refuses a later save with the database's own error once it was gone under the page", async () => {
    const db = fakeDb();
    const failing = await activeBackend(db);
    db.shouldFailSave = true;
    db.saveFailure = Object.assign(new Error("solana-playground is gone"), {
      name: "DatabaseDeletedError",
    });
    await failing.deactivate().catch(() => undefined);

    // The user was told once; a refusal of its own would reach the global
    // handler on every debounced save
    await expect(failing.flush()).rejects.toBe(db.saveFailure);
  });

  it("tells the page again on a later save, which reaches no other request", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const db = fakeDb();
    const failing = await activeBackend(db);
    db.shouldFailSave = true;
    db.saveFailure = Object.assign(new Error("solana-playground is gone"), {
      name: "DatabaseDeletedError",
    });
    await failing.deactivate().catch(() => undefined);
    const show = vi.fn();
    setStorageLostNotice(show);

    // lightning-fs fails every other call with the kept deactivation and
    // never reaches the backend: this save is what brings a closed notice back
    await failing.flush().catch(() => undefined);
    expect(show).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledWith("deleted", expect.any(Function));

    vi.setSystemTime(Date.now() + RESHOW_AFTER_MS);
    await failing.flush().catch(() => undefined);
    expect(show).toHaveBeenCalledTimes(2);
  });

  it("tells the page nothing when the lock was given up for another failure", async () => {
    const db = fakeDb();
    const failing = await activeBackend(db);
    db.shouldFailSave = true;
    await failing.deactivate().catch(() => undefined);
    const show = vi.fn();
    setStorageLostNotice(show);

    await failing.flush().catch(() => undefined);

    expect(show).not.toHaveBeenCalled();
  });

  it("names the reason a later save is refused", async () => {
    const db = fakeDb();
    const failing = await activeBackend(db);
    db.shouldFailSave = true;
    await failing.deactivate().catch(() => undefined);

    await expect(failing.flush()).rejects.toHaveProperty(
      "cause",
      db.saveFailure
    );
  });

  it("frees the lock when loading the tree on activation fails", async () => {
    const db = fakeDb();
    db.shouldFailLoad = true;
    const failing = filesBackend();
    await failing.init(FILES_DB_NAME, { db });
    await expect(failing.activate()).rejects.toThrow("load failed");

    const other = filesBackend();
    await other.init(FILES_DB_NAME, { db: fakeDb() });

    expect(await stateOf(other.activate())).toBe("resolved");
  });

  it("keeps the lock while another tab is active", async () => {
    await activeBackend(fakeDb());

    const other = filesBackend();
    await other.init(FILES_DB_NAME, { db: fakeDb() });

    expect(await stateOf(other.activate())).toBe("pending");
  });

  it("frees the lock on a deactivation that saves", async () => {
    const backend = await activeBackend(fakeDb());
    await backend.deactivate();

    const other = filesBackend();
    await other.init(FILES_DB_NAME, { db: fakeDb() });

    expect(await stateOf(other.activate())).toBe("resolved");
  });

  describe("where the browser blocks site data (HOO-3243)", () => {
    afterEach(() => {
      storageFallback.replaced.length = 0;
    });

    it("activates without Web Locks, which the browser refuses", async () => {
      storageFallback.replaced.push("localStorage");
      const request = vi.fn(() =>
        Promise.reject(
          new DOMException("The request was denied.", "SecurityError")
        )
      );
      Object.defineProperty(navigator, "locks", {
        value: { request, query: locks.query },
        configurable: true,
      });

      const backend = await activeBackend(fakeDb());

      expect(await backend._mutex?.has()).toBe(true);
      expect(request).not.toHaveBeenCalled();
      await backend.deactivate();
      expect(await backend._mutex?.has()).toBe(false);
    });

    it("keeps the browser's lock where site data is not blocked", async () => {
      const backend = await activeBackend(fakeDb());

      expect((await locks.query()).held).toEqual([
        expect.objectContaining({ name: `${FILES_DB_NAME}_lock` }),
      ]);
      await backend.deactivate();
    });
  });

  describe("isFilesLockHeldElsewhere", () => {
    it("is true while another tab holds the lock this one waits for", async () => {
      await activeBackend(fakeDb());
      const waiting = filesBackend();
      await waiting.init(FILES_DB_NAME, { db: fakeDb() });
      void waiting.activate();
      await settle();

      expect(await isFilesLockHeldElsewhere()).toBe(true);
    });

    it("is false when this tab holds the lock another one waits for", async () => {
      const otherTab = filesBackend();
      await otherTab.init(FILES_DB_NAME, { db: fakeDb() });
      // The page's own backend is the last one made
      await activeBackend(fakeDb());
      void otherTab.activate();
      await settle();

      expect(await isFilesLockHeldElsewhere()).toBe(false);
    });

    it("is unknown when the browser does not answer the query", async () => {
      vi.useFakeTimers();
      try {
        const page = filesBackend();
        await page.init(FILES_DB_NAME, { db: fakeDb() });
        locks.query = () => new Promise(() => {});
        const answer = isFilesLockHeldElsewhere();
        await vi.advanceTimersByTimeAsync(LOCK_QUERY_TIMEOUT_MS);

        expect(await answer).toBe("unknown");
      } finally {
        vi.useRealTimers();
      }
    });

    it("is false when nothing waits for the lock", async () => {
      await activeBackend(fakeDb());

      expect(await isFilesLockHeldElsewhere()).toBe(false);
    });

    it.each([
      {
        case: "another lock is held and waited for",
        held: "other_lock",
        pending: "other_lock",
      },
      {
        case: "the files lock is only waited for",
        held: "other_lock",
        pending: "files",
      },
      {
        case: "the files lock is only held",
        held: "files",
        pending: "other_lock",
      },
    ] as const)("is false when $case", async ({ held, pending }) => {
      const page = filesBackend();
      await page.init(FILES_DB_NAME, { db: fakeDb() });
      const name = (which: string) =>
        which === "files" ? `${FILES_DB_NAME}_lock` : which;
      locks.query = async () => ({
        held: [{ name: name(held), clientId: "a" }],
        pending: [{ name: name(pending), clientId: "b" }],
      });

      expect(await isFilesLockHeldElsewhere()).toBe(false);
    });

    it("is unknown when the query fails", async () => {
      const page = filesBackend();
      await page.init(FILES_DB_NAME, { db: fakeDb() });
      locks.query = () => Promise.reject(new Error("detached"));

      expect(await isFilesLockHeldElsewhere()).toBe("unknown");
    });

    it("is unknown without the Web Locks API", async () => {
      Reflect.deleteProperty(navigator, "locks");

      expect(await isFilesLockHeldElsewhere()).toBe("unknown");
    });
  });
});
