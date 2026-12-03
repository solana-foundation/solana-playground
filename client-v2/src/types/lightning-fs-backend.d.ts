/**
 * lightning-fs's own backend, which `new FS(name, { backend })` takes. The
 * package types only `FS` itself; `utils/explorer/files-lock` wraps this one.
 */
declare module "@isomorphic-git/lightning-fs/src/DefaultBackend" {
  export default class DefaultBackend {
    init(name: string, options?: Record<string, unknown>): Promise<void>;
    activate(): Promise<void>;
    deactivate(): Promise<void>;
  }
}
