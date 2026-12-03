import {
  createLogger,
  initLogger,
  memoryProvider,
  resetLogger,
} from "../../shared/lib/logger";
import {
  isFolderlessWrite,
  logSaveFailure,
  WorkspaceFolderlessError,
} from "./workspace-folderless";

/** What `logSaveFailure` logs for `e` */
const logged = (e: unknown) => {
  const memory = memoryProvider();
  initLogger({ providers: [memory] });
  try {
    logSaveFailure(createLogger("tutorial:storage"), e);
    return memory.entries;
  } finally {
    resetLogger();
  }
};

describe("logSaveFailure", () => {
  // A tutorial deleted while open, or one still being created (HOO-2985)
  it("warns without a report when the workspace has no folder", () => {
    const entries = logged(
      new WorkspaceFolderlessError(
        "/Zero Copy/.tutorial.json",
        new Error("ENOENT")
      )
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].level).toBe("warn");
    expect(entries[0].report).toBeFalsy();
  });

  it("reports any other failed save", () => {
    const entries = logged(new Error("quota"));
    expect(entries).toHaveLength(1);
    expect(entries[0].error?.message).toBe("quota");
    expect(entries[0].report).toBe(true);
  });
});

describe("WorkspaceFolderlessError", () => {
  it("still reads as a missing file by its code", () => {
    const e = new WorkspaceFolderlessError(
      "/x/.tutorial.json",
      new Error("ENOENT")
    );
    expect(e.code).toBe("ENOENT");
    expect(isFolderlessWrite(e)).toBe(true);
    expect(isFolderlessWrite(new Error("ENOENT"))).toBe(false);
  });
});
