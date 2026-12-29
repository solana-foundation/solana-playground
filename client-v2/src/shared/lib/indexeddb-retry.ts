import { isSiteDataBlocked } from "./storage-fallback";

/**
 * Failures that mean the connection is gone rather than the request being
 * wrong: the browser closed it (`InvalidStateError`), aborted its
 * transactions with it (`AbortError`, `TransactionInactiveError`), or
 * cleared site data under it (Safari's `UnknownError`, "Database deleted by
 * request of the user"). A fresh connection may succeed where this one
 * failed. A quota, clone or key error would fail again on any connection;
 * Chrome's no-space `UnknownError` reads as lost, so it is retried once.
 */
const CONNECTION_LOST = new Set([
  "InvalidStateError",
  "TransactionInactiveError",
  "UnknownError",
  "AbortError",
]);

/** Whether `error` means the IndexedDB connection is gone, so a retry on a new one may succeed */
export const isConnectionLost = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  CONNECTION_LOST.has((error as { name?: unknown }).name as string);

/**
 * `error`, carrying `cause` unless it has one already, so a report of a
 * retry's failure still shows what the first attempt failed with. The error
 * keeps its own name, which is what error tracking groups by.
 */
export const withCause = (error: unknown, cause: unknown) => {
  if (typeof error === "object" && error !== null && !("cause" in error)) {
    Object.assign(error, { cause });
  }
  return error;
};

/** An `Error` named `name`, for a failure the browser reported with none */
export const namedError = (name: string, message: string) =>
  Object.assign(new Error(message), { name });

/**
 * Why the files backend (`utils/explorer/idb-backend`) refuses a database
 * that is no longer the one the page loaded, or fails a request on it: it was
 * deleted under the page (`deleted`), another tab created it afresh
 * (`replaced`), a reopen has no marker to tell it from one recreated, because
 * the first open had no room to write one (`unverified`), or the disk or the
 * browser's quota is full (`full`)
 */
export type StorageLostCause = "deleted" | "replaced" | "unverified" | "full";

/** The error name of each cause, which error tracking groups by */
const STORAGE_LOST_NAMES: Readonly<Record<StorageLostCause, string>> = {
  deleted: "DatabaseDeletedError",
  replaced: "DatabaseReplacedError",
  unverified: "DatabaseUnverifiedError",
  full: "DatabaseFullError",
};

/** The error the files backend refuses a database with for `cause` */
export const storageLostErrorFor =
  (cause: StorageLostCause) => (message: string) =>
    namedError(STORAGE_LOST_NAMES[cause], message);

/** Which refusal `error` is (`storageLostErrorFor`), or `undefined` for any other error */
export const storageLostCauseOf = (
  error: unknown
): StorageLostCause | undefined => {
  if (typeof error !== "object" || error === null) return undefined;
  const { name } = error as { name?: unknown };
  return (Object.keys(STORAGE_LOST_NAMES) as StorageLostCause[]).find(
    (cause) => STORAGE_LOST_NAMES[cause] === name
  );
};

/**
 * Whether `error` is the files backend refusing a database that is no longer
 * the page's, or that it cannot tell from one recreated, or having no room
 * left. Until a reload no write is saved (`unverified` still reads, and on
 * `full` the files move to memory where they can), so the page reports the
 * first failure once and keeps the user told (`shared/lib/storage-lost`), and
 * the logger reports no other copy
 */
export const isStorageLost = (error: unknown) =>
  storageLostCauseOf(error) !== undefined;

/** What Chrome's `UnknownError` says when the disk, not the request, is at fault */
const NO_SPACE_MESSAGE = /FILE_ERROR_NO_SPACE|full disk/i;

const isFullFailure = (error: unknown) => {
  if (typeof error !== "object" || error === null) return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return (
    name === "QuotaExceededError" ||
    (name === "UnknownError" &&
      typeof message === "string" &&
      NO_SPACE_MESSAGE.test(message))
  );
};

/** How many causes deep `isStorageFull` looks: a retry's, then an upgrade's */
const MAX_CAUSES = 4;

/**
 * Whether `error`, or anything that caused it, is the browser having no room left to
 * store anything (HOO-3109): a `QuotaExceededError` from an open or a write,
 * or Chrome closing the connection for `FILE_ERROR_NO_SPACE`, after which a
 * retry can fail with an error that no longer names the disk (`withCause`).
 * The visitor's machine, not a defect.
 */
export const isStorageFull = (error: unknown) => {
  let current = error;
  for (let depth = 0; depth <= MAX_CAUSES; depth += 1) {
    if (isFullFailure(current)) return true;
    current = (current as { cause?: unknown } | null | undefined)?.cause;
  }
  return false;
};

/** The name an IndexedDB open that answered too late for its caller rejects with */
const OPEN_TIMEOUT = "DatabaseOpenTimeoutError";

/**
 * The error a caller gets when the browser took too long to open a database.
 * The browser's environment (a busy disk, a stalled WebKit), not a defect:
 * callers log it rather than report it.
 */
export const openTimedOut = (message: string) =>
  namedError(OPEN_TIMEOUT, message);

/** Whether `error` is an IndexedDB open that took too long (`openTimedOut`) */
export const isOpenTimeout = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === OPEN_TIMEOUT;

/** The name an IndexedDB open the browser refused outright rejects with */
const OPEN_REFUSED = "DatabaseOpenRefusedError";

/**
 * The error an open the browser refused rejects with, carrying the browser's
 * own error as its cause
 */
export const openRefused = (name: string, cause: unknown) =>
  withCause(
    namedError(OPEN_REFUSED, `The browser refuses to open ${name}`),
    cause
  );

/**
 * What `open` returns, throwing `DatabaseOpenRefusedError` where the browser
 * refuses the page IndexedDB (HOO-3243). Chrome with site data blocked does
 * not refuse at the call: the open fails later, as an `UnknownError` that
 * reads like any other, so a page whose site data is blocked
 * (`isSiteDataBlocked`) does not open at all. A browser that refuses at the
 * call throws a SecurityError, named here with it as the cause. Named at the
 * open, so no other error reads as a refusal (`isOpenRefused`).
 */
const namingRefusalFor =
  (name: string) =>
  (open: () => IDBOpenDBRequest): IDBOpenDBRequest => {
    if (isSiteDataBlocked()) {
      throw openRefused(name, new Error("The browser blocks site data"));
    }
    try {
      return open();
    } catch (error) {
      if ((error as { name?: unknown } | undefined)?.name !== "SecurityError") {
        throw error;
      }
      throw openRefused(name, error);
    }
  };

/** `indexedDB.open(name)`, an outright refusal named (`namingRefusalFor`) */
export const openDatabase = (name: string) =>
  namingRefusalFor(name)(() => indexedDB.open(name));

/** `indexedDB.open(name, version)`, an outright refusal named (`namingRefusalFor`) */
export const openDatabaseWith = (version: number) => (name: string) =>
  namingRefusalFor(name)(() => indexedDB.open(name, version));

/**
 * Whether `error` is an open the browser refused (`openDatabase`). A browser
 * setting, not a defect: callers log it rather than report it.
 */
export const isOpenRefused = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === OPEN_REFUSED;

/**
 * `opening`, or `openTimedOut(message)` once the caller has waited `ms`.
 * Only the caller stops waiting: the open goes on, so its owner can keep it
 * for the next caller rather than close a connection that answered late.
 */
export const limitOpenWith =
  (ms: number) =>
  (message: string) =>
  <T>(opening: Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(openTimedOut(message)), ms);
      opening.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        }
      );
    });

if (import.meta.vitest) {
  const { describe, it, expect, vi, afterEach, beforeAll } = import.meta.vitest;

  describe("shared/lib/indexeddb-retry", () => {
    let storageFallback: typeof import("./storage-fallback").storageFallback;

    beforeAll(async () => {
      ({ storageFallback } = await import("./storage-fallback"));
    });

    it("reads a closed, aborted or cleared connection as lost", () => {
      for (const name of [
        "InvalidStateError",
        "TransactionInactiveError",
        "UnknownError",
        "AbortError",
      ]) {
        expect(isConnectionLost(namedError(name, "x"))).toBe(true);
      }
    });

    it("reads a request's own failure, or no error at all, as not lost", () => {
      expect(isConnectionLost(namedError("QuotaExceededError", "x"))).toBe(
        false
      );
      expect(isConnectionLost(namedError("DataCloneError", "x"))).toBe(false);
      expect(isConnectionLost(new Error("x"))).toBe(false);
      expect(isConnectionLost(undefined)).toBe(false);
    });

    it("reads a quota, no space on the disk, or either as the cause, as full", () => {
      const noSpace = namedError(
        "UnknownError",
        "Connection is closing because of: IO error: FILE_ERROR_NO_SPACE"
      );
      expect(isStorageFull(namedError("QuotaExceededError", ""))).toBe(true);
      expect(isStorageFull(noSpace)).toBe(true);
      expect(
        isStorageFull(withCause(namedError("UnknownError", "x"), noSpace))
      ).toBe(true);
      // A failed upgrade, then a retry that failed another way
      const upgrade = withCause(namedError("AbortError", "x"), noSpace);
      expect(
        isStorageFull(withCause(namedError("UnknownError", "x"), upgrade))
      ).toBe(true);
    });

    it("reads no other failure as full, whatever its message says", () => {
      expect(isStorageFull(namedError("UnknownError", "Internal error"))).toBe(
        false
      );
      expect(isStorageFull(new Error("full disk"))).toBe(false);
      expect(isStorageFull(undefined)).toBe(false);
    });

    it("tells an open that took too long from any other failure", () => {
      expect(isOpenTimeout(openTimedOut("Opening x timed out"))).toBe(true);
      expect(isOpenTimeout(new Error("Opening x timed out"))).toBe(false);
      expect(isOpenTimeout(namedError("AbortError", "x"))).toBe(false);
      expect(isOpenTimeout(undefined)).toBe(false);
    });

    it("rejects a caller that waited too long, and leaves the open to finish", async () => {
      vi.useFakeTimers();
      let answer: (value: string) => void = () => undefined;
      const opening = new Promise<string>((resolve) => (answer = resolve));

      const waited = limitOpenWith(5000)("Opening x timed out")(opening);
      const outcome = waited.then(
        () => "resolved",
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(5000);
      vi.useRealTimers();
      answer("db");

      expect(await outcome).toMatchObject({
        name: "DatabaseOpenTimeoutError",
        message: "Opening x timed out",
      });
      expect(await opening).toBe("db");
    });

    it("attaches the first failure as the cause, keeping the error's name", () => {
      const first = new Error("first");

      const second = withCause(
        namedError("InvalidStateError", "second"),
        first
      );

      expect(second).toMatchObject({ name: "InvalidStateError", cause: first });
    });

    it("keeps a cause the error already has", () => {
      const own = new Error("own");
      const error = new Error("second", { cause: own });

      expect(withCause(error, new Error("first"))).toHaveProperty("cause", own);
    });

    describe("openDatabase", () => {
      afterEach(() => {
        vi.unstubAllGlobals();
      });

      const throwingOpen = (error: unknown) => ({
        open: () => {
          throw error;
        },
      });

      it("names an open the browser refuses, keeping its error as the cause", () => {
        const denied = new DOMException("denied", "SecurityError");
        vi.stubGlobal("indexedDB", throwingOpen(denied));

        let thrown: unknown;
        try {
          openDatabase("files");
        } catch (error) {
          thrown = error;
        }

        expect(isOpenRefused(thrown)).toBe(true);
        expect(thrown).toHaveProperty("cause", denied);
      });

      it("refuses without opening where the browser blocks site data", async () => {
        const open = vi.fn();
        vi.stubGlobal("indexedDB", { open });
        storageFallback.denied.push("localStorage");
        try {
          expect(() => openDatabase("files")).toThrow(
            expect.objectContaining({ name: "DatabaseOpenRefusedError" })
          );
          expect(() => openDatabaseWith(1)("wallet")).toThrow(
            expect.objectContaining({ name: "DatabaseOpenRefusedError" })
          );
          expect(open).not.toHaveBeenCalled();
        } finally {
          storageFallback.denied.length = 0;
        }
      });

      it("throws any other error from the open as it is", () => {
        const other = new TypeError("bad version");
        vi.stubGlobal("indexedDB", throwingOpen(other));

        expect(() => openDatabaseWith(0)("files")).toThrow(other);
      });

      it("reads only its own error as refused, not every SecurityError", () => {
        expect(isOpenRefused(new DOMException("x", "SecurityError"))).toBe(
          false
        );
        expect(isOpenRefused(new Error("x"))).toBe(false);
        expect(isOpenRefused(undefined)).toBe(false);
      });
    });
  });
}
