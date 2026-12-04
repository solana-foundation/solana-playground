import { isMissing } from "../../shared/lib/is-missing";
import { createLogger } from "../../shared/lib/logger";
import { PgCommon } from "../common";
import {
  createDerivable,
  declareDecorator,
  derivable,
  initable,
  updatable,
} from "../decorators";
import type { TupleFiles } from "../explorer";
import { PgExplorer } from "../explorer";
import { PgWorkspace } from "../explorer/workspace";
import { writeWorkspaceFile } from "../explorer/workspace-file";
import { logSaveFailure } from "../explorer/workspace-folderless";
import { PgRouter } from "../router";
import type {
  TutorialData,
  TutorialMetadata,
  TutorialState,
  TutorialStorageData,
} from "./types";

const log = createLogger("tutorial:open");
const storageLog = createLogger("tutorial:storage");

const defaultState: TutorialState = {
  pageNumber: null,
  completed: null,
};

const storage = {
  /** Relative path to the tutorial info */
  PATH: ".tutorial.json",

  /** Read from storage and deserialize the data. */
  async read(): Promise<TutorialState> {
    if (
      !PgTutorial.current ||
      PgTutorial.current.name !== PgExplorer.currentWorkspaceName
    ) {
      return defaultState;
    }

    return await PgExplorer.fs.readToJSONOrDefault(this.PATH, defaultState);
  },

  /** Serialize the data and write to storage. */
  async write(state: TutorialState) {
    if (
      !PgTutorial.current ||
      PgTutorial.current.name !== PgExplorer.currentWorkspaceName
    ) {
      return;
    }

    // The default state is what `read` returns for a missing file, so it has
    // nothing to save. `refresh` reads it while the tutorial's workspace is
    // not yet current, and the batched write of it could land once
    // `PgExplorer.createWorkspace` had made the workspace current but before
    // its folder was on disk (ENOENT on a fresh profile's first open,
    // HOO-2593), or over a saved page of a workspace that already had one.
    // Checked here because `updatable`'s own default check compares by
    // identity and never matches.
    if (PgCommon.isEqual(state, defaultState)) return;

    // Through `writeWorkspaceFile`: `PgTutorial.start` creates this file,
    // right after `createWorkspace` saved the folder tree or for a synced
    // tutorial that came without it, and a reload before the next save of the
    // tree would lose it.
    //
    // `updatable` calls this without awaiting it, so a failure is logged
    // here; rethrown, it would be an unhandled rejection naming nothing. A
    // workspace being created, being deleted, or deleted while the save
    // waited has no folder to save into (HOO-2985)
    try {
      await writeWorkspaceFile(this.PATH, JSON.stringify(state));
    } catch (e) {
      logSaveFailure(storageLog, e);
    }
  },
};

/**
 * A tutorial workspace's storage file, relative to the workspace. Exported
 * so the conversation engine's store can tell a missing file from an
 * unreadable one against the same path `getStorage` writes.
 */
export const storageDataPath = () =>
  PgCommon.joinPaths(
    PgExplorer.PATHS.WORKSPACE_DIRNAME,
    "tutorial-storage.json"
  );

const onDidInit = () => {
  let lastTutorialName: string | undefined;
  const disposables = [
    // Navigate to tutorial's route if the current workspace is a tutorial but
    // the user is on the default route
    PgCommon.batchChanges(() => {
      if (PgRouter.location.pathname !== "/") return;

      const name = PgExplorer.currentWorkspaceName;
      if (name && PgTutorial.isWorkspaceTutorial(name)) PgTutorial.open(name);
    }, [PgRouter.onDidChangePath, PgExplorer.onDidInit]),

    // Save tutorial page number to storage when the page changes
    PgCommon.batchChanges(() => {
      if (!PgTutorial.current) return;

      // Don't save if the reason for the page change is opening another tutorial
      if (lastTutorialName !== PgTutorial.current.name) {
        lastTutorialName = PgTutorial.current.name;
        return;
      }

      // Updating the `pageNumber` field is enough to write the value to storage
      // because it's an `updatable` field with custom storage
      if (PgTutorial.page) PgTutorial.pageNumber = PgTutorial.page;
    }, [PgTutorial.onDidChangeCurrent, PgTutorial.onDidChangePage]),
  ];

  return {
    dispose: () => disposables.forEach(({ dispose }) => dispose()),
  };
};

const derive = () => ({
  /** Current tutorial derived from the URL path */
  current: createDerivable({
    derive: (path) => {
      const route = getTutorialsRoute();
      const { name } = PgRouter.getParamsFromPath(route.path, path);
      return (
        _PgTutorial.all.find((t) => {
          return PgRouter.isPathsEqual(PgCommon.toKebabFromTitle(t.name), name);
        }) ?? null
      );
    },
    onChange: PgRouter.onDidChangePath,
  }),

  /** Tutorial page number derived from the URL path */
  page: createDerivable({
    derive: (path) => {
      const route = getTutorialsRoute();
      const { page } = PgRouter.getParamsFromPath(route.path, path);
      if (PgCommon.isInt(page)) return parseInt(page);
      return null;
    },
    onChange: PgRouter.onDidChangePath,
  }),
});

const getTutorialsRoute = () => {
  const route = PgRouter.all.find((candidate) =>
    candidate.path.startsWith("/tutorials")
  );
  if (!route) throw new Error("/tutorials route not found");

  return route;
};

@initable({ onDidInit })
@derivable(derive)
@updatable({ defaultState, storage })
class _PgTutorial {
  /** All tutorials */
  static all: TutorialData[];

  /**
   * Get whether the given workspace name is a tutorial.
   *
   * @param name workspace name
   * @returns whether the given workspace name is a tutorial
   */
  static isWorkspaceTutorial(name: string) {
    return _PgTutorial.all.some((t) => t.name === name);
  }

  /**
   * Get whether the user has started the given tutorial.
   *
   * @param name tutorial name
   * @returns whether the tutorial is started
   */
  static isStarted(name: string) {
    // The stored names: a lesson listed beside a repository, gist or docs link,
    // which holds no list in memory, is started and opens from the list
    const names = PgExplorer.storedWorkspaceNames;
    if (!names) throw new Error("Explorer not initialized");

    return names.includes(name);
  }

  /**
   * Get given tutorial's metadata from file system.
   *
   * @param name tutorial name
   * @returns tutorial metadata
   */
  static async getMetadata(name: string) {
    return await PgExplorer.fs.readToJSON<TutorialMetadata>(
      PgCommon.joinPaths(PgExplorer.PATHS.ROOT_DIR_PATH, name, storage.PATH)
    );
  }

  /**
   * Get the given tutorial's storage data from file system: what
   * `getStorage` keeps for the open tutorial, read for any started one.
   *
   * @param name tutorial name
   * @returns the tutorial's storage data
   */
  static async getStorageData(name: string) {
    return await PgExplorer.fs.readToJSON<TutorialStorageData>(
      PgCommon.joinPaths(
        PgExplorer.PATHS.ROOT_DIR_PATH,
        name,
        storageDataPath()
      )
    );
  }

  /**
   * Open the given tutorial.
   *
   * @param name tutorial name
   */
  static async open(name: string) {
    // Do not open if it's already open
    if (PgTutorial.current?.name === name && PgTutorial.page) return;

    const tutorialPath = `/tutorials/${PgCommon.toKebabFromTitle(name)}`;
    if (this.isStarted(name)) {
      let pageNumber = 1;
      try {
        ({ pageNumber } = await this.getMetadata(name));
      } catch (e) {
        // A started tutorial whose saved page cannot be read opens on its
        // first page; a missing file is a warning, anything else is reported
        if (isMissing(e)) log.warn(`no saved page for ${name}`);
        else log.error(e, { report: true, context: { tutorial: name } });
      }
      await PgRouter.navigate(tutorialPath + "/" + pageNumber);
    } else {
      await PgRouter.navigate(tutorialPath);
    }
  }

  /** Open the about page of the current selected tutorial. */
  static async openAboutPage() {
    if (!PgTutorial.current) throw new Error("Tutorial not selected");

    const tutorialPath = PgRouter.location.pathname
      .split("/")
      .slice(0, 3)
      .join("/");
    await PgRouter.navigate(tutorialPath);
  }

  /**
   * Open the given page of the current selected tutorial.
   *
   * @param pageNumber page number to open
   */
  static async openPage(pageNumber: number) {
    if (!PgTutorial.current) throw new Error("Tutorial not selected");

    const paths = PgRouter.location.pathname.split("/");
    const hasPage = paths.length === 4;
    const page = pageNumber.toString();
    if (hasPage) paths[paths.length - 1] = page;
    else paths.push(page);

    await PgRouter.navigate(paths.join("/"));
  }

  /**
   * Start the current tutorial.
   *
   * This method can only start the current selected tutorial.
   *
   * @param params tutorial start options
   */
  static async start(params: { files: TupleFiles; defaultOpenFile?: string }) {
    if (!PgTutorial.current) throw new Error("Tutorial not selected");

    const name = PgTutorial.current.name;
    let pageToOpen: number;
    if (!this.isStarted(name)) {
      // Initial tutorial setup
      await PgExplorer.createWorkspace(name, params);

      pageToOpen = PgTutorial.page ?? 1;
      PgTutorial.update({ completed: false, pageNumber: pageToOpen });
    } else {
      // Get the saved page.
      //
      // Guarded the way `open` guards the same call, and for a reason that is
      // now routine rather than exotic: the workspace can exist without its
      // `.tutorial.json`. A tutorial synced from another device arrives as
      // whatever snapshot that device uploaded, and this file is written
      // straight to the store rather than through the explorer -- so a device
      // that had not yet pushed it hands over a started tutorial with no
      // progress in it.
      //
      // Unguarded, the read rejected and the START button did nothing at all,
      // with the workspace sitting right there in the project list.
      try {
        pageToOpen = (await this.getMetadata(name)).pageNumber;
      } catch {
        pageToOpen = PgTutorial.page ?? 1;
        PgTutorial.update({ completed: false, pageNumber: pageToOpen });
      }
    }

    await this.openPage(pageToOpen);
  }

  /** Finish the current tutorial. */
  static async finish() {
    if (!PgTutorial.current) throw new Error("Tutorial not selected");

    PgTutorial.completed = true;
    await this.openAboutPage();
  }

  /**
   * Get the current tutorial's storage object that is useful for persisting user
   * data in the current tutorial.
   *
   * The API is rougly the same as the `Storage` API, e.g. `localStorage`, main
   * differences being:
   *
   * - Asynchronous API due to using `indexedDB` under the hood
   * - Optionally, the storage object can be made type-safe
   *
   * # Example
   *
   * ```ts
   * type StorageData {
   *   field: number;
   *   anotherField: string;
   * }
   *
   * const storage = PgTutorial.getStorage<StorageData>({ field: 42, anotherField: "hi" });
   * const field = await storage.getItem("field"); // 42
   * await storage.setItem("field", 0);
   * const newField = await storage.getItem("field"); // 0
   * ```
   *
   * @param defaultValue default value to set initially
   * @returns the tutorial storage
   */
  static getStorage<T extends TutorialStorageData = TutorialStorageData>(
    defaultValue: T
  ) {
    class PgTutorialStorage {
      /**
       * Get the item from the given key.
       *
       * @param key key of the item
       * @returns the value or `undefined` if key doesn't exist
       */
      async getItem<K extends keyof T>(key: K) {
        const data = await this._readFile();
        return data[key];
      }

      /**
       * Set the key-value pair.
       *
       * @param key key of the item
       * @param value value of the item
       */
      async setItem<K extends keyof T>(key: K, value: T[K]) {
        const data = await this._readFile();
        data[key] = value;
        await this._writeFile(data);
      }

      /**
       * Remove the key-value pair if it exists.
       *
       * @param key key of the item
       */
      async removeItem(key: keyof T) {
        const data = await this._readFile();
        delete data[key];
        await this._writeFile(data);
      }

      /** Clear all key-value pairs and reset to the default state. */
      async clear() {
        await this._writeFile(defaultValue);
      }

      /**
       * Read the tutorial storage data file as JSON.
       *
       * @returns the data as JSON
       */
      private async _readFile() {
        return await PgExplorer.fs.readToJSONOrDefault(
          PgTutorialStorage._PATH,
          defaultValue
        );
      }

      /**
       * Save the storage data with `writeWorkspaceFile`: a reload right after
       * the write that creates the file would otherwise lose it, and with it
       * the lesson's progress.
       *
       * @param data storage data
       */
      private async _writeFile(data: T) {
        await writeWorkspaceFile(PgTutorialStorage._PATH, JSON.stringify(data));
      }

      /** Relative path to the tutorial storage JSON file */
      private static _PATH = storageDataPath();
    }

    return new PgTutorialStorage();
  }
}

export const PgTutorial = declareDecorator(_PgTutorial, {
  derivable: derive,
  updatable: { defaultState },
});

// A tutorial workspace's id is derived from its name, so the same tutorial is
// one thread on every device rather than forking per machine. `PgWorkspace`
// cannot import this module to ask -- `_PgTutorial` already imports the
// explorer, and the build fails on the cycle -- so the answer is injected.
PgWorkspace.setIsTutorialName((name) => _PgTutorial.isWorkspaceTutorial(name));
