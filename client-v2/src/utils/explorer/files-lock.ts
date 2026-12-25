import DefaultBackend, {
  type FilesMutex,
} from "@isomorphic-git/lightning-fs/src/DefaultBackend";

import { isStorageLost } from "@/shared/lib/indexeddb-retry";
import { createLogger } from "@/shared/lib/logger";
import { isSiteDataBlocked } from "@/shared/lib/storage-fallback";
import { noticeStorageLost } from "@/shared/lib/storage-lost";

const log = createLogger("explorer:files-lock");

/** The name the files are kept under, lightning-fs's and its lock's */
export const FILES_DB_NAME = "solana-playground";

/** The Web Lock lightning-fs takes for `FILES_DB_NAME` */
const FILES_LOCK_NAME = `${FILES_DB_NAME}_lock`;

/** How long `isFilesLockHeldElsewhere` waits for the browser's answer */
export const LOCK_QUERY_TIMEOUT_MS = 1000;

/** The backend this page made, whose hold on the lock is this tab's */
let own: DefaultBackend | undefined;

/**
 * lightning-fs's backend, freeing its cross-tab lock when activating or going
 * idle fails.
 *
 * Only an active backend may touch the files, so one tab at a time holds the
 * Web Lock `<name>_lock`, and another tab's activation waits for it, for up
 * to 10 minutes before it fails as "Mutex timeout". Going idle saves the
 * tree first and releases the lock after, so a save that rejects (the
 * browser closed IndexedDB under the page) left the lock held until the tab
 * closed, and every other tab hung at the start meanwhile. Activating has
 * the same gap between taking the lock and loading the tree.
 *
 * The failure is still raised, and lightning-fs keeps it: every later call
 * through the file system rejects. A backend that gave the lock up also
 * refuses to save its tree, which the debounced save and `flush` reach
 * without activating, so its stale tree never overwrites what another tab
 * saved meanwhile.
 *
 * The page makes one; `isFilesLockHeldElsewhere` reads this tab's hold from it.
 */
export const filesBackend = () => {
  const backend = new DefaultBackend();
  const init = backend.init.bind(backend);
  backend.init = async (...args) => {
    await init(...args);
    // The browser refuses Web Locks with site data blocked, and lightning-fs
    // would wait on the refused request for 10 minutes. The files are then
    // this tab's own, in memory (`idb-backend`), so no other tab shares them.
    if (isSiteDataBlocked()) backend._mutex = tabMutex();
  };
  /** Why this backend gave the lock up; set once it has */
  let givenUpFor: { error: unknown } | undefined;
  const giveUp = async (error: unknown) => {
    givenUpFor ??= { error };
    await releaseLock(backend, error);
    throw error;
  };

  const activate = backend.activate.bind(backend);
  backend.activate = () => activate().catch(giveUp);
  const deactivate = backend.deactivate.bind(backend);
  backend.deactivate = () => deactivate().catch(giveUp);
  const saveTree = backend._saveSuperblock.bind(backend);
  backend._saveSuperblock = async () => {
    if (givenUpFor) {
      // A database gone under the page, or a full one, stays the reason, which the global
      // handler drops (`isStorageLost`): a refusal of its own reached it as a
      // panic on every debounced save. lightning-fs fails every other call
      // with the kept deactivation, never reaching the backend, so this save
      // is what shows a closed notice again (`noticeStorageLost`).
      if (isStorageLost(givenUpFor.error)) {
        noticeStorageLost(givenUpFor.error);
        throw givenUpFor.error;
      }
      throw new Error(
        "The folder tree is not saved: this tab gave up the files lock",
        { cause: givenUpFor.error }
      );
    }
    await saveTree();
  };

  own = backend;
  return backend;
};

/**
 * A lock held within this tab only, for files no other tab can reach:
 * lightning-fs already runs one activation at a time within a tab
 */
const tabMutex = (): FilesMutex => {
  let isHeld = false;
  const take = async () => {
    isHeld = true;
    return true;
  };
  return {
    has: async () => isHeld,
    acquire: take,
    wait: take,
    release: async () => {
      isHeld = false;
    },
  };
};

/** Release the lock after `error`, which the caller raises */
const releaseLock = async (backend: DefaultBackend, error: unknown) => {
  const lock = backend._mutex;
  if (typeof lock?.has !== "function" || typeof lock.release !== "function") {
    // A lightning-fs that no longer names its lock `_mutex`: the hang this
    // release exists for is back, so it is reported
    log.error(new Error("lightning-fs has no `_mutex` to release"), {
      report: true,
      context: { after: String(error) },
    });
    return;
  }
  try {
    if (await lock.has()) await lock.release();
  } catch (releaseError) {
    // Every other tab now waits for this one until it closes
    log.error(releaseError, {
      report: true,
      context: { after: String(error) },
    });
  }
};

/**
 * Whether another tab holds the files lock while one waits for it: a start
 * that takes long because of that is no slow disk. `false` when this tab
 * holds it, and while no request waits yet. `"unknown"` without the Web
 * Locks API (lightning-fs then keeps its lock in IndexedDB), or when the
 * query fails or the browser does not answer within
 * `LOCK_QUERY_TIMEOUT_MS`. Never rejects.
 */
export const isFilesLockHeldElsewhere = async (): Promise<
  boolean | "unknown"
> => {
  if (!("locks" in navigator) || !navigator.locks) return "unknown";
  if (await isHeldHere()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const snapshot = await Promise.race([
    navigator.locks.query().catch((error: unknown) => {
      log.debug("the lock query failed", {
        context: { error: String(error) },
      });
      return undefined;
    }),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), LOCK_QUERY_TIMEOUT_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (!snapshot) return "unknown";
  const { held = [], pending = [] } = snapshot;
  return (
    held.some((lock) => lock.name === FILES_LOCK_NAME) &&
    pending.some((lock) => lock.name === FILES_LOCK_NAME)
  );
};

/** Whether this tab holds the lock */
const isHeldHere = async () => {
  try {
    return (await own?._mutex?.has()) === true;
  } catch (error) {
    // Read as not held: the browser's query then decides, and the report
    // stays a guess rather than none
    log.debug("this tab's hold on the files lock is unreadable", {
      context: { error: String(error) },
    });
    return false;
  }
};
