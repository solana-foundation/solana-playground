import { uuid } from "@/shared/lib/ids";
import {
  isConnectionLost,
  isOpenRefused,
  isStorageFull,
  isStorageLost,
  limitOpenWith,
  namedError,
  openDatabase,
  storageLostCauseOf,
  storageLostErrorFor,
  withCause,
} from "@/shared/lib/indexeddb-retry";
import { createLogger } from "@/shared/lib/logger";
import { noticeStorageLost } from "@/shared/lib/storage-lost";

const log = createLogger("explorer:idb-backend");

/**
 * The store lightning-fs's `DefaultBackend` keeps file contents and the
 * folder tree (the superblock) in, given to lightning-fs as its `db` option.
 * Its own `index.d.ts` describes this shape wrongly (`loadFile`, no
 * `unlink`, a `Uint8Array` superblock), so it is declared here from what
 * `DefaultBackend` calls.
 */
export interface IdbBackend {
  /** Save lightning-fs's tree, a `Map` this module treats as opaque */
  saveSuperblock(superblock: unknown): Promise<void>;
  /** The saved tree, `undefined` when none was saved: lightning-fs starts empty */
  loadSuperblock(): Promise<unknown>;
  readFile(inode: number): Promise<Uint8Array | undefined>;
  writeFile(inode: number, data: Uint8Array): Promise<void>;
  unlink(inode: number): Promise<void>;
  wipe(): Promise<void>;
  close(): Promise<void>;
  /**
   * Whether the browser has yet to answer an `indexedDB.open` of the
   * database, an abandoned one included: a busy disk or a stalled browser,
   * which holds every request on the files. The marker check after the open
   * is this module's own work and does not count.
   */
  isOpenPending(): boolean;
}

/**
 * Starts one request on the object store. A request may run twice, once
 * more on a fresh connection, so it must be a whole put, get, delete or
 * clear: never one that reads what it writes, or that counts.
 */
type MakeRequest<T> = (store: IDBObjectStore) => IDBRequest<T>;

/** The key lightning-fs keeps the superblock under, beside the inodes */
const SUPERBLOCK_KEY = "!root";

/**
 * The key of this database's identity marker: a random id the first backend
 * to open it writes, which lightning-fs never reads. A backend reopening the
 * database checks the marker is still the one it first saw, since another
 * tab can recreate a deleted database before this one reconnects.
 */
const MARKER_KEY = "!pg-database-id";

/** Read the marker, `undefined` when there is none */
const readMarker: MakeRequest<unknown> = (store) => store.get(MARKER_KEY);

/** An open connection, and whether this backend may write through it */
interface Connection {
  db: IDBDatabase;
  canWrite: boolean;
}

/** Read the marker, writing `candidate` in the same transaction when there is none */
const claimMarker =
  (candidate: string): MakeRequest<unknown> =>
  (store) => {
    const request = store.get(MARKER_KEY);
    request.addEventListener("success", () => {
      if (request.result === undefined) store.put(candidate, MARKER_KEY);
    });
    return request;
  };

/**
 * How long a file request waits for a reopen before it fails, and how long a
 * request on the tree waits before the wait is logged. Why the two differ is
 * `OpenWait`'s.
 */
const REOPEN_TIMEOUT_MS = 5000;

/**
 * How long an open may stay unanswered before the next request gives up on
 * it and opens afresh. A late open is worth keeping, but one the browser
 * dropped (a stalled WebKit) would otherwise be waited on until a reload.
 */
const ABANDON_OPEN_MS = 30_000;

/**
 * What an open does when it finds no database: creates what it needs, or
 * returns the error to refuse the open with
 */
type OnMissing = (request: IDBOpenDBRequest) => Error | undefined;

/** Create `storeName` in a database that did not exist: the backend's first open */
const createStore =
  (storeName: string): OnMissing =>
  (request) => {
    request.result.createObjectStore(storeName);
    return undefined;
  };

/**
 * Refuse a database that is gone after the backend opened it once: the
 * browser deleted it (site data cleared) under a filesystem whose tree is
 * still in memory, and recreating it would let lightning-fs save that whole
 * tree over files whose content is gone. Refused, writes fail and the next
 * page load starts from what the account holds.
 */
const refuseDeleted: OnMissing = (request) =>
  storageLostErrorFor("deleted")(
    `${request.result.name} was deleted while the page had it open`
  );

/** Open `dbName`, doing `onMissing` when it finds no database */
const openFilesDatabaseWith = (onMissing: OnMissing) => (dbName: string) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    let isSettled = false;
    const fail = (error: unknown) => {
      if (isSettled) return;
      isSettled = true;
      reject(error);
    };
    const request = openDatabase(dbName);
    request.onupgradeneeded = () => {
      const refusal = onMissing(request);
      if (!refusal) return;
      fail(refusal);
      request.transaction?.abort();
    };
    request.onsuccess = () => {
      // Opened after the open already failed: close it, so it cannot hold up
      // a later deletion or upgrade
      if (isSettled) return request.result.close();
      isSettled = true;
      resolve(request.result);
    };
    request.onerror = () =>
      fail(request.error ?? new Error(`Opening ${dbName} failed`));
    request.onblocked = () => fail(new Error(`Opening ${dbName} is blocked`));
  });

/**
 * Run one request in a transaction of its own and resolve with its result
 * once the transaction commits. An abort rejects with an `Error` even when
 * the browser gives none: WebKit aborts on a lost connection with `error`
 * null, which reached Sentry as "Error: null".
 */
const transactWith =
  <T>(makeRequest: MakeRequest<T>, mode: IDBTransactionMode) =>
  (db: IDBDatabase, storeName: string) =>
    new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const request = makeRequest(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () =>
        reject(
          transaction.error ??
            request.error ??
            namedError(
              "AbortError",
              `A transaction on ${db.name} was aborted with no error`
            )
        );
    });

/**
 * How long a request waits for a reopen. lightning-fs keeps a failed tree
 * load or save, and a failed wipe, and rethrows it on every later call until
 * a reload, so those wait as long as the open takes; a slow disk must not
 * turn a late open into a lost filesystem (Sentry SOLANA-PLAYGROUND-2T). A
 * failed file request fails only itself, so it waits `REOPEN_TIMEOUT_MS`,
 * which also keeps a stalled browser from holding it forever.
 */
type OpenWait = "limited" | "unlimited";

/** How long a request on `key` waits for a reopen: only file requests are limited */
const openWaitOf = (key: IDBValidKey): OpenWait =>
  key === SUPERBLOCK_KEY ? "unlimited" : "limited";

/** One request: what it does, in which mode, how long it waits for a reopen */
interface Step<T> {
  makeRequest: MakeRequest<T>;
  mode: IDBTransactionMode;
  wait: OpenWait;
}

/**
 * lightning-fs's own backend (idb-keyval) never notices the browser closing
 * its connection, so every request on it fails until lightning-fs goes idle
 * and closes it. But the tree save that going idle runs first fails too,
 * and lightning-fs keeps that failed deactivation and rethrows it on every
 * later call: the filesystem fails until a reload.
 *
 * This backend forgets a connection the browser closed, and runs a request
 * that failed for a lost connection once more on a fresh one, so that save
 * goes through. Requests for one key run in the order they were made, the
 * retry included, so a retried write never lands over a newer one. What
 * stays: a save that fails on both connections still leaves lightning-fs
 * failing until a reload.
 */
class ReopeningIdbBackend implements IdbBackend {
  private _connection?: Promise<Connection>;
  /** The open not answered yet, and when it started (`_abandon`) */
  private _pending?: { connection: Promise<Connection>; since: number };
  /**
   * What the first open learned: the database's identity marker, `undefined`
   * when there was none and no room to write one. Once it is set, no open
   * may create the database, and a reopen must find the same marker.
   */
  private _identity?: { marker?: unknown };
  /** `indexedDB.open` calls the browser has not answered yet (`isOpenPending`) */
  private _unansweredOpens = 0;
  /** The last request of each key, which the next request for it waits for */
  private readonly _tails = new Map<IDBValidKey, Promise<unknown>>();

  constructor(
    private readonly _dbName: string,
    private readonly _storeName: string
  ) {}

  isOpenPending() {
    return this._unansweredOpens > 0;
  }

  saveSuperblock(superblock: unknown) {
    return this._write(SUPERBLOCK_KEY, (store) =>
      store.put(superblock, SUPERBLOCK_KEY)
    );
  }

  loadSuperblock() {
    return this._read(SUPERBLOCK_KEY);
  }

  readFile(inode: number): Promise<Uint8Array | undefined> {
    return this._read(inode);
  }

  writeFile(inode: number, data: Uint8Array) {
    return this._write(inode, (store) => store.put(data, inode));
  }

  unlink(inode: number) {
    return this._write(inode, (store) => store.delete(inode));
  }

  /**
   * Clear the store, keeping the identity marker, which a reopen checks. Not
   * ordered against requests in flight: lightning-fs wipes before it loads
   * anything. Waits for the open however long it takes, as a tree request
   * does (`OpenWait`).
   */
  async wipe() {
    const marker = this._identity?.marker;
    if (marker === undefined) {
      await this._run({
        makeRequest: (store) => store.clear(),
        mode: "readwrite",
        wait: "unlimited",
      });
      return;
    }
    await this._run({
      makeRequest: (store) => {
        store.clear();
        return store.put(marker, MARKER_KEY);
      },
      mode: "readwrite",
      wait: "unlimited",
    });
  }

  /**
   * Close the connection once it is open. Not awaited: lightning-fs awaits
   * this as the last step of going idle, after its tree save, and an open the
   * browser has not answered yet would otherwise hold that step, and every
   * call after it, a second time.
   */
  async close() {
    const connection = this._connection;
    this._connection = undefined;
    if (!connection) return;
    connection.then(
      // Closing a connection the browser already closed does nothing
      ({ db }) => db.close(),
      (error: unknown) => {
        // A failed open leaves nothing to close; `_connect` logged its
        // error. Rejecting here would fail lightning-fs's deactivation, which
        // it then rethrows on every later call.
        log.debug(`nothing to close: opening ${this._dbName} had failed`, {
          context: { error: String(error) },
        });
      }
    );
  }

  private _read<T>(key: IDBValidKey) {
    return this._inOrder<T>(key, {
      makeRequest: (store) => store.get(key),
      mode: "readonly",
      wait: openWaitOf(key),
    });
  }

  private async _write<T>(key: IDBValidKey, makeRequest: MakeRequest<T>) {
    await this._inOrder(key, {
      makeRequest,
      mode: "readwrite",
      wait: openWaitOf(key),
    });
  }

  /** Run `step` on `key` after every earlier request for `key` has settled */
  private _inOrder<T>(key: IDBValidKey, step: Step<T>) {
    const previous = this._tails.get(key) ?? Promise.resolve();
    const task = () => this._run(step);
    // The earlier request's failure is its caller's; this one runs either way
    const run = previous.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined
    );
    this._tails.set(key, tail);
    void tail.then(() => {
      if (this._tails.get(key) === tail) this._tails.delete(key);
    });
    return run;
  }

  /**
   * Run `step`, and once more on a fresh connection when it failed for a
   * lost connection. A request's own failure (quota, a value that cannot be
   * stored) would fail again anywhere, a refused open would be refused
   * again, and an open that timed out is still pending for the next request,
   * so none is retried. A refusal of a database that is no longer the page's
   * tells the page (`noticeStorageLost`, which reports the first and shows
   * the notice again at most once a minute) before it rejects. So does a
   * full disk or quota, named `DatabaseFullError` with the browser's error as
   * its cause (HOO-3109).
   */
  private async _run<T>(step: Step<T>) {
    try {
      return await this._runOnce(step);
    } catch (error) {
      const failure = isStorageFull(error)
        ? withCause(
            storageLostErrorFor("full")(`No room left for ${this._dbName}`),
            error
          )
        : error;
      if (isStorageLost(failure)) noticeStorageLost(failure);
      throw failure;
    }
  }

  /** `_run` before the notice: the attempt, and its one retry */
  private async _runOnce<T>(step: Step<T>) {
    try {
      return await this._attempt(step);
    } catch (first) {
      if (!isConnectionLost(first)) throw first;
      log.warn(`retrying on a new connection to ${this._dbName}`, {
        context: {
          name: (first as { name?: unknown }).name,
          message: (first as { message?: unknown }).message,
        },
      });
      try {
        return await this._attempt(step);
      } catch (second) {
        throw withCause(second, first);
      }
    }
  }

  private async _attempt<T>({ makeRequest, mode, wait }: Step<T>) {
    const connection = this._connect();
    const { db, canWrite } = await this._waitFor(connection, wait);
    if (mode === "readwrite" && !canWrite) {
      throw storageLostErrorFor("unverified")(
        `${this._dbName} was reopened with no marker to tell it from a recreated one, so it is not written`
      );
    }
    try {
      return await transactWith(makeRequest, mode)(db, this._storeName);
    } catch (error) {
      // Only a lost connection is dropped: closing it on a request's own
      // failure would fail every other request still about to use it
      if (isConnectionLost(error)) {
        db.close();
        this._forget(connection);
      }
      throw error;
    }
  }

  /**
   * Open the database and check it is the one this backend first opened.
   * The first open records the marker, writing one into a database that has
   * none; a reopen refuses a database whose marker differs, which is one
   * another tab recreated after a deletion. When the first open had no room
   * for a marker (storage full), a reopen cannot tell, so it may read but
   * not write.
   */
  private async _open(): Promise<Connection> {
    const identity = this._identity;
    // Never time-limited here: a request that stops waiting leaves the open
    // to the requests after it (`limitOpenWith` in `_attempt`)
    const opening = identity
      ? openFilesDatabaseWith(refuseDeleted)(this._dbName)
      : openFilesDatabaseWith(createStore(this._storeName))(this._dbName);
    this._unansweredOpens += 1;
    const answered = () => {
      this._unansweredOpens -= 1;
    };
    opening.then(answered, answered);
    const db = await opening;
    try {
      if (!identity) {
        // The database the page loaded with is this backend's own, marked or not
        this._identity = { marker: await this._claimMarker(db) };
        return { db, canWrite: true };
      }
      const found = await transactWith(readMarker, "readonly")(
        db,
        this._storeName
      );
      if (identity.marker === undefined) return { db, canWrite: false };
      if (found !== identity.marker) {
        throw storageLostErrorFor("replaced")(
          `${this._dbName} was deleted and recreated while the page had it open`
        );
      }
      return { db, canWrite: true };
    } catch (error) {
      db.close();
      throw error;
    }
  }

  /**
   * The database's marker, written first when there is none. Full storage
   * must not cost the reads of what is already saved, so a marker that
   * cannot be written is logged and the marker read instead, `undefined`
   * when there is none.
   */
  private async _claimMarker(db: IDBDatabase) {
    const candidate = uuid();
    try {
      const found = await transactWith(claimMarker(candidate), "readwrite")(
        db,
        this._storeName
      );
      return found ?? candidate;
    } catch (error) {
      log.warn(`no marker written to ${this._dbName}; reading without one`, {
        context: {
          name: (error as { name?: unknown }).name,
          message: (error as { message?: unknown }).message,
        },
      });
      return transactWith(readMarker, "readonly")(db, this._storeName);
    }
  }

  /**
   * `connection`, as long as `wait` allows. The first open always waits
   * however long it takes: it loads the tree. On a reopen, a file request
   * fails after `REOPEN_TIMEOUT_MS`, leaving the open to the requests after
   * it. A request on the tree logs that it is still waiting after
   * `REOPEN_TIMEOUT_MS`, and after `ABANDON_OPEN_MS` gives up on that open and
   * waits for a fresh one: lightning-fs sends no other request while its
   * tree load is pending, so nothing else would ever open again.
   */
  private _waitFor(
    connection: Promise<Connection>,
    wait: OpenWait
  ): Promise<Connection> {
    if (this._identity === undefined) return connection;
    if (wait === "limited") {
      return limitOpenWith(REOPEN_TIMEOUT_MS)(
        `Opening ${this._dbName} timed out`
      )(connection);
    }
    return new Promise<Connection>((resolve, reject) => {
      const slow = setTimeout(
        () =>
          log.warn(
            `still waiting for ${this._dbName} to open after ${REOPEN_TIMEOUT_MS} ms`
          ),
        REOPEN_TIMEOUT_MS
      );
      // Once abandoned, the old open's late answer is a closed connection
      // (`_abandon` closes it) and must not settle this request
      let isAbandoned = false;
      const abandon = setTimeout(() => {
        isAbandoned = true;
        this._abandon(connection);
        this._waitFor(this._connect(), wait).then(resolve, reject);
      }, ABANDON_OPEN_MS);
      const done = () => {
        clearTimeout(slow);
        clearTimeout(abandon);
      };
      connection.then(
        (value) => {
          if (isAbandoned) return;
          done();
          resolve(value);
        },
        (error: unknown) => {
          if (isAbandoned) return;
          done();
          reject(error);
        }
      );
    });
  }

  private _connect() {
    const pending = this._pending;
    if (
      pending &&
      pending.connection === this._connection &&
      Date.now() - pending.since >= ABANDON_OPEN_MS
    ) {
      this._abandon(pending.connection);
    }
    if (this._connection) return this._connection;

    const connection = this._open();
    this._connection = connection;
    this._pending = { connection, since: Date.now() };
    const settle = () => {
      if (this._pending?.connection === connection) this._pending = undefined;
    };
    connection.then(
      ({ db }) => {
        settle();
        db.addEventListener("close", () => this._forget(connection));
        // Let a deletion or an upgrade elsewhere through instead of blocking it
        db.addEventListener("versionchange", () => {
          db.close();
          this._forget(connection);
        });
      },
      (error: unknown) => {
        settle();
        // Logged here as well as rejected: a request that stopped waiting
        // (`limitOpenWith`) never hears of a failure that comes later
        log.warn(`opening ${this._dbName} failed`, {
          context: {
            name: (error as { name?: unknown }).name,
            message: (error as { message?: unknown }).message,
          },
        });
        this._forget(connection);
      }
    );
    return connection;
  }

  /**
   * Give up on an open the browser has not answered in `ABANDON_OPEN_MS`, so
   * the next request opens afresh. Should it answer after all, it is closed:
   * a request still waiting on it then fails for a lost connection and runs
   * once more on the fresh one (`_run`).
   */
  private _abandon(connection: Promise<Connection>) {
    if (this._pending?.connection !== connection) return;
    log.warn(
      `opening ${this._dbName} did not answer in ${ABANDON_OPEN_MS} ms; opening again`
    );
    this._forget(connection);
    this._pending = undefined;
    connection.then(
      ({ db }) => db.close(),
      // `_connect` logged the failure; there is nothing to close
      () => undefined
    );
  }

  private _forget(connection: Promise<Connection>) {
    if (this._connection === connection) this._connection = undefined;
  }
}

/**
 * The files kept in this page's memory, for a browser that refuses
 * IndexedDB. Values are cloned in and out, as IndexedDB does: lightning-fs
 * goes on changing the tree it saved.
 */
class MemoryBackend implements IdbBackend {
  private readonly _values = new Map<IDBValidKey, unknown>();

  async saveSuperblock(superblock: unknown) {
    this._put(SUPERBLOCK_KEY, superblock);
  }

  async loadSuperblock() {
    return this._get(SUPERBLOCK_KEY);
  }

  async readFile(inode: number) {
    return this._get(inode) as Uint8Array | undefined;
  }

  async writeFile(inode: number, data: Uint8Array) {
    this._put(inode, data);
  }

  async unlink(inode: number) {
    this._values.delete(inode);
  }

  async wipe() {
    this._values.clear();
  }

  async close() {}

  isOpenPending() {
    return false;
  }

  private _put(key: IDBValidKey, value: unknown) {
    this._values.set(key, structuredClone(value));
  }

  private _get(key: IDBValidKey) {
    const value = this._values.get(key);
    return value === undefined ? undefined : structuredClone(value);
  }
}

/**
 * `primary`, until the browser refuses it the database outright
 * (`isOpenRefused`) or has no room to open it (`DatabaseFullError`) before
 * any request through it succeeded: then the files are kept in memory for
 * the rest of the page's life, so the page still works, and nothing is saved
 * past a reload. `primary` told the user of a full disk (`noticeStorageLost`),
 * whose saved files stay on it, unread. Of a refusal only the console says
 * so, here and once at startup (`index.tsx`, since a browser that blocks
 * IndexedDB this way blocks `localStorage` too); telling the user on screen
 * is a separate change.
 *
 * Once a request through the database has succeeded, a refusal never moves
 * to memory: the files are on disk, and memory would start from none of them.
 */
class FallingBackIdbBackend implements IdbBackend {
  private _memory?: MemoryBackend;
  /** Whether a request through `primary` has succeeded, so its files are on disk */
  private _hasServed = false;

  constructor(
    private readonly _primary: IdbBackend,
    private readonly _dbName: string
  ) {}

  saveSuperblock(superblock: unknown) {
    return this._run((backend) => backend.saveSuperblock(superblock));
  }

  loadSuperblock() {
    return this._run((backend) => backend.loadSuperblock());
  }

  readFile(inode: number) {
    return this._run((backend) => backend.readFile(inode));
  }

  writeFile(inode: number, data: Uint8Array) {
    return this._run((backend) => backend.writeFile(inode, data));
  }

  unlink(inode: number) {
    return this._run((backend) => backend.unlink(inode));
  }

  wipe() {
    return this._run((backend) => backend.wipe());
  }

  close() {
    return (this._memory ?? this._primary).close();
  }

  isOpenPending() {
    return (this._memory ?? this._primary).isOpenPending();
  }

  private async _run<T>(request: (backend: IdbBackend) => Promise<T>) {
    if (this._memory) return request(this._memory);
    try {
      const result = await request(this._primary);
      this._hasServed = true;
      return result;
    } catch (error) {
      const isUnusable =
        isOpenRefused(error) || storageLostCauseOf(error) === "full";
      if (this._hasServed || !isUnusable) throw error;
      return request(this._inMemory());
    }
  }

  private _inMemory() {
    if (!this._memory) {
      log.warn(
        `the browser gives no usable IndexedDB; ${this._dbName} is kept in memory and is lost on reload`
      );
      this._memory = new MemoryBackend();
    }
    return this._memory;
  }
}

/**
 * The backend for the object store `storeName` of the database `dbName`,
 * kept in memory where the browser refuses IndexedDB (`FallingBackIdbBackend`)
 */
export const idbBackend = (dbName: string, storeName: string): IdbBackend =>
  new FallingBackIdbBackend(new ReopeningIdbBackend(dbName, storeName), dbName);
