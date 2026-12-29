/**
 * lightning-fs's own backend, which `new FS(name, { backend })` takes. The
 * package types only `FS` itself; `utils/explorer/files-lock` wraps this one.
 * Written against lightning-fs 4.6.0, whose `src/DefaultBackend.js` sets
 * `module.exports` to the class: the default import relies on
 * `esModuleInterop`, as the bundler and vitest both resolve it.
 */
declare module "@isomorphic-git/lightning-fs/src/DefaultBackend" {
  /** The cross-tab lock: `Mutex2` over Web Locks, or `Mutex` in IndexedDB */
  export interface FilesMutex {
    has(): Promise<boolean>;
    /** Take the lock if it is free; whether this tab now holds it */
    acquire(): Promise<boolean>;
    /** Take the lock once it is free; whether this tab now holds it */
    wait(): Promise<boolean>;
    release(): Promise<void>;
  }

  export default class DefaultBackend {
    init(name: string, options?: Record<string, unknown>): Promise<void>;
    activate(): Promise<void>;
    deactivate(): Promise<void>;
    flush(): Promise<void>;
    /** Saves the folder tree; every save of it goes through here */
    _saveSuperblock(): Promise<void>;
    /** Set by `init` */
    _mutex?: FilesMutex;
  }
}
