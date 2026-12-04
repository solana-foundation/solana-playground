import {
  initLogger,
  memoryProvider,
  resetLogger,
} from "../../shared/lib/logger";
import { PgCommon } from "../common";
import { PgExplorer } from "./explorer";
import {
  forgetFlushed,
  markFolderless,
  writeWorkspaceFile,
} from "./workspace-file";
import { isFolderlessWrite } from "./workspace-folderless";

/** An error shaped like lightning-fs's, with its code */
const fsError = (code: string) => Object.assign(new Error(code), { code });
const enoent = () => fsError("ENOENT");

/** Records the filesystem calls `writeWorkspaceFile` makes, in order */
const recordFs = () => {
  const calls: string[] = [];
  const write = vi
    .spyOn(PgExplorer.fs, "writeFile")
    .mockImplementation(async (path) => {
      calls.push(`write ${path}`);
    });
  const createDir = vi
    .spyOn(PgExplorer.fs, "createDir")
    .mockImplementation(async (path) => {
      calls.push(`mkdir ${path}`);
    });
  const flush = vi
    .spyOn(PgExplorer.fs, "flush")
    .mockImplementation(async () => {
      calls.push("flush");
    });
  return { calls, write, createDir, flush };
};

// The set of flushed paths lives for the module, so each test writes paths
// of its own
describe("writeWorkspaceFile", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("flushes the folder tree after the first write of a path only", async () => {
    const { calls } = recordFs();

    await writeWorkspaceFile("/once/.workspace/a.json", "1");
    await writeWorkspaceFile("/once/.workspace/a.json", "2");
    await writeWorkspaceFile("/once/.workspace/b.json", "3");

    expect(calls).toEqual([
      "write /once/.workspace/a.json",
      "flush",
      "write /once/.workspace/a.json",
      "write /once/.workspace/b.json",
      "flush",
    ]);
  });

  it("creates only the missing folder, then writes", async () => {
    const { calls, write, createDir } = recordFs();
    write.mockRejectedValueOnce(enoent());

    await writeWorkspaceFile("/fresh/.workspace/a.json", "1");

    expect(createDir).toHaveBeenCalledWith("/fresh/.workspace/");
    // No `createParents`: the workspace's root is never brought back
    expect(createDir.mock.calls[0]).toHaveLength(1);
    expect(calls).toEqual([
      "mkdir /fresh/.workspace/",
      "write /fresh/.workspace/a.json",
      "flush",
    ]);
  });

  it("treats a folder another first write just made as made", async () => {
    const { calls, write, createDir } = recordFs();
    write.mockRejectedValueOnce(enoent());
    createDir.mockRejectedValueOnce(fsError("EEXIST"));

    await writeWorkspaceFile("/race/.workspace/a.json", "1");

    expect(calls).toEqual(["write /race/.workspace/a.json", "flush"]);
  });

  /**
   * The workspaces the explorer lists, by name, while the write starts and
   * once it has failed; each keeps the id `id:<its first name>`
   */
  const listed = (before: string[], after: string[]) => {
    let failed = false;
    vi.spyOn(PgExplorer, "allWorkspaceNames", "get").mockImplementation(() =>
      failed ? after : before
    );
    vi.spyOn(PgExplorer, "workspaceIdOf").mockImplementation((name) =>
      (failed ? after : before).includes(name) ? `id:${name}` : undefined
    );
    vi.spyOn(PgExplorer, "workspaceNameOf").mockImplementation((id) => {
      const names = failed ? after : before;
      const index = before.indexOf(id.slice(3));
      return index === -1 ? undefined : names[index];
    });
    return { fail: () => void (failed = true) };
  };

  it("fails as folderless without writing when the workspace was deleted", async () => {
    const { calls, write, createDir } = recordFs();
    // Deleted while the write waited: its id is no longer listed
    const list = listed(["deleted"], []);
    write.mockImplementationOnce(async () => {
      list.fail();
      throw enoent();
    });
    createDir.mockRejectedValueOnce(enoent());

    const error = await writeWorkspaceFile("/deleted/.workspace/a.json", "1")
      .then(() => undefined)
      .catch((e: unknown) => e);
    // Named as a folderless write, so callers can tell it from a real failure
    expect(isFolderlessWrite(error)).toBe(true);
    expect(error).toMatchObject({ code: "ENOENT" });
    expect(write).toHaveBeenCalledTimes(1);
    expect(calls).not.toContain("flush");
  });

  it("fails as folderless without making a folder for a file at a deleted workspace's root", async () => {
    const { calls, write, createDir } = recordFs();
    const list = listed(["rootless"], []);
    write.mockImplementationOnce(async () => {
      list.fail();
      throw enoent();
    });

    const error = await writeWorkspaceFile("/rootless/.tutorial.json", "1")
      .then(() => undefined)
      .catch((e: unknown) => e);
    expect(isFolderlessWrite(error)).toBe(true);
    expect(error).toMatchObject({ code: "ENOENT" });
    expect(createDir).not.toHaveBeenCalled();
    expect(calls).not.toContain("flush");
  });

  // `createWorkspace` makes a workspace current, and listed, before its first
  // file lands (HOO-2985)
  it("names a write to a workspace marked folderless as folderless while it is listed", async () => {
    const { write, createDir } = recordFs();
    listed(["creating"], ["creating"]);
    write.mockRejectedValue(enoent());
    createDir.mockRejectedValue(enoent());

    const mark = markFolderless("/creating/");
    const whileMarked = await writeWorkspaceFile(
      "/creating/.tutorial.json",
      "1"
    )
      .then(() => undefined)
      .catch((e: unknown) => e);
    mark.dispose();
    const afterwards = await writeWorkspaceFile("/creating/.tutorial.json", "1")
      .then(() => undefined)
      .catch((e: unknown) => e);

    expect(isFolderlessWrite(whileMarked)).toBe(true);
    expect(isFolderlessWrite(afterwards)).toBe(false);
  });

  // `replaceWorkspaceFiles` clears a listed workspace's folder, then writes
  // it back: a save lost in between is a fault, and stays reported
  it("keeps the filesystem's error for a listed workspace with no folder", async () => {
    const { write } = recordFs();
    listed(["replacing"], ["replacing"]);
    const missing = enoent();
    write.mockRejectedValueOnce(missing);

    const error = await writeWorkspaceFile("/replacing/.tutorial.json", "1")
      .then(() => undefined)
      .catch((e: unknown) => e);

    expect(error).toBe(missing);
    expect(isFolderlessWrite(error)).toBe(false);
  });

  // The workspace still exists under its new name: the save its move made
  // fail is lost, and stays reported
  it("keeps the filesystem's error for a workspace renamed while the write waited", async () => {
    const { write } = recordFs();
    const list = listed(["old"], ["new"]);
    const missing = enoent();
    write.mockImplementationOnce(async () => {
      list.fail();
      throw missing;
    });

    const error = await writeWorkspaceFile("/old/.tutorial.json", "1")
      .then(() => undefined)
      .catch((e: unknown) => e);

    expect(error).toBe(missing);
    expect(isFolderlessWrite(error)).toBe(false);
  });

  it("keeps a folder marked while any of its marks is held", async () => {
    const { write } = recordFs();
    listed(["twice"], ["twice"]);
    write.mockRejectedValue(enoent());
    const attempt = () =>
      writeWorkspaceFile("/twice/.tutorial.json", "1")
        .then(() => undefined)
        .catch((e: unknown) => e);

    const first = markFolderless("/twice/");
    const second = markFolderless("/twice/");
    first.dispose();
    first.dispose();
    const withOneHeld = await attempt();
    second.dispose();
    const withNoneHeld = await attempt();

    expect(isFolderlessWrite(withOneHeld)).toBe(true);
    expect(isFolderlessWrite(withNoneHeld)).toBe(false);
  });

  // A repository or gist link's view holds no list, so no id has a name
  it("keeps the filesystem's error when no workspace list is loaded", async () => {
    const { write } = recordFs();
    vi.spyOn(PgExplorer, "workspaceIdOf").mockReturnValue("id:linked");
    vi.spyOn(PgExplorer, "workspaceNameOf").mockReturnValue(undefined);
    vi.spyOn(PgExplorer, "allWorkspaceNames", "get").mockReturnValue(undefined);
    const missing = enoent();
    write.mockRejectedValueOnce(missing);

    const error = await writeWorkspaceFile("/linked/.tutorial.json", "1")
      .then(() => undefined)
      .catch((e: unknown) => e);

    expect(error).toBe(missing);
  });

  it("rethrows a failure other than a missing folder", async () => {
    const { write, createDir } = recordFs();
    write.mockRejectedValueOnce(new Error("quota exceeded"));

    const error = await writeWorkspaceFile("/full/.workspace/a.json", "1")
      .then(() => undefined)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ message: "quota exceeded" });
    expect(isFolderlessWrite(error)).toBe(false);
    expect(createDir).not.toHaveBeenCalled();
  });

  it("reports a failed flush without failing the write, and flushes again next time", async () => {
    const logged = memoryProvider();
    initLogger({ providers: [logged] });
    try {
      const { calls, flush } = recordFs();
      flush.mockRejectedValueOnce(new Error("quota exceeded"));

      await writeWorkspaceFile("/flaky/.workspace/a.json", "1");
      await writeWorkspaceFile("/flaky/.workspace/a.json", "2");

      expect(logged.entries).toHaveLength(1);
      expect(logged.entries[0].ns).toBe("explorer:workspace-file");
      expect(logged.entries[0].report).toBe(true);
      expect(calls).toEqual([
        "write /flaky/.workspace/a.json",
        "write /flaky/.workspace/a.json",
        "flush",
      ]);
    } finally {
      resetLogger();
    }
  });

  it("flushes again once its folder is forgotten, and only under it", async () => {
    const { calls } = recordFs();
    await writeWorkspaceFile("/forgot/.workspace/a.json", "1");
    await writeWorkspaceFile("/kept/.workspace/a.json", "1");

    forgetFlushed("/forgot/");
    await writeWorkspaceFile("/forgot/.workspace/a.json", "2");
    await writeWorkspaceFile("/kept/.workspace/a.json", "2");

    expect(calls.filter((call) => call === "flush")).toHaveLength(3);
    expect(calls.slice(-3)).toEqual([
      "write /forgot/.workspace/a.json",
      "flush",
      "write /kept/.workspace/a.json",
    ]);
  });

  // The listeners are installed by the first write, which each case below
  // makes before it fires the event
  const changes: [string, string][] = [
    ["created", PgExplorer.events.ON_DID_CREATE_WORKSPACE],
    ["deleted", PgExplorer.events.ON_DID_DELETE_WORKSPACE],
    ["renamed", PgExplorer.events.ON_DID_RENAME_WORKSPACE],
  ];
  for (const [change, event] of changes) {
    it(`flushes again after a workspace is ${change}, since a name can come back`, async () => {
      const { calls } = recordFs();
      const path = `/${change}/.workspace/a.json`;

      await writeWorkspaceFile(path, "1");
      PgCommon.createAndDispatchCustomEvent(event);
      await writeWorkspaceFile(path, "2");

      expect(calls.filter((call) => call === "flush")).toHaveLength(2);
    });
  }
});
