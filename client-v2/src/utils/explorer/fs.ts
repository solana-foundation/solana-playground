import FS from "@isomorphic-git/lightning-fs";

import { createLogger } from "@/shared/lib/logger";

import { PgCommon } from "../common";
import type { Disposable } from "../types";
import { PgExplorer } from "./explorer";
import { FILES_DB_NAME, filesBackend } from "./files-lock";
import { idbBackend } from "./idb-backend";

const log = createLogger("explorer:fs");

/** What `ON_DID_WRITE_FILE` carries */
export interface WriteEvent {
  /** Full path written */
  path: string;
  /** What was written to it */
  data: string;
}

/** The store lightning-fs keeps the files in */
const filesDb = idbBackend(FILES_DB_NAME, `${FILES_DB_NAME}_files`);

/**
 * Whether the browser has yet to answer an open of the files' database
 * (`IdbBackend.isOpenPending`). A start that waits on it waits on the browser,
 * not on this code, as an open timeout does, which the wallet store's
 * `reportFailureWith` and persistence's `report` warn of rather than report.
 */
export const isFilesOpenPending = () => filesDb.isOpenPending();

/**
 * The options `PgFs` opens the files with. `backend` is read by lightning-fs
 * but missing from its `FS.Options`, so it is typed here rather than cast.
 */
const FILES_OPTIONS: FS.Options & { backend: ReturnType<typeof filesBackend> } =
  {
    // lightning-fs's defaults for this name, so existing files carry over.
    // Its `index.d.ts` types `db` wrongly, see `IdbBackend`.
    db: filesDb as unknown as FS.IDB,
    // Frees the cross-tab lock when the files fail to load or save, see
    // `filesBackend`
    backend: filesBackend(),
  };

export class PgFs {
  static readonly events = {
    ON_DID_WRITE_FILE: "pgfsondidwritefile",
  };

  /**
   * Runs after any file is written through this class.
   *
   * The explorer's own events cover files that go through its state -- an
   * edit, a create, a rename. They do not cover anything written here
   * directly, and three files that matter are: `.tutorial.json`,
   * `.workspace/tutorial-storage.json` and `.workspace/program-info.json`.
   * All three are written straight to the store by `PgTutorial` and
   * `PgProgramInfo`, and all three are in the snapshot -- so without this,
   * the only files sync exists to carry are the only ones nothing ever
   * announces.
   *
   * Deliberately unfiltered. This fires for every write, including the
   * explorer's own, and the listener decides what it cares about -- the list
   * of paths worth syncing belongs to the sync feature, not to the filesystem.
   *
   * @param cb callback function to run, with the full path written and the
   * data written to it -- which is not always what the explorer's state holds
   * by the time the event is heard: an edit may already have moved it on
   * @returns a dispose function to clear the event
   */
  static onDidWriteFile(
    cb: (path: string, data: string) => unknown
  ): Disposable {
    return PgCommon.onDidChange<WriteEvent>(
      PgFs.events.ON_DID_WRITE_FILE,
      ({ path, data }) => cb(path, data)
    );
  }

  /** Async `indexedDB` based file system instance */
  private static _fs = new FS(FILES_DB_NAME, FILES_OPTIONS).promises;

  /**
   * Write a file.
   *
   * @param path file path
   * @param data file content
   * @param opts -
   * `createParents`: Whether to create the parent folders if they don't exist
   */
  static async writeFile(
    path: string,
    data: string,
    opts?: { createParents?: boolean }
  ) {
    path = PgExplorer.convertToFullPath(path);

    if (opts?.createParents) {
      // TODO: Create a path module
      const parentFolder = PgExplorer.getParentPathFromPath(path);
      await this.createDir(parentFolder, opts);
    }

    await this._fs.writeFile(path, data);

    const written: WriteEvent = { path, data };
    PgCommon.createAndDispatchCustomEvent(
      PgFs.events.ON_DID_WRITE_FILE,
      written
    );
  }

  /**
   * Read a file as string.
   *
   * @param path file path
   * @returns the content of the file
   */
  static async readToString(path: string) {
    path = PgExplorer.convertToFullPath(path);
    return (await this._fs.readFile(path, { encoding: "utf8" })) as string;
  }

  /**
   * Read a file and parse it to JSON.
   *
   * @param path file path
   * @returns JSON parsed result
   */
  static async readToJSON<T>(path: string): Promise<T> {
    const data = await this.readToString(path);
    return JSON.parse(data);
  }

  /**
   * Read a file and parse it to JSON.
   *
   * If there was an error while getting the JSON, the error will be caught and
   * the given `defaultValue` will be returned instead.
   *
   * @param path file path
   * @param defaultValue the default value to return if the file doesn't exist
   * @returns JSON parsed result or the given `defaultValue`
   */
  static async readToJSONOrDefault<T>(path: string, defaultValue: T) {
    try {
      return await this.readToJSON<T>(path);
    } catch {
      return defaultValue;
    }
  }

  /**
   * Rename an item(file or folder).
   *
   * @param oldPath old item path
   * @param newPath new item path
   */
  static async rename(oldPath: string, newPath: string) {
    oldPath = PgExplorer.convertToFullPath(oldPath);
    newPath = PgExplorer.convertToFullPath(newPath);
    await this._fs.rename(oldPath, newPath);
  }

  /**
   * Remove a file.
   *
   * @param path file path
   */
  static async removeFile(path: string) {
    path = PgExplorer.convertToFullPath(path);
    await this._fs.unlink(path);
  }

  /**
   * Create a new directory.
   *
   * @param path directory path
   * @param opts -
   * `createParents`: Whether to create the parent folders if they don't exist
   */
  static async createDir(path: string, opts?: { createParents?: boolean }) {
    path = PgExplorer.convertToFullPath(path);

    if (opts?.createParents) {
      const folders = path.split("/");
      let currentPath = "";
      for (let i = 1; i < folders.length - 1; i++) {
        currentPath += "/" + folders[i];

        // Only create if the dir doesn't exist
        const exists = await this.exists(currentPath);
        if (!exists) await this._fs.mkdir(currentPath);
      }
    } else {
      await this._fs.mkdir(path);
    }
  }

  /**
   * Persist the directory structure immediately.
   *
   * The backing store debounces its superblock write by 500ms, so file
   * contents land right away while the tree they live in does not. A reload
   * inside that window comes back to a filesystem where the directory was
   * never created -- the project's files exist but nothing can find them, and
   * the explorer reports the workspace as missing.
   *
   * A content write to an existing file does not need this. Anything that
   * changes the tree does: creating, renaming or deleting a file, a folder or
   * a workspace (`PgExplorer.createItem`, `renameItem`, `deleteItem` and the
   * workspace methods call it). A file a workspace keeps beside its code
   * (`.workspace/*`, `.tutorial.json`) goes through `writeWorkspaceFile`,
   * which flushes on its first write, and a file under `/.config` through
   * `writeConfigFile`, which flushes when the write creates it.
   * `effects/fs-flush` calls it when the page is hidden. It rewrites the
   * whole tree, so never call it per write.
   */
  static async flush() {
    await this._fs.flush();
  }

  /**
   * Read a directory.
   *
   * @param path directory path
   * @returns an array of the item names
   */
  static async readDir(path: string) {
    path = PgExplorer.convertToFullPath(path);
    return await this._fs.readdir(path);
  }

  /**
   * Remove a directory.
   *
   * @param path directory path
   * @param opts -
   * `recursive`: Whether the recursively remove all of the child items
   */
  static async removeDir(path: string, opts?: { recursive?: boolean }) {
    path = PgExplorer.convertToFullPath(path);

    if (opts?.recursive) {
      const recursivelyRmdir = async (dir: string[], currentPath: string) => {
        // Normalised here rather than trusted from the caller. Every recursive
        // call below passes a trailing slash and the first one did not, so the
        // top level built `/projectsrc` out of `/project` + `src`, every
        // removal under it failed with ENOENT, and the directory was left
        // exactly as it was -- silently, since callers treat "nothing to
        // delete" as success.
        const base = currentPath.endsWith("/")
          ? currentPath
          : currentPath + "/";
        const self = base.length > 1 ? base.slice(0, -1) : base;

        if (!dir.length) {
          // Delete if it's an empty directory
          await this._fs.rmdir(self);
          return;
        }

        for (const childName of dir) {
          const childPath = base + childName;
          const metadata = await this.getMetadata(childPath);
          if (metadata.isDirectory()) {
            const childDir = await this.readDir(childPath);
            if (childDir.length) {
              await recursivelyRmdir(childDir, childPath);
            } else await this._fs.rmdir(childPath);
          } else {
            await this.removeFile(childPath);
          }
        }

        // Read the directory again and delete if it's empty
        const _dir = await this.readDir(self);
        if (!_dir.length) await this._fs.rmdir(self);
      };

      const dir = await this.readDir(path);
      await recursivelyRmdir(dir, path);
    } else {
      await this._fs.rmdir(path);
    }
  }

  /**
   * Get the metadata of a file.
   *
   * @param path item path
   * @returns the metadata of the file
   */
  static async getMetadata(path: string) {
    path = PgExplorer.convertToFullPath(path);
    return await this._fs.stat(path);
  }

  /**
   * Get whether the given file exists in the file system.
   *
   * @param path item path
   * @returns whether the given file exists
   */
  static async exists(path: string) {
    path = PgExplorer.convertToFullPath(path);

    try {
      await this.getMetadata(path);
      return true;
    } catch (e: any) {
      if (e.code === "ENOENT" || e.code === "ENOTDIR") return false;

      log.warn("Unknown error in `fs.exists`", { context: { error: e } });
      throw e;
    }
  }
}
