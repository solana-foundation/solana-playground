import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  FILES_DB_NAME,
  filesBackend,
  filesLockHeldElsewhere,
} from "./files-lock";

/**
 * The part of the Web Locks API lightning-fs and `filesLockHeldElsewhere`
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
      options.signal?.addEventListener("abort", () => {
        queue.splice(queue.indexOf(grant), 1);
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  }

  async query() {
    return {
      held: Array.from(this._held, ([name, client]) => ({
        name,
        clientId: String(client),
      })),
      pending: Array.from(this._queues).flatMap(([name, queue]) =>
        queue.map(() => ({ name, clientId: "waiting" }))
      ),
    };
  }
}

/** The IndexedDB backend lightning-fs is given, with a save that can fail */
const fakeDb = () => {
  const db = {
    failSave: false,
    loadSuperblock: async () => undefined,
    saveSuperblock: async () => {
      if (db.failSave) throw new Error("save failed");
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

/** Whether `promise` has settled once nothing else is left to run */
const hasSettled = async (promise: Promise<unknown>) => {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true)
  );
  await settle();
  return settled;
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
    db.failSave = true;
    await failing.deactivate().catch(() => undefined);

    const other = filesBackend();
    await other.init(FILES_DB_NAME, { db: fakeDb() });

    expect(await hasSettled(other.activate())).toBe(true);
  });

  it("still fails the deactivation, so lightning-fs keeps that tab's stale tree out", async () => {
    const db = fakeDb();
    const failing = await activeBackend(db);
    db.failSave = true;

    await expect(failing.deactivate()).rejects.toThrow("save failed");
  });

  it("keeps the lock while another tab is active", async () => {
    await activeBackend(fakeDb());

    const other = filesBackend();
    await other.init(FILES_DB_NAME, { db: fakeDb() });

    expect(await hasSettled(other.activate())).toBe(false);
  });

  it("frees the lock on a deactivation that saves", async () => {
    const backend = await activeBackend(fakeDb());
    await backend.deactivate();

    const other = filesBackend();
    await other.init(FILES_DB_NAME, { db: fakeDb() });

    expect(await hasSettled(other.activate())).toBe(true);
  });

  describe("filesLockHeldElsewhere", () => {
    it("is true while another tab holds the lock this one waits for", async () => {
      await activeBackend(fakeDb());
      const waiting = filesBackend();
      await waiting.init(FILES_DB_NAME, { db: fakeDb() });
      void waiting.activate();
      await settle();

      expect(await filesLockHeldElsewhere()).toBe(true);
    });

    it("is false when nothing waits for the lock", async () => {
      await activeBackend(fakeDb());

      expect(await filesLockHeldElsewhere()).toBe(false);
    });

    it("is unknown without the Web Locks API", async () => {
      Reflect.deleteProperty(navigator, "locks");

      expect(await filesLockHeldElsewhere()).toBe("unknown");
    });
  });
});
