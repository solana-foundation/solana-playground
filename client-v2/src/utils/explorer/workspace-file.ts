import { createLogger } from "../../shared/lib/logger";
import { PgExplorer } from "./explorer";
import { WorkspaceFolderlessError } from "./workspace-folderless";

const log = createLogger("explorer:workspace-file");

/**
 * Full paths `writeWorkspaceFile` has flushed, since the page loaded or since
 * a workspace was last created, deleted or renamed. A workspace whose files
 * were replaced loses its own entries (`forgetFlushed`).
 *
 * Emptied when a workspace's name goes away (delete, rename) as well as when
 * one is created: a name that comes back holds new files, and the creating
 * switch can write them before the create event fires.
 */
const flushed = new Set<string>();
let clearsOnChange = false;

/**
 * Forget that the files under `dir` were flushed, so the next write of each
 * flushes again.
 *
 * For a folder whose files were replaced wholesale (`replaceWorkspaceFiles`):
 * a file the new set lacks is gone, and the write that brings it back creates
 * it.
 *
 * @param dir full path of the folder, with its trailing slash
 */
export const forgetFlushed = (dir: string) => {
  for (const path of flushed) {
    if (path.startsWith(dir)) flushed.delete(path);
  }
};

/**
 * Roots, full paths with a trailing slash, of workspaces whose folder is
 * missing on purpose for now, each with how many holders marked it:
 * `createWorkspace` has made one current before its first file lands, or
 * `deleteWorkspace` has removed its folder before dropping its name. Any
 * other listed workspace with no folder is a fault, such as a write landing
 * inside `replaceWorkspaceFiles` between clearing the folder and writing it
 * back, or inside a rename between moving the folder and renaming the list,
 * and stays reported.
 */
const folderless = new Map<string, number>();

/**
 * Mark a workspace's folder as missing on purpose until the returned
 * disposable is disposed. See `folderless`. Marks nest: the folder stays
 * marked until every holder has disposed its own.
 *
 * @param root full path of the workspace's folder, with its trailing slash
 */
export const markFolderless = (root: string) => {
  folderless.set(root, (folderless.get(root) ?? 0) + 1);
  let disposed = false;
  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      const count = (folderless.get(root) ?? 1) - 1;
      if (count > 0) folderless.set(root, count);
      else folderless.delete(root);
    },
  };
};

/** The name of the workspace holding `fullPath`, and its folder */
const workspaceOf = (fullPath: string) => {
  const rootDir = PgExplorer.PATHS.ROOT_DIR_PATH;
  const name = fullPath.slice(rootDir.length).split("/")[0];
  return { name, root: `${rootDir}${name}/` };
};

/**
 * Whether the workspace a write was aimed at has no folder on purpose: it is
 * marked folderless, or the workspace the write resolved to (`id`, taken
 * before the write started) is no longer listed under any name, so it was
 * deleted. Decided by id, not by name: a rename keeps the id, and a save its
 * move made fail is a lost save of a workspace that still exists.
 */
const isFolderlessOnPurpose = (fullPath: string, id: string | undefined) => {
  if (folderless.has(workspaceOf(fullPath).root)) return true;
  // With no list loaded (a repository or gist link's view) no id has a name,
  // which says nothing about this one
  if (id === undefined || !PgExplorer.allWorkspaceNames) return false;
  return PgExplorer.workspaceNameOf(id) === undefined;
};

/** Whether `e` is a filesystem error with the given code */
const hasCode = (e: unknown, code: string) =>
  e instanceof Error && "code" in e && e.code === code;

/**
 * Write a file the current workspace keeps beside its code (under
 * `.workspace/`, or `.tutorial.json` at its root), so that it survives a
 * reload.
 *
 * lightning-fs writes a file's content at once but saves its folder tree
 * 500 ms after the last write, so a reload inside that window loses a file
 * just created. `PgFs.flush` saves the tree, but it rewrites the whole tree
 * every time, so it runs only on a path's first write since the path last
 * left `flushed` (emptied by a workspace event, or dropped by
 * `forgetFlushed`): that write may be the one that creates the file, and
 * later ones only change content.
 *
 * A missing folder is created on its own, never its parents, and never when
 * it is the workspace's root. A workspace that was deleted or renamed while
 * the write waited has no root, nor has one `createWorkspace` has made current
 * but not yet written, so the write fails instead of bringing its folder back
 * with stale files in it: with a `WorkspaceFolderlessError` when the workspace has
 * no folder on purpose (being created, being deleted, or deleted while the write waited), else with the
 * filesystem's error, as for a rename, where the save is lost.
 *
 * A failed flush is reported here and does not fail the write: the content
 * landed, only its survival of a reload in the next 500 ms is at risk, and
 * the next write of the path tries the flush again.
 *
 * @param path path relative to the current workspace, or a full path
 * @param data file content
 */
export const writeWorkspaceFile = async (path: string, data: string) => {
  if (!clearsOnChange) {
    const clear = () => flushed.clear();
    PgExplorer.onDidCreateWorkspace(clear);
    PgExplorer.onDidDeleteWorkspace(clear);
    PgExplorer.onDidRenameWorkspace(clear);
    clearsOnChange = true;
  }

  // Resolved once, so a switch while this waits cannot move the write
  const fullPath = PgExplorer.convertToFullPath(path);
  // Taken now, so a delete is told from a rename once the write has failed
  const id = PgExplorer.workspaceIdOf(workspaceOf(fullPath).name);
  try {
    await writeMakingFolder(fullPath, data);
  } catch (e) {
    // `writeMakingFolder` makes the file's own folder only, so a missing
    // folder left over is the workspace's root or, for a deeper path, a parent
    // of that folder. Named folderless only when the workspace is known to have
    // no folder; anything else is a fault and keeps the filesystem's error
    if (hasCode(e, "ENOENT") && isFolderlessOnPurpose(fullPath, id)) {
      throw new WorkspaceFolderlessError(fullPath, e);
    }
    throw e;
  }

  if (flushed.has(fullPath)) return;
  try {
    await PgExplorer.fs.flush();
    flushed.add(fullPath);
  } catch (e) {
    log.error(e, { report: true });
  }
};

/**
 * Write `fullPath`, making its folder first if that folder is missing and is
 * not the workspace's root.
 */
const writeMakingFolder = async (fullPath: string, data: string) => {
  try {
    await PgExplorer.fs.writeFile(fullPath, data);
  } catch (e) {
    if (!hasCode(e, "ENOENT")) throw e;
    const folder = PgExplorer.getParentPathFromPath(fullPath);
    if (
      PgExplorer.getParentPathFromPath(folder) ===
      PgExplorer.PATHS.ROOT_DIR_PATH
    ) {
      throw e;
    }
    try {
      await PgExplorer.fs.createDir(folder);
    } catch (mkdirError) {
      // Another first write made the folder in the meantime
      if (!hasCode(mkdirError, "EEXIST")) throw mkdirError;
    }
    await PgExplorer.fs.writeFile(fullPath, data);
  }
};
