/**
 * A browser that blocks site data throws a SecurityError on the first read of
 * `window.localStorage` or `window.sessionStorage` (HOO-3213, Sentry
 * SOLANA-PLAYGROUND-4X). Dozens of modules read them at startup, so one
 * unguarded read left the page blank.
 */

type StorageName = "localStorage" | "sessionStorage";

const STORAGE_NAMES: readonly StorageName[] = [
  "localStorage",
  "sessionStorage",
];

/**
 * What an install did: the storages it replaced, and the blocked ones it
 * could not. `denied` names those that threw a SecurityError, which is how
 * a browser that blocks site data refuses them; another throw (Firefox's
 * corrupted storage file) blocks that storage alone.
 */
type StorageFallback = {
  replaced: StorageName[];
  unreplaced: StorageName[];
  denied: StorageName[];
};

/** What a refused write throws: the error the blocked storage threw on access */
const refusal = () =>
  new DOMException(
    "The browser blocks site data, so this page cannot store anything.",
    "SecurityError"
  );

/**
 * What a blocked storage stands in for: empty, and refusing every write the
 * way the blocked one did. Reads find nothing, so a reader runs on its
 * defaults; a write still throws, so a writer that tells the user a choice or
 * a wallet was not saved keeps telling them. A store that accepted writes
 * would make those writers report a save that is lost on reload.
 */
class RefusingStorage implements Storage {
  readonly length = 0;

  key() {
    // eslint-disable-next-line unicorn/no-null -- `Storage` answers a missing key with null
    return null;
  }

  getItem() {
    // eslint-disable-next-line unicorn/no-null -- `Storage` answers a missing item with null
    return null;
  }

  setItem(): never {
    throw refusal();
  }

  // Removing from a storage that holds nothing leaves it as it was
  removeItem() {}

  clear() {}

  [name: string]: unknown;
}

/**
 * What reading the storage off the window throws, as it does where site data
 * is blocked; `undefined` when the read works
 */
const readFailureOf = (target: Window, name: StorageName): unknown => {
  try {
    void target[name];
    return undefined;
  } catch (error) {
    // The throw is the answer; `installStorageFallback` reports what it replaced
    return error ?? new Error(`Reading ${name} failed`);
  }
};

/**
 * Puts a refusing storage in place of every storage that throws when read,
 * so the code that reads `localStorage` at startup runs on its defaults
 * instead of throwing. A storage that cannot be redefined keeps throwing, as
 * it did before, and is returned as unreplaced.
 */
const installStorageFallback = (target: Window): StorageFallback => {
  const fallback: StorageFallback = {
    replaced: [],
    unreplaced: [],
    denied: [],
  };
  for (const name of STORAGE_NAMES) {
    const failure = readFailureOf(target, name);
    if (failure === undefined) continue;
    if ((failure as { name?: unknown }).name === "SecurityError") {
      fallback.denied.push(name);
    }
    try {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        value: new RefusingStorage(),
      });
      fallback.replaced.push(name);
    } catch {
      // Non-configurable: the caller logs it, and the per-module guards still apply
      fallback.unreplaced.push(name);
    }
  }
  return fallback;
};

/**
 * Whether a storage write threw because the storage refuses writes: blocked
 * site data (this module's stand-in throws the same error) or a full quota.
 * Such a write is expected to fail on some browsers; any other throw is a bug.
 */
export const isRefusedWrite = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === "SecurityError" || error.name === "QuotaExceededError");

/**
 * Installed as this module is imported. `index.tsx` imports it first, and it
 * imports nothing itself, so no module that reads storage while it is
 * imported can run before it.
 */
export const storageFallback: StorageFallback =
  // A worker or a Node test imports it too, through the writers that use
  // `isRefusedWrite`, and has no window to guard
  typeof window === "undefined"
    ? { replaced: [], unreplaced: [], denied: [] }
    : installStorageFallback(window);

/**
 * Whether the browser blocks this site's data, read from a storage that
 * threw a SecurityError when read: the browsers refuse `localStorage` that
 * way only when they block the site's data (or the page is sandboxed). Any
 * other throw is a fault of that storage, and says nothing of IndexedDB.
 * Chrome then refuses the rest of site storage too, each in its own way
 * (HOO-3243): `indexedDB.open` fails late with "The user denied permission
 * to access the database", and a Web Lock request rejects with "The request
 * was denied". Code that would wait on either asks this first.
 */
export const isSiteDataBlocked = () => storageFallback.denied.length > 0;

if (import.meta.vitest) {
  const { describe, it, expect, afterEach } = import.meta.vitest;

  describe("shared/lib/storage-fallback", () => {
    const denied = () => {
      throw new DOMException(
        "Failed to read the 'localStorage' property from 'Window': Access is denied for this document.",
        "SecurityError"
      );
    };

    /** A window whose named storages throw on access, like Chrome with site data blocked */
    const blockedWindow = (names: readonly StorageName[]) => {
      const target = {} as Window;
      for (const name of STORAGE_NAMES) {
        Object.defineProperty(
          target,
          name,
          names.includes(name)
            ? { configurable: true, get: denied }
            : { configurable: true, value: window[name] }
        );
      }
      return target;
    };

    afterEach(() => {
      window.localStorage.clear();
      window.sessionStorage.clear();
    });

    it("replaces a storage that throws on access with an empty one", () => {
      const target = blockedWindow(["localStorage", "sessionStorage"]);

      expect(installStorageFallback(target)).toEqual({
        replaced: ["localStorage", "sessionStorage"],
        unreplaced: [],
        denied: ["localStorage", "sessionStorage"],
      });

      expect(target.localStorage.getItem("theme")).toBeNull();
      expect(target.localStorage.length).toBe(0);
      expect(target.localStorage.key(0)).toBeNull();
      expect(target.sessionStorage.getItem("theme")).toBeNull();
    });

    it("refuses a write with a SecurityError, as the blocked storage did", () => {
      const target = blockedWindow(["localStorage"]);
      installStorageFallback(target);

      expect(() => target.localStorage.setItem("theme", "dark")).toThrow(
        expect.objectContaining({ name: "SecurityError" })
      );
      expect(target.localStorage.getItem("theme")).toBeNull();
    });

    it("tells a refused write from any other error", () => {
      const target = blockedWindow(["localStorage"]);
      installStorageFallback(target);
      let refused: unknown;
      try {
        target.localStorage.setItem("theme", "dark");
      } catch (error) {
        refused = error;
      }

      expect(isRefusedWrite(refused)).toBe(true);
      expect(
        isRefusedWrite(new DOMException("full", "QuotaExceededError"))
      ).toBe(true);
      expect(isRefusedWrite(new TypeError("cyclic"))).toBe(false);
    });

    it("removes and clears without throwing, since it holds nothing", () => {
      const target = blockedWindow(["localStorage"]);
      installStorageFallback(target);

      expect(() => target.localStorage.removeItem("theme")).not.toThrow();
      expect(() => target.localStorage.clear()).not.toThrow();
    });

    it("leaves a working storage as it is", () => {
      const target = blockedWindow(["sessionStorage"]);
      const local = target.localStorage;

      expect(installStorageFallback(target)).toEqual({
        replaced: ["sessionStorage"],
        unreplaced: [],
        denied: ["sessionStorage"],
      });
      expect(target.localStorage).toBe(local);
    });

    it("replaces nothing where both storages work", () => {
      expect(installStorageFallback(blockedWindow([]))).toEqual({
        replaced: [],
        unreplaced: [],
        denied: [],
      });
    });

    it("returns a blocked storage it cannot redefine as unreplaced", () => {
      const target = {} as Window;
      Object.defineProperty(target, "localStorage", {
        configurable: false,
        get: denied,
      });
      Object.defineProperty(target, "sessionStorage", {
        configurable: true,
        value: window.sessionStorage,
      });

      expect(installStorageFallback(target)).toEqual({
        replaced: [],
        unreplaced: ["localStorage"],
        denied: ["localStorage"],
      });
      expect(() => target.localStorage).toThrow(DOMException);
    });

    it("reads site data as blocked only where a storage was denied", () => {
      const was = {
        replaced: storageFallback.replaced,
        unreplaced: storageFallback.unreplaced,
        denied: storageFallback.denied,
      };
      try {
        Object.assign(storageFallback, {
          replaced: ["localStorage"],
          unreplaced: ["sessionStorage"],
          denied: [],
        });
        expect(isSiteDataBlocked()).toBe(false);
        storageFallback.denied = ["sessionStorage"];
        expect(isSiteDataBlocked()).toBe(true);
      } finally {
        Object.assign(storageFallback, was);
      }
    });

    it("replaces a storage that fails to read for another reason, without calling site data denied", () => {
      const target = {} as Window;
      Object.defineProperty(target, "localStorage", {
        configurable: true,
        get: () => {
          // Firefox, over a corrupted storage file
          throw Object.assign(new Error("corrupted"), {
            name: "NS_ERROR_FILE_CORRUPTED",
          });
        },
      });
      Object.defineProperty(target, "sessionStorage", {
        configurable: true,
        value: window.sessionStorage,
      });

      expect(installStorageFallback(target)).toEqual({
        replaced: ["localStorage"],
        unreplaced: [],
        denied: [],
      });
    });
  });
}
