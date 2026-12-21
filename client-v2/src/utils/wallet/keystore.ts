import {
  isConnectionLost,
  limitOpenWith,
  namedError,
  openDatabaseWith,
  withCause,
} from "../../shared/lib/indexeddb-retry";
import { createLogger } from "../../shared/lib/logger";
import { isSiteDataBlocked } from "../../shared/lib/storage-fallback";
import type { SerializedWalletState } from "./types";

const log = createLogger("wallet:storage");

/**
 * Where the wallet's serialized state, secret keys included, is kept.
 *
 * The wallet reads and writes its state whole, so the store holds one record
 * for it, and a second one for accounts set aside as damaged.
 */
export interface WalletStore {
  /** The stored wallet, or `undefined` when there is none */
  read(): Promise<SerializedWalletState | undefined>;
  write(state: SerializedWalletState): Promise<void>;
  /**
   * Add damaged accounts to the set-aside record, which no `write` touches,
   * so a later tool can still recover them. An account already there is not
   * added twice.
   */
  setAside(accounts: unknown[]): Promise<void>;
  /** The set-aside record's items, none when there is no record */
  readAside(): Promise<unknown[]>;
  /**
   * Replace the set-aside record with what `update` makes of it, read and
   * written in one transaction. Only for taking out key bytes the key page
   * has confirmed holding: nothing set aside is ever dropped.
   */
  updateAside(update: (items: unknown[]) => unknown[]): Promise<void>;
  /**
   * Run `task` while no other tab runs one on the same store, so one tab's
   * move cannot interleave with another tab's move or save. Where the lock
   * cannot be taken (no Web Locks, a sandboxed origin) the task runs
   * unguarded, as every save did before the keystore.
   */
  exclusive<T>(task: () => Promise<T>): Promise<T>;
}

const STORE_NAME = "wallet-state";

/** What `read` and `write` reject with where the browser has no IndexedDB */
const INDEXEDDB_MISSING = "indexedDB is not available";

/**
 * Whether a store failure is IndexedDB not existing in this browser, the one
 * failure that means no wallet can have been stored there
 */
export const isIndexedDbMissing = (error: unknown) =>
  error instanceof Error && error.message === INDEXEDDB_MISSING;

/**
 * How long a call waits for the open before it fails with `openTimedOut`. An
 * open that never answers (some private modes, a stalled browser) would
 * otherwise hold the lock and the app's start forever. The open itself goes
 * on and serves the next call.
 */
const OPEN_TIMEOUT_MS = 5000;

/**
 * How long an open may stay unanswered before the next call gives up on it
 * and opens afresh: a late open is worth keeping, a dropped one is not
 */
const ABANDON_OPEN_MS = 30_000;
const RECORD_KEY = "wallet";
const SET_ASIDE_KEY = "set-aside";

/**
 * What an abort rejects with when the browser gives no error, as WebKit does
 * on a lost connection: named `AbortError`, so `withDb` retries it
 */
const abortedWithNoError = () =>
  namedError("AbortError", "Transaction aborted with no error");

/** Run one request in its own transaction and resolve with its result */
const requestWith =
  (db: IDBDatabase) =>
  (mode: IDBTransactionMode) =>
  <T>(run: (store: IDBObjectStore) => IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const request = run(tx.objectStore(STORE_NAME));
      // Resolve on commit, not on the request's success, so a write that the
      // browser later aborts (quota) is reported as a failure
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error ?? request.error);
      tx.onabort = () => reject(tx.error ?? abortedWithNoError());
    });

/**
 * A wallet store over its own IndexedDB database.
 *
 * The database is the wallet's alone: project files live in lightning-fs's
 * database, which project sync reads and uploads, and a keypair must never
 * sit where an upload can reach it. The database opens on first use, and
 * again after the browser closes the connection; a request that fails for a
 * lost connection runs once more on a fresh one (`withDb`). Every method but
 * `exclusive` rejects when IndexedDB is missing or refuses to open, and with
 * `openTimedOut` when the open has not answered within `OPEN_TIMEOUT_MS`; that
 * open stays pending for the next call.
 *
 * @param name database name
 */
export const indexedDbStoreFor = (name: string): WalletStore => {
  /**
   * The open in progress or done. A caller that stops waiting for it leaves
   * it here: an open that answers late serves the next call instead of being
   * closed and started over, which on a slow device would time out again.
   */
  let opened: Promise<IDBDatabase> | undefined;
  /** Open the database; `onLost` runs when the browser closes the connection */
  const startOpen = (onLost: () => void) =>
    new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error(INDEXEDDB_MISSING));
        return;
      }
      let isSettled = false;
      const request = openDatabaseWith(1)(name);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => {
        const db = request.result;
        // Opened after a block was already reported: close it, so it cannot
        // hold up a later upgrade
        if (isSettled) return db.close();
        // A closed connection (eviction, another tab's upgrade) is dropped so
        // the next call opens a fresh one instead of failing forever
        db.onversionchange = () => {
          db.close();
          onLost();
        };
        db.onclose = onLost;
        isSettled = true;
        resolve(db);
      };
      request.onerror = () => {
        isSettled = true;
        reject(request.error);
      };
      request.onblocked = () => {
        isSettled = true;
        reject(new Error("indexedDB open is blocked"));
      };
    });
  /** When the open in `opened` started, while the browser has not answered it */
  let pendingSince: number | undefined;
  /**
   * The open in progress or done, started when there is none, or when the
   * one in progress has gone unanswered for `ABANDON_OPEN_MS`. An abandoned
   * open that answers after all is closed.
   */
  const connect = () => {
    if (
      opened &&
      pendingSince !== undefined &&
      Date.now() - pendingSince >= ABANDON_OPEN_MS
    ) {
      log.warn(
        `the wallet's store did not open in ${ABANDON_OPEN_MS} ms; opening again`
      );
      opened.then(
        (db) => db.close(),
        // Its failure reached the calls that waited for it; nothing to close
        () => undefined
      );
      opened = undefined;
    }
    if (opened) return opened;
    const opening: Promise<IDBDatabase> = startOpen(() => {
      // Only this open's own connection: a newer one may have replaced it
      if (opened === opening) opened = undefined;
    });
    opened = opening;
    pendingSince = Date.now();
    const settle = () => {
      if (opened === opening) pendingSince = undefined;
    };
    opening.then(settle, () => {
      settle();
      // A failed open is retried on the next call rather than cached
      if (opened === opening) opened = undefined;
    });
    return opening;
  };
  const waitForOpen = limitOpenWith(OPEN_TIMEOUT_MS)(
    "indexedDB open timed out"
  );

  /**
   * Run `task` on the connection, and once more on a fresh one when it
   * failed for a lost connection. The browser can close a connection with no
   * `close` event, or abort its transactions when site data is cleared under
   * it ("Database deleted by request of the user"); the failed request is
   * the only sign. Every task runs in one transaction, which commits whole or
   * not at all, and a retry re-reads what it rewrites, so running it twice
   * is safe; `updateAside`'s `update` may run twice, so it must have no side
   * effects.
   *
   * Not retried: a request's own failure (quota, a value that cannot be
   * stored), which would fail on any connection, and a failed open, whose
   * error is the caller's: IndexedDB missing or the open blocked would fail
   * again at once, and an open that timed out is still pending. The next call
   * opens afresh after a failure, or takes the pending open.
   */
  const withDb = async <T>(task: (db: IDBDatabase) => Promise<T>) => {
    /** Run `task` once, dropping the connection when it was lost */
    const attempt = async () => {
      const connection = connect();
      const db = await waitForOpen(connection);
      try {
        return await task(db);
      } catch (error) {
        if (isConnectionLost(error)) {
          db.close();
          if (opened === connection) opened = undefined;
        }
        throw error;
      }
    };
    try {
      return await attempt();
    } catch (first) {
      if (!isConnectionLost(first)) throw first;
      // Logged, not reported: a retry that saves the wallet is not a failure
      log.warn("retrying on a new connection to the wallet's store", {
        context: {
          name: (first as { name?: unknown }).name,
          message: (first as { message?: unknown }).message,
        },
      });
      try {
        return await attempt();
      } catch (second) {
        throw withCause(second, first);
      }
    }
  };

  const lockName = `${name}:${STORE_NAME}`;
  /** Whether a refused lock was reported: once a page, not once a save */
  let hasReportedRefusal = false;

  /** Rewrite the set-aside record in one transaction */
  const updateAside = (update: (items: unknown[]) => unknown[]) =>
    withDb(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, "readwrite");
          const store = tx.objectStore(STORE_NAME);
          const kept = store.get(SET_ASIDE_KEY);
          kept.onsuccess = () => {
            const before: unknown[] = Array.isArray(kept.result)
              ? kept.result
              : [];
            store.put(update(before), SET_ASIDE_KEY);
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? kept.error);
          tx.onabort = () => reject(tx.error ?? abortedWithNoError());
        })
    );

  return {
    async exclusive(task) {
      // Without Web Locks (old browsers, some test environments) the task runs
      // unguarded, as every write did before the keystore
      if (typeof navigator === "undefined" || !navigator.locks) return task();
      // With site data blocked the browser refuses the lock, a setting and
      // not a defect, and the store is refused too, so nothing is shared
      if (isSiteDataBlocked()) return task();
      let hasStarted = false;
      try {
        return await navigator.locks.request(lockName, () => {
          hasStarted = true;
          return task();
        });
      } catch (error) {
        // The task's own failure is the caller's; a lock that cannot be taken
        // (a sandboxed origin's SecurityError) must not cost the save
        if (hasStarted) throw error;
        // The name only: nothing the lock refused with is worth the risk
        const refusal = error instanceof Error ? error.name : typeof error;
        if (!hasReportedRefusal) {
          hasReportedRefusal = true;
          log.error(
            new Error(`Wallet lock unavailable, running unguarded: ${refusal}`),
            { report: true }
          );
        }
        return task();
      }
    },
    read() {
      return withDb((db) =>
        requestWith(db)("readonly")<SerializedWalletState | undefined>(
          (store) => store.get(RECORD_KEY)
        )
      );
    },
    async write(state) {
      await withDb((db) =>
        requestWith(db)("readwrite")((store) => store.put(state, RECORD_KEY))
      );
    },
    setAside(accounts) {
      // The read and the append in one transaction, so two tabs setting
      // accounts aside cannot drop each other's
      return updateAside((before) => {
        const texts = new Set(before.map((item) => JSON.stringify(item)));
        const added = accounts.filter(
          (item) => !texts.has(JSON.stringify(item))
        );
        return before.concat(added);
      });
    },
    async readAside() {
      const value = await withDb((db) =>
        requestWith(db)("readonly")<unknown>((store) =>
          store.get(SET_ASIDE_KEY)
        )
      );
      return Array.isArray(value) ? value : [];
    },
    updateAside,
  };
};

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeAll, beforeEach, afterEach } =
    import.meta.vitest;

  describe("utils/wallet/keystore", () => {
    type Logger = typeof import("../../shared/lib/logger");
    let initLogger: Logger["initLogger"];
    let memoryProvider: Logger["memoryProvider"];
    let resetLogger: Logger["resetLogger"];
    let logged: ReturnType<Logger["memoryProvider"]>;
    type Fake = typeof import("fake-indexeddb");
    let FakeFactory: Fake["IDBFactory"];
    let FakeObjectStore: Fake["IDBObjectStore"];
    let FakeDatabase: Fake["IDBDatabase"];
    let storageFallback: typeof import("../../shared/lib/storage-fallback").storageFallback;
    let isOpenRefused: typeof import("../../shared/lib/indexeddb-retry").isOpenRefused;

    beforeAll(async () => {
      ({ initLogger, memoryProvider, resetLogger } = await import(
        "../../shared/lib/logger"
      ));
      ({ storageFallback } = await import("../../shared/lib/storage-fallback"));
      ({ isOpenRefused } = await import("../../shared/lib/indexeddb-retry"));
      ({
        IDBFactory: FakeFactory,
        IDBObjectStore: FakeObjectStore,
        IDBDatabase: FakeDatabase,
      } = await import("fake-indexeddb"));
    });

    beforeEach(() => {
      logged = memoryProvider();
      initLogger({ providers: [logged] });
      // A fresh, empty IndexedDB per test
      vi.stubGlobal("indexedDB", new FakeFactory());
    });

    afterEach(() => {
      resetLogger();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });

    /** No Wallet Standard wallet: `WalletState.standardName` stores `null` */
    // eslint-disable-next-line unicorn/no-null -- the stored shape's own "none"
    const NO_STANDARD = null;

    const walletOf = (name: string): SerializedWalletState => ({
      state: "pg",
      accounts: [
        {
          kp: Array.from({ length: 64 }, (_, i) => i),
          name,
          // The base58 of the keypair's last 32 bytes, 32 to 63
          publicKey: "3ARMH9zfVCnU2TKiphU4xcEyWdA45fc1sjKEtYMdf3gr",
        },
      ],
      currentIndex: 0,
      standardName: NO_STANDARD,
    });

    /** An `indexedDB` whose open request never answers, or answers `blocked` */
    const stalledFactoryWith = (answer: "never" | "blocked") => ({
      open: () => {
        const request = {} as IDBOpenDBRequest;
        if (answer === "blocked") {
          setTimeout(() => request.onblocked?.({} as IDBVersionChangeEvent));
        }
        return request;
      },
    });

    /**
     * An `indexedDB` whose opens answer only once `release` is called, as a
     * slow first open on a weak device does; `opens` counts the opens started
     */
    const holdingOpens = () => {
      const factory = indexedDB;
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let opens = 0;
      const open = (dbName: string) => {
        opens += 1;
        const request = {} as IDBOpenDBRequest;
        void held.then(() => {
          // The store's own version, the only one it opens
          const real = factory.open(dbName, 1);
          real.onupgradeneeded = (event) => {
            Object.assign(request, { result: real.result });
            request.onupgradeneeded?.(event as IDBVersionChangeEvent);
          };
          real.onsuccess = (event) => {
            Object.assign(request, { result: real.result });
            request.onsuccess?.(event);
          };
        });
        return request;
      };
      return {
        factory: { open },
        release: () => release(),
        opens: () => opens,
      };
    };

    /** A `navigator.locks` that grants every request, recording the names */
    const grantingLocks = () => {
      const names: string[] = [];
      let tail = Promise.resolve();
      // eslint-disable-next-line layers/curry-order -- `LockManager.request`'s own order
      const request = (name: string, task: () => Promise<unknown>) => {
        names.push(name);
        const run = tail.then(task);
        tail = run.then(
          () => undefined,
          () => undefined
        );
        return run;
      };
      return { names, request };
    };

    it("reads nothing from a new database", async () => {
      const store = indexedDbStoreFor("pg-wallet");

      expect(await store.read()).toBeUndefined();
    });

    it("creates the database with its one object store", async () => {
      await indexedDbStoreFor("pg-wallet").read();

      const names = await new Promise<string[]>((resolve, reject) => {
        const request = indexedDB.open("pg-wallet");
        request.onsuccess = () => {
          resolve(Array.from(request.result.objectStoreNames));
          request.result.close();
        };
        request.onerror = () => reject(request.error);
      });
      expect(names).toEqual(["wallet-state"]);
    });

    it("reads back what it wrote, in a new connection too", async () => {
      const wallet = walletOf("Wallet 1");
      const store = indexedDbStoreFor("pg-wallet");

      await store.write(wallet);

      expect(await store.read()).toEqual(wallet);
      expect(await indexedDbStoreFor("pg-wallet").read()).toEqual(wallet);
    });

    it("replaces the record on a second write", async () => {
      const store = indexedDbStoreFor("pg-wallet");

      await store.write(walletOf("Wallet 1"));
      await store.write(walletOf("Wallet 2"));

      expect((await store.read())?.accounts[0].name).toBe("Wallet 2");
    });

    it("appends set-aside accounts to its own record, not the wallet's", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      await store.write(walletOf("Wallet 1"));

      await store.setAside([{ kp: [1, 2], name: "A" }]);
      await store.setAside([{ kp: [3], name: "B" }]);
      // The same account twice is kept once
      await store.setAside([{ kp: [1, 2], name: "A" }]);

      expect(await store.read()).toEqual(walletOf("Wallet 1"));
      const aside = await new Promise<unknown>((resolve, reject) => {
        const request = indexedDB.open("pg-wallet");
        request.onsuccess = () => {
          const get = request.result
            .transaction("wallet-state", "readonly")
            .objectStore("wallet-state")
            .get("set-aside");
          get.onsuccess = () => resolve(get.result);
          get.onerror = () => reject(get.error);
        };
        request.onerror = () => reject(request.error);
      });
      expect(aside).toEqual([
        { kp: [1, 2], name: "A" },
        { kp: [3], name: "B" },
      ]);
    });

    it("reads the set-aside record, empty when there is none", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      expect(await store.readAside()).toEqual([]);

      await store.setAside([{ kp: [1, 2], name: "A" }]);

      expect(await store.readAside()).toEqual([{ kp: [1, 2], name: "A" }]);
    });

    it("rewrites the set-aside record in place, leaving the wallet's alone", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      await store.write(walletOf("Wallet 1"));
      await store.setAside([
        { kp: [1, 2], name: "A" },
        { kp: [3], name: "B" },
      ]);

      await store.updateAside((items) => items.slice().reverse());

      expect(await store.readAside()).toEqual([
        { kp: [3], name: "B" },
        { kp: [1, 2], name: "A" },
      ]);
      expect(await store.read()).toEqual(walletOf("Wallet 1"));
    });

    it("keeps databases of different names apart", async () => {
      await indexedDbStoreFor("pg-wallet").write(walletOf("Wallet 1"));

      expect(await indexedDbStoreFor("other").read()).toBeUndefined();
    });

    it("rejects when IndexedDB is not available, and retries on the next call", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      vi.stubGlobal("indexedDB", undefined);

      await expect(store.read()).rejects.toThrow("indexedDB is not available");

      vi.stubGlobal("indexedDB", new FakeFactory());
      expect(await store.read()).toBeUndefined();
    });

    it("rejects a write that the database refuses", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      await store.read();
      const put = vi
        .spyOn(FakeObjectStore.prototype, "put")
        .mockImplementation(() => {
          throw new DOMException("refused", "QuotaExceededError");
        });

      await expect(store.write(walletOf("Wallet 1"))).rejects.toThrow(
        "refused"
      );
      // A quota error would fail on any connection, so it is not retried
      expect(put).toHaveBeenCalledTimes(1);
      put.mockRestore();
    });

    /** Every connection `open` makes from now on, oldest first */
    const recordConnections = () => {
      const connections: IDBDatabase[] = [];
      const factory = new FakeFactory();
      const open = factory.open.bind(factory);
      vi.spyOn(factory, "open").mockImplementation((name, version) => {
        const request = open(name, version);
        request.addEventListener("success", () =>
          connections.push(request.result)
        );
        return request;
      });
      vi.stubGlobal("indexedDB", factory);
      return connections;
    };

    it("writes after the connection closes without a `close` event", async () => {
      const connections = recordConnections();
      const store = indexedDbStoreFor("pg-wallet");
      await store.write(walletOf("Wallet 1"));
      // `close()` fires no `close` event, so only the failed write tells
      connections.at(-1)?.close();

      await store.write(walletOf("Wallet 2"));

      expect((await store.read())?.accounts[0].name).toBe("Wallet 2");
    });

    it("writes when the browser aborts the first attempt", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      await store.read();
      // Safari aborts with "Database deleted by request of the user" when
      // site data is cleared under an open connection
      const transaction = FakeDatabase.prototype.transaction;
      vi.spyOn(FakeDatabase.prototype, "transaction").mockImplementationOnce(
        function (this: IDBDatabase, ...args) {
          const started = transaction.apply(this, args);
          queueMicrotask(() => started.abort());
          return started;
        }
      );

      await store.write(walletOf("Wallet 1"));

      expect((await store.read())?.accounts[0].name).toBe("Wallet 1");
      // The lost attempt is logged, not reported: the retry saved the wallet
      expect(logged.entries).toMatchObject([
        {
          level: "warn",
          ns: "wallet:storage",
          context: { name: "AbortError" },
        },
      ]);
      expect(logged.entries[0].report).toBeFalsy();
    });

    /**
     * Abort the next transaction once its `put` has succeeded, so neither the
     * transaction nor the request carries an error: WebKit's lost connection
     */
    const abortNextAfterPut = () => {
      const put = FakeObjectStore.prototype.put;
      vi.spyOn(FakeObjectStore.prototype, "put").mockImplementationOnce(
        function (this: IDBObjectStore, ...args) {
          const request = put.apply(this, args);
          request.addEventListener("success", () => this.transaction.abort());
          return request;
        }
      );
    };

    it("writes when the browser aborts the first attempt with no error", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      await store.read();
      abortNextAfterPut();

      await store.write(walletOf("Wallet 1"));

      expect((await store.read())?.accounts[0].name).toBe("Wallet 1");
    });

    it("sets accounts aside when the browser aborts the first attempt with no error", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      await store.read();
      abortNextAfterPut();

      await store.setAside([{ kp: [1, 2], name: "A" }]);

      expect(await store.readAside()).toEqual([{ kp: [1, 2], name: "A" }]);
    });

    it("sets accounts aside after the connection closes without a `close` event", async () => {
      const connections = recordConnections();
      const store = indexedDbStoreFor("pg-wallet");
      await store.read();
      connections.at(-1)?.close();

      await store.setAside([{ kp: [1, 2], name: "A" }]);

      expect(await store.readAside()).toEqual([{ kp: [1, 2], name: "A" }]);
    });

    it("rejects with the retry's failure, carrying the first one as its cause", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      await store.read();
      const transaction = FakeDatabase.prototype.transaction;
      vi.spyOn(FakeDatabase.prototype, "transaction").mockImplementation(
        function (this: IDBDatabase, ...args) {
          const started = transaction.apply(this, args);
          queueMicrotask(() => started.abort());
          return started;
        }
      );

      const rejection = await store.write(walletOf("Wallet 1")).then(
        () => "resolved",
        (e: unknown) => e
      );

      expect(rejection).toHaveProperty("name", "AbortError");
      expect(rejection).toHaveProperty("cause.name", "AbortError");
    });

    it("rejects an open that does not answer within 5 seconds", async () => {
      vi.useFakeTimers();
      vi.stubGlobal("indexedDB", stalledFactoryWith("never"));
      const read = indexedDbStoreFor("pg-wallet").read();
      const settled = expect(read).rejects.toThrow("indexedDB open timed out");

      await vi.advanceTimersByTimeAsync(5000);

      await settled;
    });

    it("rejects a late open as timed out, by name", async () => {
      vi.useFakeTimers();
      vi.stubGlobal("indexedDB", stalledFactoryWith("never"));
      const read = indexedDbStoreFor("pg-wallet").read();
      const settled = expect(read).rejects.toHaveProperty(
        "name",
        "DatabaseOpenTimeoutError"
      );

      await vi.advanceTimersByTimeAsync(5000);

      await settled;
    });

    // Sentry SOLANA-PLAYGROUND-1P: a first open on a weak phone took longer
    // than 5 seconds; the next read must not start it over
    it("keeps an open that answers after the timeout for the next call, opening once", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      await store.write(walletOf("Wallet 1"));
      const opens = holdingOpens();
      vi.stubGlobal("indexedDB", opens.factory);
      const fresh = indexedDbStoreFor("pg-wallet");
      vi.useFakeTimers();

      const late = fresh.read().then(
        () => "resolved",
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(5000);
      vi.useRealTimers();
      opens.release();

      expect(await late).toHaveProperty("name", "DatabaseOpenTimeoutError");
      expect(await fresh.read()).toEqual(walletOf("Wallet 1"));
      expect(opens.opens()).toBe(1);
    });

    it("opens afresh once an open has gone unanswered for 30 seconds", async () => {
      const store = indexedDbStoreFor("pg-wallet");
      await store.write(walletOf("Wallet 1"));
      const factory = indexedDB;
      vi.stubGlobal("indexedDB", stalledFactoryWith("never"));
      const fresh = indexedDbStoreFor("pg-wallet");
      // fake-indexeddb answers on `setImmediate`, which stays real
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

      const dropped = fresh.read().then(
        () => "resolved",
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(30_000);
      vi.stubGlobal("indexedDB", factory);
      const read = fresh.read();
      await vi.advanceTimersByTimeAsync(0);

      expect(await dropped).toHaveProperty("name", "DatabaseOpenTimeoutError");
      expect(await read).toEqual(walletOf("Wallet 1"));
      vi.useRealTimers();
    });

    it("rejects an open that is blocked", async () => {
      vi.stubGlobal("indexedDB", stalledFactoryWith("blocked"));

      await expect(indexedDbStoreFor("pg-wallet").read()).rejects.toThrow(
        "indexedDB open is blocked"
      );
    });

    it("runs a task under the store's own lock", async () => {
      const locks = grantingLocks();
      vi.stubGlobal("navigator", { locks });

      const result = await indexedDbStoreFor("pg-wallet").exclusive(
        async () => "done"
      );

      expect(result).toBe("done");
      expect(locks.names).toEqual(["pg-wallet:wallet-state"]);
    });

    it("runs tasks under the lock one at a time", async () => {
      vi.stubGlobal("navigator", { locks: grantingLocks() });
      const store = indexedDbStoreFor("pg-wallet");
      const order: string[] = [];
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));

      const first = store.exclusive(async () => {
        await held;
        order.push("first");
      });
      const second = store.exclusive(async () => {
        order.push("second");
      });
      release();
      await Promise.all([first, second]);

      expect(order).toEqual(["first", "second"]);
    });

    it("runs the task unguarded where there are no Web Locks", async () => {
      vi.stubGlobal("navigator", {});

      expect(
        await indexedDbStoreFor("pg-wallet").exclusive(async () => 1)
      ).toBe(1);
      expect(logged.entries).toHaveLength(0);
    });

    it("runs the task when the lock is refused, and logs that once", async () => {
      vi.stubGlobal("navigator", {
        locks: {
          // A browser's `DOMException` is an `Error`; jsdom's is not
          request: () =>
            Promise.reject(
              Object.assign(new Error("denied"), { name: "SecurityError" })
            ),
        },
      });
      const store = indexedDbStoreFor("pg-wallet");

      expect(await store.exclusive(async () => 1)).toBe(1);
      expect(await store.exclusive(async () => 2)).toBe(2);

      expect(logged.entries).toHaveLength(1);
      expect(logged.entries[0].ns).toBe("wallet:storage");
      expect(logged.entries[0].report).toBe(true);
      expect(String(logged.entries[0].error)).toContain("SecurityError");
    });

    it("rejects a read as a refused open where site data is blocked, opening nothing", async () => {
      const open = vi.fn();
      vi.stubGlobal("indexedDB", { open });
      storageFallback.denied.push("localStorage");
      let failure: unknown;
      try {
        await indexedDbStoreFor("pg-wallet").read();
      } catch (error) {
        failure = error;
      } finally {
        storageFallback.denied.length = 0;
      }

      expect(isOpenRefused(failure)).toBe(true);
      expect(open).not.toHaveBeenCalled();
    });

    it("runs the task without asking for the lock where site data is blocked, reporting nothing", async () => {
      const request = vi.fn(() =>
        Promise.reject(
          Object.assign(new Error("denied"), { name: "SecurityError" })
        )
      );
      vi.stubGlobal("navigator", { locks: { request } });
      storageFallback.denied.push("localStorage");
      try {
        expect(
          await indexedDbStoreFor("pg-wallet").exclusive(async () => 1)
        ).toBe(1);
      } finally {
        storageFallback.denied.length = 0;
      }

      expect(request).not.toHaveBeenCalled();
      expect(logged.entries).toHaveLength(0);
    });

    it("rethrows the task's own failure, not as a refused lock", async () => {
      vi.stubGlobal("navigator", { locks: grantingLocks() });
      const task = vi.fn(async () => {
        throw new Error("task failed");
      });

      await expect(
        indexedDbStoreFor("pg-wallet").exclusive(task)
      ).rejects.toThrow("task failed");
      expect(task).toHaveBeenCalledTimes(1);
      expect(logged.entries).toHaveLength(0);
    });
  });
}
