// Build's refusal of a Seahorse project (spec client-v2-layout). Outside
// `commands/build/`, whose folder name the spec-coverage gate skips; it
// mocks the utils barrel as `build/build.test.ts` does.
import { beforeEach, expect, it, vi } from "vitest";

const utils = vi.hoisted(() => ({
  PgExplorer: {
    getFileContent: vi.fn((): string | undefined => undefined),
    currentWorkspaceId: "p",
    files: {
      "/p/src/fizzbuzz.py": { content: "from seahorse.prelude import *" },
    } as Record<string, { content: string }>,
    getCurrentSrcPath: () => "/p/src/",
  },
  PgGlobal: { update: vi.fn() },
  PgProgramInfo: { update: vi.fn() },
  PgServer: { build: vi.fn() },
  PgTerminal: { println: vi.fn(), info: (text: string) => text },
}));
vi.mock("../utils", () => utils);
vi.mock("../views/sidebar/assistant/bridge/build-output", () => ({
  PgBuildOutput: { set: vi.fn() },
}));

const { build } = await import("./build/build");
const { initTelemetry, memoryProvider } = await import(
  "../shared/lib/telemetry"
);

beforeEach(() => vi.clearAllMocks());

it("client-v2-layout: Building a saved Seahorse project", async () => {
  const tracked = memoryProvider();
  initTelemetry({ providers: [tracked] });

  await expect(
    (build.handle as (input: { signal: AbortSignal }) => Promise<unknown>)({
      signal: new AbortController().signal,
    })
  ).rejects.toThrow(
    "Seahorse is no longer supported, so this project can't be built here. Your files are kept: Export downloads them."
  );
  expect(utils.PgServer.build).not.toHaveBeenCalled();
  expect(utils.PgGlobal.update).not.toHaveBeenCalled();
  expect(tracked.events.filter((e) => e.name.startsWith("build_"))).toEqual([]);
  // Deploy reads it, and must not go on with an older binary
  expect(utils.PgProgramInfo.update).toHaveBeenCalledWith({
    lastBuildFailed: true,
  });
});

it("refuses a Seahorse project with an empty lib.rs as Seahorse, not as empty", async () => {
  utils.PgExplorer.getFileContent.mockReturnValue("");
  utils.PgExplorer.files["/p/src/lib.rs"] = { content: "" };

  await expect(
    (build.handle as (input: { signal: AbortSignal }) => Promise<unknown>)({
      signal: new AbortController().signal,
    })
  ).rejects.toMatchObject({ unsupported: true });
  expect(utils.PgServer.build).not.toHaveBeenCalled();
});
