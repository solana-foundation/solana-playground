import type { Log } from "../../shared/lib/logger";

/**
 * A write to a workspace that has no folder on purpose: one being created,
 * whose name is current before its folder exists, one being deleted, or one
 * deleted while the write waited. `writeWorkspaceFile` refuses it rather than
 * bring the folder back, and that refusal is expected, not a failure to
 * report. A rename is not one: the workspace still exists under its new name,
 * so a save its move made fail is lost, and keeps the filesystem's error.
 *
 * Keeps the filesystem's `ENOENT` code, so a caller that reads it as a missing
 * file still does.
 */
export class WorkspaceFolderlessError extends Error {
  readonly code = "ENOENT";

  /**
   * @param path full path of the file that was not written
   * @param cause the filesystem's own error
   */
  constructor(readonly path: string, cause: unknown) {
    super(`ENOENT: no workspace folder for ${path}`, { cause });
    this.name = "WorkspaceFolderlessError";
  }
}

/** Whether `e` is a write refused because its workspace has no folder on purpose */
export const isFolderlessWrite = (e: unknown): e is WorkspaceFolderlessError =>
  e instanceof WorkspaceFolderlessError;

/**
 * Log a failed save of a file the workspace keeps beside its code: a warning
 * when its workspace has no folder to save into, else an error reported to
 * Sentry. For the `updatable` storages, whose `write` nobody awaits.
 *
 * @param log the storage's logger
 * @param e what the save threw
 */
export const logSaveFailure = (log: Log, e: unknown) => {
  if (isFolderlessWrite(e)) log.warn(`not saved: ${e.message}`);
  else log.error(e, { report: true });
};
