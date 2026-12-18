/**
 * A browser that blocks site data throws a SecurityError on the first read of
 * `window.localStorage` or `window.sessionStorage` (HOO-3213, Sentry
 * SOLANA-PLAYGROUND-4X). Dozens of modules read them at startup, so one
 * unguarded read left the page blank.
 */

/** The storages this guard stands in for */
export type StorageName = "localStorage" | "sessionStorage";

const STORAGE_NAMES: readonly StorageName[] = [
  "localStorage",
  "sessionStorage",
];

/**
 * A `Storage` that lives as long as the page: what a blocked storage stands
 * in for. Values are strings, as the browser's storage coerces them.
 */
class MemoryStorage implements Storage {
  private readonly _items = new Map<string, string>();

  get length() {
    return this._items.size;
  }

  key(index: number) {
    // eslint-disable-next-line unicorn/no-null -- `Storage` answers a missing key with null
    return Array.from(this._items.keys())[index] ?? null;
  }

  getItem(key: string) {
    // eslint-disable-next-line unicorn/no-null -- `Storage` answers a missing item with null
    return this._items.get(String(key)) ?? null;
  }

  setItem(key: string, value: string) {
    this._items.set(String(key), String(value));
  }

  removeItem(key: string) {
    this._items.delete(String(key));
  }

  clear() {
    this._items.clear();
  }

  [name: string]: unknown;
}

/** Whether reading the storage off the window throws, as it does where site data is blocked */
const isBlocked = (target: Window, name: StorageName) => {
  try {
    void target[name];
    return false;
  } catch {
    // The throw is the answer; `installStorageFallback` reports what it replaced
    return true;
  }
};

/** What an install did: the storages it replaced, and the blocked ones it could not */
export type StorageFallback = {
  replaced: StorageName[];
  unreplaced: StorageName[];
};

/**
 * Puts an in-memory storage in place of every storage that throws when read,
 * so the code that reads `localStorage` at startup runs on its defaults
 * instead of throwing. A storage that reads but refuses writes (a full
 * quota) is left alone: its writers catch that. A storage that cannot be
 * redefined keeps throwing, as it did before, and is returned as unreplaced.
 */
export const installStorageFallback = (target: Window): StorageFallback => {
  const fallback: StorageFallback = { replaced: [], unreplaced: [] };
  for (const name of STORAGE_NAMES) {
    if (!isBlocked(target, name)) continue;
    try {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        value: new MemoryStorage(),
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
 * Installed as this module is imported. `index.tsx` imports it first, and it
 * imports nothing itself, so no module that reads storage while it is
 * imported can run before it.
 */
export const storageFallback = installStorageFallback(window);

if (import.meta.vitest) {
  const { describe, it, expect, afterEach } = import.meta.vitest;

  describe("shared/lib/blocked-storage", () => {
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

    it("replaces a storage that throws on access with one that keeps values in memory", () => {
      const target = blockedWindow(["localStorage", "sessionStorage"]);

      expect(installStorageFallback(target)).toEqual({
        replaced: ["localStorage", "sessionStorage"],
        unreplaced: [],
      });

      target.localStorage.setItem("theme", "dark");
      expect(target.localStorage.getItem("theme")).toBe("dark");
      expect(target.sessionStorage.getItem("theme")).toBeNull();
    });

    it("leaves a working storage as it is", () => {
      const target = blockedWindow(["sessionStorage"]);
      const local = target.localStorage;

      expect(installStorageFallback(target)).toEqual({
        replaced: ["sessionStorage"],
        unreplaced: [],
      });
      expect(target.localStorage).toBe(local);
    });

    it("keeps the Storage interface: length, key, removeItem and clear", () => {
      const target = blockedWindow(["localStorage"]);
      installStorageFallback(target);
      const storage = target.localStorage;

      storage.setItem("a", "1");
      storage.setItem("b", 2 as unknown as string);
      expect(storage.length).toBe(2);
      expect(storage.getItem("b")).toBe("2");
      expect([storage.key(0), storage.key(1)].sort()).toEqual(["a", "b"]);
      expect(storage.key(2)).toBeNull();

      storage.removeItem("a");
      expect(storage.getItem("a")).toBeNull();
      storage.clear();
      expect(storage.length).toBe(0);
    });

    it("replaces nothing where both storages work", () => {
      expect(installStorageFallback(blockedWindow([]))).toEqual({
        replaced: [],
        unreplaced: [],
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
      });
      expect(() => target.localStorage).toThrow(DOMException);
    });
  });
}
