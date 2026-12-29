import { set, Store } from "@isomorphic-git/idb-keyval";
import FS from "@isomorphic-git/lightning-fs";
import {
  forceCloseDatabase,
  IDBDatabase,
  IDBFactory,
  IDBObjectStore,
} from "fake-indexeddb";

import {
  initLogger,
  memoryProvider,
  resetLogger,
} from "../../shared/lib/logger";
import {
  resetStorageLost,
  setStorageLostNotice,
} from "../../shared/lib/storage-lost";
import { idbBackend } from "./idb-backend";

// lightning-fs's defaults for `new FS("solana-playground")`
const DB_NAME = "solana-playground";
const STORE_NAME = "solana-playground_files";

/** Every connection the code under test opened, oldest first */
const connections: globalThis.IDBDatabase[] = [];

/** Close the newest connection as the browser does, firing its `close` */
const closeLastConnection = () => {
  const connection = connections.at(-1);
  if (!connection) throw new Error("No connection was opened");
  // fake-indexeddb types the argument as its class, not an instance of it
  forceCloseDatabase(connection as unknown as typeof IDBDatabase);
};

const deleteDatabase = (name: string) =>
  new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error(`Deleting ${name} is blocked`));
  });

/** What a promise rejected with, or `"resolved"` */
const settled = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved" as const,
    (e: unknown) => e
  );

/** The bytes `readFile` resolved with, as a plain array */
const bytesOf = async (read: Promise<Uint8Array | undefined>) =>
  Array.from((await read) ?? []);

/**
 * An `indexedDB` whose opens of the files database answer only once `release`
 * is called, as a busy disk or a stalled WebKit does, over the factory
 * installed when it is made. Other databases (lightning-fs's lock, where the
 * browser has no Web Locks) open at once. `opens` counts the held opens.
 */
const holdingOpens = () => {
  const factory = indexedDB;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let opens = 0;
  const open = (name: string) => {
    if (name !== DB_NAME) return factory.open(name);
    opens += 1;
    const request = {} as IDBOpenDBRequest;
    void held.then(() => {
      const real = factory.open(name);
      real.onupgradeneeded = (event) => {
        Object.assign(request, {
          result: real.result,
          transaction: real.transaction,
        });
        request.onupgradeneeded?.(event as IDBVersionChangeEvent);
      };
      real.onsuccess = (event) => {
        Object.assign(request, { result: real.result });
        request.onsuccess?.(event);
      };
      real.onerror = (event) => {
        Object.assign(request, { error: real.error });
        request.onerror?.(event);
      };
    });
    return request;
  };
  return { factory: { open }, release: () => release(), opens: () => opens };
};

/**
 * A `navigator.locks` that grants every request at once, held until its
 * callback settles: lightning-fs takes it over its own lock in IndexedDB,
 * as every browser it runs in here offers it
 */
const grantingLocks = {
  request: (name: string, ...rest: unknown[]) => {
    const callback = rest.at(-1) as (lock: { name: string }) => unknown;
    return Promise.resolve(callback({ name }));
  },
};

/** Let lightning-fs go idle, which closes its database half a second after the last call */
const idle = () => new Promise((resolve) => setTimeout(resolve, 600));

/** Abort every transaction `transaction()` starts from now on, before its request runs */
const abortEveryTransaction = () => {
  const transaction = IDBDatabase.prototype.transaction;
  return vi
    .spyOn(IDBDatabase.prototype, "transaction")
    .mockImplementation(function (this: IDBDatabase, ...args) {
      const started = transaction.apply(this, args);
      queueMicrotask(() => started.abort());
      return started;
    });
};

describe("utils/explorer/idb-backend", () => {
  let logged: ReturnType<typeof memoryProvider>;

  beforeEach(() => {
    logged = memoryProvider();
    initLogger({ providers: [logged] });
    connections.length = 0;
    const factory = new IDBFactory();
    const open = factory.open.bind(factory);
    vi.spyOn(factory, "open").mockImplementation((name, version) => {
      const request = open(name, version);
      request.addEventListener("success", () =>
        connections.push(request.result)
      );
      return request;
    });
    vi.stubGlobal("indexedDB", factory);
  });

  afterEach(() => {
    resetStorageLost();
    resetLogger();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reads the tree and the files lightning-fs's own backend wrote", async () => {
    const old = new Store(DB_NAME, STORE_NAME);
    const root = new Map([["/", new Map()]]);
    await set("!root", root, old);
    await set(1, Uint8Array.of(7), old);

    const backend = idbBackend(DB_NAME, STORE_NAME);

    expect(await backend.loadSuperblock()).toEqual(root);
    expect(await bytesOf(backend.readFile(1))).toEqual([7]);
  });

  it("saves the tree, and unlinks and wipes files", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    const root = new Map([["/", new Map([["a", 1]])]]);
    await backend.saveSuperblock(root);
    await backend.writeFile(1, Uint8Array.of(1));
    await backend.writeFile(2, Uint8Array.of(2));

    await backend.unlink(1);

    expect(await backend.loadSuperblock()).toEqual(root);
    expect(await backend.readFile(1)).toBeUndefined();
    expect(await bytesOf(backend.readFile(2))).toEqual([2]);

    await backend.wipe();

    expect(await backend.loadSuperblock()).toBeUndefined();
    expect(await backend.readFile(2)).toBeUndefined();
  });

  it("reopens cleanly after lightning-fs closes it when idle", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));

    await backend.close();
    await backend.writeFile(2, Uint8Array.of(2));

    expect(await bytesOf(backend.readFile(2))).toEqual([2]);
    expect(connections).toHaveLength(2);
    expect(logged.entries).toHaveLength(0);
  });

  it("closes a backend that never opened", async () => {
    expect(await settled(idbBackend(DB_NAME, STORE_NAME).close())).toBe(
      "resolved"
    );
  });

  it("waits for a slow first open however long it takes", async () => {
    vi.useFakeTimers();
    const opens = holdingOpens();
    vi.stubGlobal("indexedDB", opens.factory);
    const backend = idbBackend(DB_NAME, STORE_NAME);
    const read = settled(backend.readFile(1));

    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    opens.release();

    expect(await read).toBe("resolved");
  });

  it("says it is opening only while the browser has not answered the open", async () => {
    const opens = holdingOpens();
    vi.stubGlobal("indexedDB", opens.factory);
    const backend = idbBackend(DB_NAME, STORE_NAME);
    expect(backend.isOpenPending()).toBe(false);

    const read = backend.readFile(1);
    await vi.waitFor(() => expect(opens.opens()).toBe(1));
    expect(backend.isOpenPending()).toBe(true);
    opens.release();
    await read;

    expect(backend.isOpenPending()).toBe(false);
  });

  it("stops saying it is opening once the browser refuses the open", async () => {
    vi.stubGlobal("indexedDB", {
      open: () => {
        const request = {} as IDBOpenDBRequest;
        queueMicrotask(() => {
          Object.assign(request, {
            error: new DOMException("no", "UnknownError"),
          });
          request.onerror?.(new Event("error"));
        });
        return request;
      },
    });
    const backend = idbBackend(DB_NAME, STORE_NAME);

    expect(await settled(backend.readFile(1))).toMatchObject({
      name: "UnknownError",
    });
    expect(backend.isOpenPending()).toBe(false);
  });

  it("still says it is opening after giving up on an open the browser never answers", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await backend.close();
    vi.useFakeTimers();
    vi.stubGlobal("indexedDB", { open: () => ({} as IDBOpenDBRequest) });

    void settled(backend.loadSuperblock());
    await vi.advanceTimersByTimeAsync(31_000);
    vi.useRealTimers();

    expect(backend.isOpenPending()).toBe(true);
  });

  it("fails a file request whose reopen does not answer within 5 seconds", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await backend.close();
    vi.useFakeTimers();
    vi.stubGlobal("indexedDB", { open: () => ({} as IDBOpenDBRequest) });

    const read = settled(backend.readFile(1));
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();

    expect(await read).toMatchObject({
      name: "DatabaseOpenTimeoutError",
      message: "Opening solana-playground timed out",
    });
  });

  it("keeps a reopen that answers late for the next request, opening once", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await backend.close();
    const opens = holdingOpens();
    vi.stubGlobal("indexedDB", opens.factory);
    vi.useFakeTimers();

    const late = settled(backend.readFile(1));
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    opens.release();

    expect(await late).toHaveProperty("name", "DatabaseOpenTimeoutError");
    expect(await bytesOf(backend.readFile(1))).toEqual([1]);
    expect(opens.opens()).toBe(1);
  });

  it("closes at once while a reopen is pending, closing the connection once it opens", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await backend.close();
    const opens = holdingOpens();
    vi.stubGlobal("indexedDB", opens.factory);
    const pending = backend.loadSuperblock();
    // The load starts its open in a later task
    await new Promise((resolve) => setTimeout(resolve));
    expect(opens.opens()).toBe(1);

    expect(await settled(backend.close())).toBe("resolved");
    const before = connections.length;
    opens.release();
    await pending;
    await new Promise((resolve) => setTimeout(resolve));

    // The held open; the load itself may have gone on over a fresh one
    const reopened = connections[before];
    expect(() => reopened?.transaction(STORE_NAME)).toThrow(
      expect.objectContaining({ name: "InvalidStateError" })
    );
  });

  it("opens afresh once a reopen has gone unanswered for 30 seconds", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await backend.close();
    const factory = indexedDB;
    vi.stubGlobal("indexedDB", { open: () => ({} as IDBOpenDBRequest) });
    // fake-indexeddb answers on `setImmediate`, which stays real
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    const dropped = settled(backend.readFile(1));
    await vi.advanceTimersByTimeAsync(30_000);
    vi.stubGlobal("indexedDB", factory);
    const read = bytesOf(backend.readFile(1));
    await vi.advanceTimersByTimeAsync(0);

    expect(await dropped).toHaveProperty("name", "DatabaseOpenTimeoutError");
    expect(await read).toEqual([1]);
    vi.useRealTimers();
    expect(logged.entries.map((entry) => entry.message)).toContain(
      "opening solana-playground did not answer in 30000 ms; opening again"
    );
  });

  it("loads the tree over a fresh open when its reopen goes unanswered for 30 seconds", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.saveSuperblock(new Map([["/", 1]]));
    await backend.close();
    const factory = indexedDB;
    vi.stubGlobal("indexedDB", { open: () => ({} as IDBOpenDBRequest) });
    // fake-indexeddb answers on `setImmediate`, which stays real
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    const load = backend.loadSuperblock();
    await vi.advanceTimersByTimeAsync(29_000);
    vi.stubGlobal("indexedDB", factory);
    await vi.advanceTimersByTimeAsync(1000);

    expect(await load).toEqual(new Map([["/", 1]]));
    vi.useRealTimers();
  });

  it("loads the tree over the fresh open when the abandoned one answers first", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.saveSuperblock(new Map([["/", 1]]));
    await backend.close();
    const held = holdingOpens();
    vi.stubGlobal("indexedDB", held.factory);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    const load = backend.loadSuperblock().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(held.opens()).toBe(2);
    held.release();

    expect(await load).toEqual(new Map([["/", 1]]));
    vi.useRealTimers();
  });

  it("logs a reopen that fails after its request stopped waiting", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await backend.close();
    vi.useFakeTimers();
    vi.stubGlobal("indexedDB", {
      open: () => {
        const request = {} as IDBOpenDBRequest;
        setTimeout(() => {
          Object.assign(request, {
            error: new DOMException("broken", "UnknownError"),
          });
          request.onerror?.({} as Event);
        }, 6000);
        return request;
      },
    });

    const read = settled(backend.readFile(1));
    await vi.advanceTimersByTimeAsync(6000);
    vi.useRealTimers();

    expect(await read).toHaveProperty("name", "DatabaseOpenTimeoutError");
    expect(logged.entries).toContainEqual(
      expect.objectContaining({
        level: "warn",
        message: "opening solana-playground failed",
        context: { name: "UnknownError", message: "broken" },
      })
    );
  });

  it("logs a request on the tree still waiting for a reopen", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.saveSuperblock(new Map([["/", 1]]));
    await backend.close();
    const opens = holdingOpens();
    vi.stubGlobal("indexedDB", opens.factory);
    vi.useFakeTimers();

    const load = backend.loadSuperblock();
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    opens.release();

    expect(await load).toEqual(new Map([["/", 1]]));
    expect(logged.entries).toContainEqual(
      expect.objectContaining({
        level: "warn",
        message: "still waiting for solana-playground to open after 5000 ms",
      })
    );
  });

  it("loads the tree however long a reopen takes", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.saveSuperblock(new Map([["/", 1]]));
    await backend.close();
    const opens = holdingOpens();
    vi.stubGlobal("indexedDB", opens.factory);
    vi.useFakeTimers();

    const load = backend.loadSuperblock();
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    opens.release();

    expect(await load).toEqual(new Map([["/", 1]]));
  });

  it("saves the tree however long a reopen takes", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await backend.close();
    const opens = holdingOpens();
    vi.stubGlobal("indexedDB", opens.factory);
    vi.useFakeTimers();

    const save = settled(backend.saveSuperblock(new Map([["/", 2]])));
    await vi.advanceTimersByTimeAsync(60_000);
    vi.useRealTimers();
    opens.release();

    expect(await save).toBe("resolved");
    expect(await backend.loadSuperblock()).toEqual(new Map([["/", 2]]));
  });

  // Sentry SOLANA-PLAYGROUND-2T: lightning-fs closes its database when idle
  // and keeps a failed reactivation, rethrowing it until a reload
  it("keeps lightning-fs working when its reopen after going idle answers late", async () => {
    vi.stubGlobal("navigator", { locks: grantingLocks });
    const fs = new FS(DB_NAME, {
      db: idbBackend(DB_NAME, STORE_NAME) as unknown as FS.IDB,
    }).promises;
    await fs.mkdir("/w");
    await fs.writeFile("/w/a.rs", "one");
    await idle();
    const opens = holdingOpens();
    vi.stubGlobal("indexedDB", opens.factory);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const read = fs.readFile("/w/a.rs", "utf8");
    const outcome = settled(read);
    await vi.advanceTimersByTimeAsync(6000);
    vi.useRealTimers();
    opens.release();

    expect(await outcome).toBe("resolved");
    expect(await read).toBe("one");
    expect(await fs.readdir("/w")).toEqual(["a.rs"]);
  });

  it("closes while its open is still pending and then fails", async () => {
    vi.stubGlobal("indexedDB", {
      open: () => {
        const request = {} as IDBOpenDBRequest;
        setTimeout(() => request.onerror?.({} as Event));
        return request;
      },
    });
    const backend = idbBackend(DB_NAME, STORE_NAME);
    const write = settled(backend.writeFile(1, Uint8Array.of(1)));

    expect(await settled(backend.close())).toBe("resolved");
    expect(await write).toBeInstanceOf(Object);
  });

  it("writes a file after the browser closes the connection under it", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    closeLastConnection();

    await backend.writeFile(2, Uint8Array.of(2));

    expect(await bytesOf(backend.readFile(2))).toEqual([2]);
  });

  it("reads a file after the browser closes the connection under it", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    closeLastConnection();

    expect(await bytesOf(backend.readFile(1))).toEqual([1]);
  });

  it("writes a file after the connection closes without a `close` event, and logs the lost attempt", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    // `close()` fires no `close` event, so only the failed write tells
    connections.at(-1)?.close();

    await backend.writeFile(2, Uint8Array.of(2));

    expect(await bytesOf(backend.readFile(2))).toEqual([2]);
    expect(logged.entries).toMatchObject([
      {
        level: "warn",
        ns: "explorer:idb-backend",
        context: { name: "InvalidStateError" },
      },
    ]);
    expect(logged.entries[0].report).toBeFalsy();
  });

  it("lets a deletion through, then refuses to recreate the deleted database", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));

    // Blocked, the helper would reject: the open connection must give way
    await deleteDatabase(DB_NAME);

    expect(
      await settled(backend.writeFile(2, Uint8Array.of(2)))
    ).toHaveProperty("name", "DatabaseDeletedError");
    const names = await new Promise<string[]>((resolve) => {
      const request = indexedDB.open(DB_NAME);
      request.onsuccess = () => {
        resolve(Array.from(request.result.objectStoreNames));
        request.result.close();
      };
    });
    expect(names).toEqual([]);
  });

  it("refuses a database another tab recreated after the deletion, leaving that tab's files", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await deleteDatabase(DB_NAME);
    // A tab loaded after the deletion creates the database afresh
    const other = idbBackend(DB_NAME, STORE_NAME);
    await other.writeFile(1, Uint8Array.of(9));

    expect(
      await settled(backend.writeFile(1, Uint8Array.of(1)))
    ).toHaveProperty("name", "DatabaseReplacedError");
    expect(await bytesOf(other.readFile(1))).toEqual([9]);
  });

  it("refuses a database recreated after the browser closed the connection", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    closeLastConnection();
    await deleteDatabase(DB_NAME);
    await idbBackend(DB_NAME, STORE_NAME).writeFile(1, Uint8Array.of(9));

    expect(await settled(backend.readFile(1))).toHaveProperty(
      "name",
      "DatabaseReplacedError"
    );
  });

  it("refuses a database a tab on lightning-fs's own backend recreated", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await deleteDatabase(DB_NAME);
    // An open tab still on the previous client writes no marker
    await set(1, Uint8Array.of(9), new Store(DB_NAME, STORE_NAME));

    expect(
      await settled(backend.writeFile(1, Uint8Array.of(1)))
    ).toHaveProperty("name", "DatabaseReplacedError");
  });

  it("reads existing files when full storage leaves no room for the marker, and refuses writes after a reopen", async () => {
    const old = new Store(DB_NAME, STORE_NAME);
    await set(1, Uint8Array.of(7), old);
    // Storage is full: every put fails, the marker's included
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const backend = idbBackend(DB_NAME, STORE_NAME);

    expect(await bytesOf(backend.readFile(1))).toEqual([7]);

    // A reopen cannot tell this database from one another tab recreated
    closeLastConnection();
    expect(await bytesOf(backend.readFile(1))).toEqual([7]);
    vi.restoreAllMocks();
    expect(
      await settled(backend.writeFile(2, Uint8Array.of(2)))
    ).toHaveProperty("name", "DatabaseUnverifiedError");
  });

  it("tells the page once, and reports once, however many requests fail for a deleted database", async () => {
    const show = vi.fn();
    setStorageLostNotice(show);
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await deleteDatabase(DB_NAME);

    await settled(backend.writeFile(2, Uint8Array.of(2)));
    await settled(backend.readFile(1));
    await settled(backend.saveSuperblock(new Map()));

    expect(show).toHaveBeenCalledTimes(1);
    expect(logged.entries.filter((entry) => entry.report)).toEqual([
      expect.objectContaining({
        ns: "persistence:storage-lost",
        context: expect.objectContaining({ name: "DatabaseDeletedError" }),
      }),
    ]);
  });

  it("tells the page when a reopen finds a database another tab recreated", async () => {
    const show = vi.fn();
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    await deleteDatabase(DB_NAME);
    await idbBackend(DB_NAME, STORE_NAME).writeFile(1, Uint8Array.of(9));

    await settled(backend.writeFile(1, Uint8Array.of(1)));
    // Registered late, as the toaster mounts after the first load
    setStorageLostNotice(show);

    expect(show).toHaveBeenCalledTimes(1);
  });

  it("tells the page nothing for a request's own failure", async () => {
    const show = vi.fn();
    setStorageLostNotice(show);
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("not cloneable", "DataCloneError");
    });

    await settled(backend.writeFile(2, Uint8Array.of(2)));

    expect(show).not.toHaveBeenCalled();
  });

  it("keeps a newer write when an older one to the same file is retried", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(0));
    // The older write's first transaction aborts, and its abort arrives after
    // the newer write was made, as when the connection dies under both
    const transaction = IDBDatabase.prototype.transaction;
    vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementationOnce(
      function (this: IDBDatabase, ...args) {
        const started = transaction.apply(this, args);
        queueMicrotask(() => started.abort());
        return started;
      }
    );

    const older = backend.writeFile(1, Uint8Array.of(1));
    const newer = backend.writeFile(1, Uint8Array.of(2));
    await Promise.all([older, newer]);

    expect(await bytesOf(backend.readFile(1))).toEqual([2]);
  });

  it("rejects a request's own failure at once, keeping the connection", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new DOMException("not cloneable", "DataCloneError");
      });

    expect(
      await settled(backend.writeFile(2, Uint8Array.of(2)))
    ).toHaveProperty("name", "DataCloneError");
    expect(put).toHaveBeenCalledTimes(1);
    expect(await bytesOf(backend.readFile(1))).toEqual([1]);
    expect(connections).toHaveLength(1);
  });

  it("rejects an aborted write with the reason, never null, after one retry", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    // WebKit aborts a transaction on a lost connection with no `error`; an
    // explicit `abort()` leaves `transaction.error` null the same way, and
    // gives the pending request an `AbortError`
    const aborts = abortEveryTransaction();

    const rejection = await settled(backend.writeFile(2, Uint8Array.of(2)));

    // A `DOMException` of fake-indexeddb's realm, not jsdom's `Error`
    expect(rejection).toHaveProperty("name", "AbortError");
    expect(rejection).toHaveProperty("cause.name", "AbortError");
    expect(aborts).toHaveBeenCalledTimes(2);
  });

  it("rejects with an Error when the browser gives neither the transaction nor the request one", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    // Abort once the request succeeded, so neither carries an error
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      const request = put.apply(this, args);
      request.addEventListener("success", () => this.transaction.abort());
      return request;
    });

    const rejection = await settled(backend.writeFile(2, Uint8Array.of(2)));

    expect(rejection).toMatchObject({ name: "AbortError" });
    expect(String((rejection as Error).message)).toContain(DB_NAME);
  });

  it("works again after a request failed twice", async () => {
    const backend = idbBackend(DB_NAME, STORE_NAME);
    await backend.writeFile(1, Uint8Array.of(1));
    const aborts = abortEveryTransaction();
    await settled(backend.writeFile(2, Uint8Array.of(2)));
    aborts.mockRestore();

    await backend.writeFile(2, Uint8Array.of(2));

    expect(await bytesOf(backend.readFile(2))).toEqual([2]);
  });

  it("serves lightning-fs, which keeps working after the connection closes", async () => {
    const fs = new FS(DB_NAME, {
      db: idbBackend(DB_NAME, STORE_NAME) as unknown as FS.IDB,
    }).promises;
    await fs.mkdir("/w");
    await fs.writeFile("/w/a.rs", "one");
    for (const connection of connections.filter((c) => c.name === DB_NAME)) {
      connection.close();
    }

    await fs.writeFile("/w/b.rs", "two");
    await fs.unlink("/w/a.rs");
    await fs.flush();

    const again = new FS(DB_NAME, {
      db: idbBackend(DB_NAME, STORE_NAME) as unknown as FS.IDB,
    }).promises;
    expect(await again.readdir("/w")).toEqual(["b.rs"]);
    expect(await again.readFile("/w/b.rs", "utf8")).toBe("two");
  });

  describe("where the browser blocks site data (HOO-3243)", () => {
    /** An `indexedDB` whose `open` throws, as Chrome's does with site data blocked */
    const refusingFactory = () => ({
      open: vi.fn(() => {
        throw new DOMException(
          "Failed to execute 'open' on 'IDBFactory': access to the Indexed Database API is denied in this context.",
          "SecurityError"
        );
      }),
    });

    it("keeps the files in memory, so lightning-fs works for the page's life", async () => {
      // Every browser that blocks site data this way has Web Locks
      vi.stubGlobal("navigator", { locks: grantingLocks });
      vi.stubGlobal("indexedDB", refusingFactory());
      const fs = new FS(DB_NAME, {
        db: idbBackend(DB_NAME, STORE_NAME) as unknown as FS.IDB,
      }).promises;

      await fs.mkdir("/w");
      await fs.writeFile("/w/a.rs", "one");
      await fs.flush();
      await idle();

      expect(await fs.readFile("/w/a.rs", "utf8")).toBe("one");
      expect(await fs.readdir("/w")).toEqual(["a.rs"]);
    });

    it("tries the browser once, and logs the fallback once", async () => {
      const factory = refusingFactory();
      vi.stubGlobal("indexedDB", factory);
      const backend = idbBackend(DB_NAME, STORE_NAME);

      await backend.writeFile(1, Uint8Array.of(1));
      await backend.close();
      await backend.writeFile(2, Uint8Array.of(2));

      expect(await bytesOf(backend.readFile(1))).toEqual([1]);
      expect(factory.open).toHaveBeenCalledTimes(1);
      expect(
        logged.entries.filter((entry) => entry.message?.includes("in memory"))
      ).toHaveLength(1);
    });

    it("serves requests that arrive together from one memory, logging once", async () => {
      vi.stubGlobal("indexedDB", refusingFactory());
      const backend = idbBackend(DB_NAME, STORE_NAME);

      await Promise.all([
        backend.writeFile(1, Uint8Array.of(1)),
        backend.writeFile(2, Uint8Array.of(2)),
      ]);

      expect(await bytesOf(backend.readFile(1))).toEqual([1]);
      expect(await bytesOf(backend.readFile(2))).toEqual([2]);
      expect(
        logged.entries.filter((entry) => entry.message?.includes("in memory"))
      ).toHaveLength(1);
    });

    it("fails, and keeps nothing in memory, when the first open fails for another reason", async () => {
      const other = new TypeError("open failed");
      vi.stubGlobal("indexedDB", {
        open: () => {
          throw other;
        },
      });
      const backend = idbBackend(DB_NAME, STORE_NAME);

      expect(await settled(backend.writeFile(1, Uint8Array.of(1)))).toBe(other);
      expect(
        logged.entries.filter((entry) => entry.message?.includes("in memory"))
      ).toHaveLength(0);
    });

    it("says it is not opening once it keeps the files in memory", async () => {
      vi.stubGlobal("indexedDB", refusingFactory());
      const backend = idbBackend(DB_NAME, STORE_NAME);

      await backend.loadSuperblock();

      expect(backend.isOpenPending()).toBe(false);
    });

    it("saves, unlinks and wipes in memory as it would on disk", async () => {
      vi.stubGlobal("indexedDB", refusingFactory());
      const backend = idbBackend(DB_NAME, STORE_NAME);
      const root = new Map([["/", new Map([["a", 1]])]]);

      expect(await backend.loadSuperblock()).toBeUndefined();
      await backend.saveSuperblock(root);
      await backend.writeFile(1, Uint8Array.of(1));
      await backend.writeFile(2, Uint8Array.of(2));
      await backend.unlink(1);

      expect(await backend.loadSuperblock()).toEqual(root);
      expect(await backend.readFile(1)).toBeUndefined();
      expect(await bytesOf(backend.readFile(2))).toEqual([2]);

      await backend.wipe();

      expect(await backend.loadSuperblock()).toBeUndefined();
      expect(await backend.readFile(2)).toBeUndefined();
    });

    it("never moves to memory once the database has opened: its files are on disk", async () => {
      const factory = indexedDB;
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(1));
      await backend.close();
      vi.stubGlobal("indexedDB", refusingFactory());

      const write = settled(backend.writeFile(2, Uint8Array.of(2)));

      expect(await write).toMatchObject({ name: "DatabaseOpenRefusedError" });
      vi.stubGlobal("indexedDB", factory);
      expect(await bytesOf(backend.readFile(1))).toEqual([1]);
    });
  });

  describe("where the disk is full (HOO-3109)", () => {
    /** An `indexedDB` whose opens fail with `error`, as Chrome's do on a full disk */
    const failingFactory = (errorOf: () => DOMException) => ({
      open: vi.fn(() => {
        const request = { error: errorOf() } as unknown as IDBOpenDBRequest;
        queueMicrotask(() => request.onerror?.(new Event("error")));
        return request;
      }),
    });
    const fullDisk = () =>
      new DOMException(
        "Encountered full disk while opening backing store for indexedDB.open.",
        "QuotaExceededError"
      );
    const noSpace = () =>
      new DOMException(
        "Connection is closing because of: IO error: 000012.log: FILE_ERROR_NO_SPACE (ChromeMethodBFE: 3::WritableFileAppend::8)",
        "UnknownError"
      );
    const reported = () => logged.entries.filter((entry) => entry.report);

    it.each([
      ["a full disk", fullDisk],
      ["no space", noSpace],
    ])(
      "keeps the files in memory when the first open fails for %s, telling the page once",
      async (_, error) => {
        const show = vi.fn();
        setStorageLostNotice(show);
        vi.stubGlobal("navigator", { locks: grantingLocks });
        vi.stubGlobal("indexedDB", failingFactory(error));
        const fs = new FS(DB_NAME, {
          db: idbBackend(DB_NAME, STORE_NAME) as unknown as FS.IDB,
        }).promises;

        await fs.mkdir("/w");
        await fs.writeFile("/w/a.rs", "one");
        await fs.flush();
        await idle();

        expect(await fs.readFile("/w/a.rs", "utf8")).toBe("one");
        expect(show).toHaveBeenCalledTimes(1);
        expect(show).toHaveBeenCalledWith("full", expect.any(Function));
        expect(reported()).toEqual([
          expect.objectContaining({
            ns: "persistence:storage-lost",
            level: "warn",
          }),
        ]);
      }
    );

    /** A `put` whose transaction aborts at the commit with `errorName`, as a full disk's does */
    const abortingPutWith = (errorName: string) => {
      const put = IDBObjectStore.prototype.put;
      return function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
        const { transaction } = this;
        const request = put.apply(this, args);
        request.addEventListener("success", () => {
          Object.defineProperty(transaction, "error", {
            value: new DOMException("", errorName),
          });
          transaction.abort();
        });
        return request;
      };
    };

    /** Make every `put` fail for lack of room */
    const fillStore = () => {
      const put = abortingPutWith("QuotaExceededError");
      return vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(put);
    };

    it("goes on in memory from the files on disk when room runs out, leaving the disk as it was", async () => {
      const show = vi.fn();
      setStorageLostNotice(show);
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(1));
      const filled = fillStore();

      await backend.writeFile(2, Uint8Array.of(2));
      filled.mockRestore();
      await backend.writeFile(1, Uint8Array.of(9));

      expect(await bytesOf(backend.readFile(1))).toEqual([9]);
      expect(await bytesOf(backend.readFile(2))).toEqual([2]);
      expect(show).toHaveBeenCalledTimes(1);
      expect(reported()).toHaveLength(1);
      // Once in memory, nothing goes to the disk, room or not
      const disk = idbBackend(DB_NAME, STORE_NAME);
      expect(await bytesOf(disk.readFile(1))).toEqual([1]);
      expect(await disk.readFile(2)).toBeUndefined();
    });

    it("keeps lightning-fs working when room runs out before it goes idle", async () => {
      vi.stubGlobal("navigator", { locks: grantingLocks });
      const fs = new FS(DB_NAME, {
        db: idbBackend(DB_NAME, STORE_NAME) as unknown as FS.IDB,
      }).promises;
      await fs.writeFile("/old.rs", "old");
      await fs.flush();
      fillStore();

      await fs.writeFile("/new.rs", "new");
      await idle();

      expect(await fs.readFile("/old.rs", "utf8")).toBe("old");
      expect(await fs.readFile("/new.rs", "utf8")).toBe("new");
      await idle();
      expect((await fs.readdir("/")).sort()).toEqual(["new.rs", "old.rs"]);
    });

    /** Make only the next `put` fail for lack of room */
    const fillStoreOnce = () => {
      const put = abortingPutWith("QuotaExceededError");
      return vi
        .spyOn(IDBObjectStore.prototype, "put")
        .mockImplementationOnce(put);
    };

    it("keeps a write that fails for another reason while the files move to memory", async () => {
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(1));
      const put = abortingPutWith("TimeoutError");
      fillStoreOnce().mockImplementationOnce(put);

      await Promise.all([
        backend.writeFile(2, Uint8Array.of(2)),
        backend.writeFile(3, Uint8Array.of(3)),
      ]);

      expect(await bytesOf(backend.readFile(2))).toEqual([2]);
      expect(await bytesOf(backend.readFile(3))).toEqual([3]);
    });

    it("never puts a write that found no room over a newer one that did", async () => {
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(0));
      fillStoreOnce();

      await Promise.all([
        backend.writeFile(1, Uint8Array.of(1)),
        backend.writeFile(1, Uint8Array.of(2)),
      ]);

      expect(await bytesOf(backend.readFile(1))).toEqual([2]);
    });

    it("never brings back a file deleted after a write that found no room", async () => {
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(0));
      fillStoreOnce();

      await Promise.all([
        backend.writeFile(1, Uint8Array.of(1)),
        backend.unlink(1),
      ]);

      expect(await backend.readFile(1)).toBeUndefined();
    });

    it("reads what was written before it, while the files move to memory", async () => {
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(1));
      fillStore();
      const getAll = IDBObjectStore.prototype.getAll;
      let during: Promise<Uint8Array | undefined> = Promise.resolve(undefined);
      vi.spyOn(IDBObjectStore.prototype, "getAll").mockImplementationOnce(
        function (this: IDBObjectStore) {
          during = backend.readFile(2);
          return getAll.call(this);
        }
      );

      const write = backend.writeFile(2, Uint8Array.of(2));
      const behind = backend.readFile(2);
      await write;

      expect(await bytesOf(behind)).toEqual([2]);
      expect(await bytesOf(during)).toEqual([2]);
    });

    /** Fail every write as Chrome does, closing the connection for no space */
    const dropWrites = () => {
      const transaction = IDBDatabase.prototype.transaction;
      vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(
        function (this: IDBDatabase, ...args) {
          if (args[1] !== "readwrite") return transaction.apply(this, args);
          this.close();
          throw noSpace();
        }
      );
    };

    it("goes on in memory when no space closes the connection as the marker is written", async () => {
      dropWrites();
      const backend = idbBackend(DB_NAME, STORE_NAME);

      await backend.writeFile(1, Uint8Array.of(1));

      expect(await bytesOf(backend.readFile(1))).toEqual([1]);
      expect(reported()).toHaveLength(1);
    });

    it("moves the files to memory however long the reopen for it takes", async () => {
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(1));
      dropWrites();
      const factory = indexedDB;
      const held = holdingOpens();
      let opens = 0;
      const open = (name: string) => {
        opens += 1;
        // The first reopen is the failed save's own retry
        return opens === 1 ? factory.open(name) : held.factory.open(name);
      };
      vi.stubGlobal("indexedDB", { open });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      const save = settled(backend.saveSuperblock(new Map([["/", 1]])));
      while (opens < 2) await new Promise((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(6000);
      vi.useRealTimers();
      held.release();

      expect(await save).not.toBeInstanceOf(Error);
      expect(await backend.loadSuperblock()).toEqual(new Map([["/", 1]]));
      expect(await bytesOf(backend.readFile(1))).toEqual([1]);
    });

    it("moves the files to memory from a database it could not mark", async () => {
      const show = vi.fn();
      setStorageLostNotice(show);
      const filled = fillStore();
      const backend = idbBackend(DB_NAME, STORE_NAME);
      expect(await backend.loadSuperblock()).toBeUndefined();
      filled.mockRestore();
      dropWrites();

      await backend.writeFile(1, Uint8Array.of(1));

      expect(await bytesOf(backend.readFile(1))).toEqual([1]);
      expect(show).toHaveBeenCalledWith("full", expect.any(Function));
    });

    it("shows a closed notice again on a write a minute later", async () => {
      const show = vi.fn();
      setStorageLostNotice(show);
      vi.stubGlobal("indexedDB", failingFactory(fullDisk));
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(1));

      await backend.writeFile(1, Uint8Array.of(2));
      expect(show).toHaveBeenCalledTimes(1);
      const later = Date.now() + 60_000;
      vi.spyOn(Date, "now").mockReturnValue(later);
      await backend.writeFile(1, Uint8Array.of(3));

      expect(show).toHaveBeenCalledTimes(2);
    });

    it("keeps a deleted database's own name when lack of room came first", async () => {
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(1));
      vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementationOnce(
        () => {
          // The browser drops the connection and the site's storage at once
          vi.stubGlobal("indexedDB", new IDBFactory());
          throw noSpace();
        }
      );

      expect(
        await settled(backend.writeFile(2, Uint8Array.of(2)))
      ).toHaveProperty("name", "DatabaseDeletedError");
    });

    it("reads lack of room while creating the database as a full disk", async () => {
      const factory = indexedDB;
      const open = (name: string) => {
        const request = factory.open(name);
        request.addEventListener("upgradeneeded", () => {
          const upgrade = request.transaction;
          if (!upgrade) return;
          Object.defineProperty(upgrade, "error", {
            value: new DOMException("", "QuotaExceededError"),
          });
          queueMicrotask(() => upgrade.abort());
        });
        return request;
      };
      vi.stubGlobal("indexedDB", { open });
      const backend = idbBackend(DB_NAME, STORE_NAME);

      await backend.writeFile(1, Uint8Array.of(1));

      expect(await bytesOf(backend.readFile(1))).toEqual([1]);
      expect(reported()).toHaveLength(1);
    });

    it("fails, never starting empty, when the files on a full disk cannot be read", async () => {
      const factory = indexedDB;
      const backend = idbBackend(DB_NAME, STORE_NAME);
      await backend.writeFile(1, Uint8Array.of(1));
      closeLastConnection();
      vi.stubGlobal("indexedDB", failingFactory(noSpace));

      expect(
        await settled(backend.writeFile(2, Uint8Array.of(2)))
      ).toHaveProperty("name", "DatabaseFullError");
      vi.stubGlobal("indexedDB", factory);
      expect(await bytesOf(backend.readFile(1))).toEqual([1]);
    });
  });
});
