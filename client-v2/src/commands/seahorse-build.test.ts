// Spec client-v2-layout: after its removal Seahorse gets no handling of its
// own: its Python is a file the build server does not take. Outside
// `commands/build/`, whose folder name the spec-coverage gate
// skips; it mocks the utils barrel as `build/build.test.ts` does.
import { describe, expect, it, vi } from "vitest";

const PYTHON = "from seahorse.prelude import *";

const utils = vi.hoisted(() => ({
  PgExplorer: {
    getFileContent: vi.fn((): string | undefined => undefined),
    files: {} as Record<string, { content: string }>,
    currentWorkspaceId: "id-a",
    currentWorkspaceName: "a",
    getCurrentSrcPath: () => "/p/src/",
    getRelativePath: (path: string) => path.slice("/p/".length),
    getItemNameFromPath: (path: string) => path.split("/").pop() ?? "",
    PATHS: { ROOT_DIR_PATH: "/" },
  },
  PgCommon: { joinPaths: (...paths: string[]) => paths.join("") },
  PgGlobal: { update: vi.fn() },
  PgProgramInfo: {
    update: vi.fn(),
    getPkStr: () => "Pk11111111111111",
    uuid: "u-a",
  },
  PgServer: { build: vi.fn() },
  PgTerminal: {
    println: vi.fn(),
    info: (text: string) => text,
    success: (text: string) => text,
    warning: (text: string) => text,
  },
  PgSettings: { build: { flags: {} } },
}));
vi.mock("../utils", async () => {
  const { PgLanguage } = await vi.importActual<
    typeof import("../utils/language")
  >("../utils/language");
  // Not `LANGUAGES`: it imports the utils barrel this file mocks
  PgLanguage.all = [
    { name: "Rust", extensions: ["rs"] },
    { name: "Python", extensions: ["py"] },
  ] as never;
  return Object.assign(utils, { PgLanguage });
});
vi.mock("../views/sidebar/assistant/bridge/build-output", () => ({
  PgBuildOutput: { set: vi.fn() },
}));

const { build } = await import("./build/build");

describe("client-v2-layout: Building a Seahorse project", () => {
  it("refuses it as a src/ with no Rust source, asking nothing of the server", async () => {
    utils.PgExplorer.files = { "/p/src/fizzbuzz.py": { content: PYTHON } };

    await expect(
      (build.handle as (input: { signal: AbortSignal }) => Promise<unknown>)({
        signal: new AbortController().signal,
      })
    ).rejects.toThrow("Couldn't find any Rust files.");
    expect(utils.PgServer.build).not.toHaveBeenCalled();
  });
});
