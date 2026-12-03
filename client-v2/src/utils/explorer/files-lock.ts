import DefaultBackend from "@isomorphic-git/lightning-fs/src/DefaultBackend";

import { createLogger } from "@/shared/lib/logger";

const log = createLogger("explorer:files-lock");

/** The name the files are kept under, lightning-fs's and its lock's */
export const FILES_DB_NAME = "solana-playground";

/** The lock lightning-fs's backend holds while it is active, by its own field */
interface HeldLock {
  has(): Promise<boolean>;
  release(): Promise<void>;
}

/**
 * lightning-fs's backend, freeing its cross-tab lock when going idle fails.
 *
 * Only an active backend may touch the files, so one tab at a time holds the
 * Web Lock `<name>_lock`, and every other tab's file call waits for it, for
 * up to 10 minutes before it fails as "Mutex timeout". Going idle saves the
 * tree first and releases the lock after, so a save that rejects (the
 * browser closed IndexedDB under the page) left the lock held for the tab's
 * lifetime: every other tab, and every reload, hung at the start (Sentry
 * SOLANA-PLAYGROUND-X and -1T). The failure is still raised: lightning-fs
 * keeps it and refuses this tab's later calls, so its unsaved tree never
 * overwrites what another tab saves meanwhile.
 */
export const filesBackend = () => {
  const backend = new DefaultBackend();
  const deactivate = backend.deactivate.bind(backend);
  backend.deactivate = async () => {
    try {
      await deactivate();
    } catch (error) {
      await releaseLock(backend);
      throw error;
    }
  };
  return backend;
};

const releaseLock = async (backend: DefaultBackend) => {
  const lock = (backend as unknown as { _mutex?: HeldLock })._mutex;
  try {
    if (lock && (await lock.has())) await lock.release();
  } catch (error) {
    // The deactivation's own failure is what the caller hears about
    log.warn("the files lock could not be released", {
      context: { error: String(error) },
    });
  }
};

/**
 * Whether another tab holds the files lock while this one waits for it: a
 * start that takes long because of that is no slow disk. `"unknown"` without
 * the Web Locks API, where lightning-fs keeps its lock in IndexedDB instead.
 *
 * @param name the name lightning-fs was created with
 */
export const filesLockHeldElsewhere = async (
  name = FILES_DB_NAME
): Promise<boolean | "unknown"> => {
  if (!("locks" in navigator) || !navigator.locks) return "unknown";
  const lockName = `${name}_lock`;
  try {
    const { held = [], pending = [] } = await navigator.locks.query();
    // A tab asks for the lock only while it does not hold it, so a request
    // waiting behind a holder is waiting for another tab
    return (
      held.some((lock) => lock.name === lockName) &&
      pending.some((lock) => lock.name === lockName)
    );
  } catch {
    return "unknown";
  }
};
