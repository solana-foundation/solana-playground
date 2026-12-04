// The `build` command's refusal of an empty program file (Spec 09): it
// names the file and sends nothing; and its stop, which keeps nothing. A file of its own, since it mocks the
// utils barrel the command reaches the explorer and the server through.
import { beforeEach, describe, expect, it, vi } from "vitest";

const utils = vi.hoisted(() => ({
  PgExplorer: {
    getFileContent: vi.fn<(path: string) => string | undefined>(),
    files: {} as Record<string, { content: string }>,
    currentWorkspaceId: "id-a" as string | undefined,
    currentWorkspaceName: "a" as string | undefined,
    getCurrentSrcPath: () => "/p/src/",
    getRelativePath: (path: string) => path.slice("/p/".length),
    getItemNameFromPath: (path: string) => path.split("/").pop() ?? "",
    PATHS: { ROOT_DIR_PATH: "/" },
  },
  PgCommon: { joinPaths: (...paths: string[]) => paths.join("") },
  PgPackage: { import: vi.fn() },
  PgGlobal: { update: vi.fn() },
  PgProgramInfo: {
    update: vi.fn(),
    getPkStr: () => "Pk11111111111111",
    uuid: "u-a" as string | undefined,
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
vi.mock("../../utils", async () => {
  const { PgLanguage } = await vi.importActual<
    typeof import("../../utils/language")
  >("../../utils/language");
  // Not `LANGUAGES`: it imports the utils barrel this file mocks
  PgLanguage.all = [
    { name: "Rust", extensions: ["rs"] },
    { name: "Python", extensions: ["py"] },
  ] as never;
  return Object.assign(utils, { PgLanguage });
});
vi.mock("../../views/sidebar/assistant/bridge/build-output", () => ({
  PgBuildOutput: { set: vi.fn() },
}));

const { build } = await import("./build");
const { PgBuildOutput } = await import(
  "../../views/sidebar/assistant/bridge/build-output"
);
const { isStopped } = await import("../../utils/stopped");
const { clearBuildRefused, isBuildRefused, markBuildRefused } = await import(
  "./refused-build"
);
const { initTelemetry, memoryProvider, resetTelemetry } = await import(
  "../../shared/lib/telemetry"
);

/** Runs the command's handler as the command manager would */
const run = (signal = new AbortController().signal) =>
  (build.handle as (input: { signal: AbortSignal }) => Promise<unknown>)({
    signal,
  });

const PROGRAM = "use anchor_lang::prelude::*;";

describe("commands/build/build", () => {
  let tracked: ReturnType<typeof memoryProvider>;

  beforeEach(() => {
    vi.clearAllMocks();
    utils.PgExplorer.files = {};
    utils.PgExplorer.currentWorkspaceId = "id-a";
    utils.PgExplorer.currentWorkspaceName = "a";
    utils.PgProgramInfo.uuid = "u-a";
    resetTelemetry();
    tracked = memoryProvider();
    initTelemetry({ providers: [tracked] });
  });

  /** The build events sent, as `[name, params]` */
  const buildEvents = () =>
    tracked.events
      .filter((event) => event.name.startsWith("build_"))
      .map((event) => [event.name, event.params]);

  it.each([
    ["empty", ""],
    ["only whitespace", " \n\n\t"],
  ])("sends nothing when lib.rs is %s", async (_, content) => {
    utils.PgExplorer.getFileContent.mockReturnValue(content);

    await expect(run()).rejects.toMatchObject({
      message:
        "lib.rs is empty. Write a program, or ask the assistant for one.",
      emptyFile: "src/lib.rs",
    });
    expect(utils.PgExplorer.getFileContent).toHaveBeenCalledWith("src/lib.rs");
    expect(utils.PgServer.build).not.toHaveBeenCalled();
    expect(utils.PgGlobal.update).not.toHaveBeenCalled();
    expect(buildEvents()).toEqual([]);
    // Deploy reads it, and must not go on with the old binary
    expect(utils.PgProgramInfo.update).toHaveBeenCalledWith({
      lastBuildFailed: true,
    });
  });

  // A Python project has no lib.rs; it goes on to the build as before
  it("builds a project with no lib.rs", async () => {
    utils.PgExplorer.getFileContent.mockReturnValue(undefined);

    // No source files in the stub, so the build stops at its own check
    await expect(run()).rejects.toThrow("Couldn't find any Rust files.");
    expect(utils.PgGlobal.update).toHaveBeenCalledWith({ buildLoading: true });
  });

  // The build server refuses the whole request over one path it does not take
  describe("client-v2-program-build: A file in src/ that is not a source", () => {
    it("sends only the Rust sources of src/", async () => {
      utils.PgExplorer.getFileContent.mockReturnValue(PROGRAM);
      utils.PgExplorer.files = {
        "/p/src/lib.rs": { content: PROGRAM },
        "/p/src/notes.txt": { content: "hi" },
      };
      utils.PgServer.build.mockResolvedValue({ stderr: "", idl: undefined });

      await run();

      const [{ files }] = utils.PgServer.build.mock.calls[0];
      expect(files.map(([path]: [string]) => path)).toEqual(["/src/lib.rs"]);
    });
  });

  it("refuses a src/ with no Rust source without asking the server", async () => {
    utils.PgExplorer.getFileContent.mockReturnValue(undefined);
    utils.PgExplorer.files = { "/p/src/program.txt": { content: "x = 1" } };

    await expect(run()).rejects.toThrow("Couldn't find any Rust files.");
    expect(utils.PgServer.build).not.toHaveBeenCalled();
  });

  // Spec 13's variants are for the terminal's own lines, not the compiler's
  it("prints the compiler's output with no variant", async () => {
    utils.PgExplorer.getFileContent.mockReturnValue(PROGRAM);
    utils.PgExplorer.files = { "/p/src/lib.rs": { content: PROGRAM } };
    utils.PgServer.build.mockResolvedValue({
      stderr: "Compiling probe v0.1.0",
      idl: undefined,
      uuid: undefined,
    });

    await run();

    const output = utils.PgTerminal.println.mock.calls.at(-1)?.[0];
    expect(output).toContain("Compiling probe");
    expect(output).not.toContain("\x1b");
  });

  // Spec client-v2-idl-build-guide: "A build without an IDL keeps the IDL the browser holds"
  describe("idl", () => {
    beforeEach(() => {
      utils.PgExplorer.getFileContent.mockReturnValue(PROGRAM);
      utils.PgExplorer.files = { "/p/src/lib.rs": { content: PROGRAM } };
    });

    it("keeps the held IDL when the build returns none", async () => {
      // eslint-disable-next-line unicorn/no-null -- the build response carries `null` for no IDL
      utils.PgServer.build.mockResolvedValue({ stderr: "", idl: null });

      await run();

      expect(utils.PgProgramInfo.update).toHaveBeenCalledTimes(1);
      expect(utils.PgProgramInfo.update.mock.calls[0][0]).not.toHaveProperty(
        "idl"
      );
    });

    it("replaces the held IDL with the one the build returns", async () => {
      const idl = {
        address: "",
        metadata: { name: "b", version: "0.1.0", spec: "0.1.0" },
        instructions: [],
      };
      utils.PgServer.build.mockResolvedValue({ stderr: "", idl });

      await run();

      expect(utils.PgProgramInfo.update).toHaveBeenCalledWith(
        expect.objectContaining({ idl })
      );
    });
  });

  describe("stopped", () => {
    beforeEach(() => {
      utils.PgExplorer.getFileContent.mockReturnValue(PROGRAM);
      utils.PgExplorer.files = { "/p/src/lib.rs": { content: PROGRAM } };
    });

    // Spec 13: a stop aborts the request and nothing about the project moves
    it("aborts the request and keeps the project as it was", async () => {
      const stop = new AbortController();
      utils.PgServer.build.mockImplementation(
        (_req: unknown, opts: { signal: AbortSignal }) =>
          new Promise((_, rej) =>
            opts.signal.addEventListener("abort", () =>
              rej(new Error("Server request failed: aborted"))
            )
          )
      );

      const built = run(stop.signal);
      await vi.waitFor(() => expect(utils.PgServer.build).toHaveBeenCalled());
      stop.abort();
      const err = await built.catch((e: unknown) => e);

      expect(isStopped(err)).toBe(true);
      expect((err as Error).message).toBe("Stopped.");
      expect(utils.PgProgramInfo.update).not.toHaveBeenCalled();
      expect(PgBuildOutput.set).not.toHaveBeenCalled();
      expect(utils.PgGlobal.update).toHaveBeenLastCalledWith({
        buildLoading: false,
      });
      // A stop is no outcome: the build reads as started, never failed
      expect(buildEvents()).toEqual([
        ["build_started", { framework: "anchor" }],
      ]);
    });

    it("drops a reply that arrives after the stop", async () => {
      const stop = new AbortController();
      utils.PgServer.build.mockImplementation(async () => {
        stop.abort();
        return { stderr: "Finished release", uuid: "u", idl: null };
      });

      const err = await run(stop.signal).catch((e: unknown) => e);

      expect(isStopped(err)).toBe(true);
      expect(utils.PgProgramInfo.update).not.toHaveBeenCalled();
      expect(PgBuildOutput.set).not.toHaveBeenCalled();
      expect(buildEvents()).toEqual([
        ["build_started", { framework: "anchor" }],
      ]);
    });

    it("still fails a request that fails without a stop", async () => {
      utils.PgServer.build.mockRejectedValue(
        new Error("Server request failed")
      );

      const err = await run().catch((e: unknown) => e);

      expect(isStopped(err)).toBe(false);
      expect((err as Error).message).toBe("Server request failed");
      expect(utils.PgProgramInfo.update).toHaveBeenCalledWith({
        lastBuildFailed: true,
      });
    });
    // A refusal for sign-in never reached the compiler: the saved verdict
    // stays what it was, so a reload does not show a failed build
    it("keeps the saved verdict when the build is refused for sign-in", async () => {
      utils.PgServer.build.mockRejectedValue(
        Object.assign(new Error("Sign in with GitHub to build."), {
          reason: "signed-out",
        })
      );

      const err = await run().catch((e: unknown) => e);

      expect((err as Error).message).toBe("Sign in with GitHub to build.");
      expect(utils.PgProgramInfo.update).not.toHaveBeenCalled();
    });
    // The kept verdict may be a pass for older code, so Deploy must know the
    // current source never built
    it("marks the project when sign-in refuses its build", async () => {
      utils.PgServer.build.mockRejectedValue(
        Object.assign(new Error("Sign in with GitHub to build."), {
          reason: "signed-out",
        })
      );

      await run().catch(() => undefined);

      expect(isBuildRefused("id-a")).toBe(true);
      expect(isBuildRefused("id-b")).toBe(false);
    });

    // busy-build-refusals: a busy service never reached the compiler either,
    // so Deploy is told this source never built, as for sign-in
    it("keeps the saved verdict and marks the project when a busy service refuses its build", async () => {
      utils.PgServer.build.mockRejectedValue(
        Object.assign(new Error("You already have a build running."), {
          answered: true,
          status: 429,
          retryAfterSeconds: 15,
        })
      );

      const err = await run().catch((e: unknown) => e);

      expect((err as Error).message).toBe("You already have a build running.");
      expect(utils.PgProgramInfo.update).not.toHaveBeenCalled();
      expect(isBuildRefused("id-a")).toBe(true);
      clearBuildRefused("id-a");
    });

    it("clears the mark once a build reaches the compiler", async () => {
      markBuildRefused("id-a");
      utils.PgServer.build.mockResolvedValue({
        stderr: "error: could not compile `p`",
        uuid: "u",
        idl: null,
      });

      await run();

      expect(isBuildRefused("id-a")).toBe(false);
    });

    // A refusal in one project says nothing about another: building the open
    // project must not let Deploy reuse the other's binary
    it("keeps another project's mark when this one builds", async () => {
      markBuildRefused("id-b");
      utils.PgServer.build.mockResolvedValue({
        stderr: "",
        uuid: "u",
        idl: null,
      });

      await run();

      expect(isBuildRefused("id-b")).toBe(true);
      clearBuildRefused("id-b");
    });

    it("keeps another project's mark when this one fails to compile", async () => {
      markBuildRefused("id-b");
      utils.PgServer.build.mockRejectedValue(new Error("boom"));

      await run().catch(() => undefined);

      expect(isBuildRefused("id-b")).toBe(true);
      clearBuildRefused("id-b");
    });
  });

  describe("another project opened during the build", () => {
    beforeEach(() => {
      utils.PgExplorer.getFileContent.mockReturnValue(PROGRAM);
      utils.PgExplorer.files = { "/p/src/lib.rs": { content: PROGRAM } };
    });

    // Seahorse loads its compiler before the request goes out: a project
    // opened meanwhile must not lend its identity to this build's audit row
    it("sends the project the build started in", async () => {
      utils.PgExplorer.getFileContent.mockReturnValue(undefined);
      utils.PgExplorer.files = {
        "/p/src/fizz.py": { content: "from seahorse.prelude import *" },
      };
      utils.PgPackage.import.mockImplementation(async () => {
        utils.PgExplorer.currentWorkspaceId = "id-b";
        utils.PgExplorer.currentWorkspaceName = "b";
        utils.PgProgramInfo.uuid = "u-b";
        return {
          compileSeahorse: () => ["/src/lib.rs", "# [program] mod fizz {}"],
        };
      });
      utils.PgServer.build.mockResolvedValue({
        stderr: "",
        uuid: "u",
      });

      await run();

      expect(utils.PgServer.build).toHaveBeenCalledWith(
        expect.objectContaining({
          project: { id: "id-a", name: "a" },
          uuid: "u-a",
        }),
        expect.anything()
      );
    });

    it.each([
      // eslint-disable-next-line unicorn/no-null -- the build response carries `null` for no IDL
      ["a reply", async () => ({ stderr: "Finished release", idl: null })],
      [
        "a failed compile",
        // eslint-disable-next-line unicorn/no-null -- the build response carries `null` for no IDL
        async () => ({ stderr: "error: could not compile `solpg`", idl: null }),
      ],
      [
        "a failure",
        async () => {
          throw new Error("Server request failed");
        },
      ],
    ])(
      "leaves that project's info alone on %s, and says its result was dropped",
      async (_, answer) => {
        utils.PgServer.build.mockImplementation(async () => {
          utils.PgExplorer.currentWorkspaceId = "id-b";
          utils.PgExplorer.currentWorkspaceName = "b";
          return answer();
        });

        await run().catch(() => undefined);

        expect(utils.PgProgramInfo.update).not.toHaveBeenCalled();
        expect(PgBuildOutput.set).not.toHaveBeenCalled();
        // Deploy's guard cannot see this verdict, so the user must hear of it
        expect(utils.PgTerminal.println).toHaveBeenCalledWith(
          expect.stringContaining('The result of building "a" was dropped')
        );
      }
    );

    it("keeps the result of a project renamed during its build", async () => {
      utils.PgServer.build.mockImplementation(async () => {
        utils.PgExplorer.currentWorkspaceName = "renamed";
        return { stderr: "", uuid: "u", idl: undefined };
      });

      await run();

      expect(utils.PgProgramInfo.update).toHaveBeenCalledWith(
        expect.objectContaining({ uuid: "u" })
      );
      expect(PgBuildOutput.set).toHaveBeenCalledWith("", "renamed");
    });
  });

  describe("events", () => {
    const NATIVE = "use solana_program::entrypoint;";

    beforeEach(() => {
      utils.PgExplorer.getFileContent.mockReturnValue(PROGRAM);
      utils.PgExplorer.files = { "/p/src/lib.rs": { content: PROGRAM } };
    });

    it("counts a build the compiler passed, with its IDL", async () => {
      utils.PgServer.build.mockResolvedValue({
        stderr: "Finished release",
        uuid: "u",
        idl: { instructions: [] },
      });

      await run();

      expect(buildEvents()).toEqual([
        ["build_started", { framework: "anchor" }],
        ["build_succeeded", { framework: "anchor", has_idl: true }],
      ]);
    });

    it("counts a native build that returned no IDL", async () => {
      utils.PgExplorer.files = { "/p/src/lib.rs": { content: NATIVE } };
      utils.PgServer.build.mockResolvedValue({
        stderr: "Finished release",
        uuid: undefined,
        idl: undefined,
      });

      await run();

      expect(buildEvents()).toEqual([
        ["build_started", { framework: "native" }],
        ["build_succeeded", { framework: "native", has_idl: false }],
      ]);
    });

    it("counts a compile error as a failed build", async () => {
      utils.PgServer.build.mockResolvedValue({
        stderr: "error[E0425]: x\nerror: could not compile `solpg`",
        uuid: undefined,
        idl: undefined,
      });

      await run();

      expect(buildEvents()).toEqual([
        ["build_started", { framework: "anchor" }],
        ["build_failed", { framework: "anchor", reason: "compile" }],
      ]);
    });

    it("sends one outcome when keeping the result throws after it", async () => {
      utils.PgServer.build.mockResolvedValue({
        stderr: "Finished release",
        uuid: "u",
        idl: undefined,
      });
      vi.mocked(PgBuildOutput.set).mockImplementationOnce(() => {
        throw new Error("storage full");
      });

      await expect(run()).rejects.toThrow("storage full");

      expect(buildEvents()).toEqual([
        ["build_started", { framework: "anchor" }],
        ["build_succeeded", { framework: "anchor", has_idl: false }],
      ]);
    });

    it("counts Seahorse's own compile error as compile", async () => {
      utils.PgExplorer.getFileContent.mockReturnValue(undefined);
      utils.PgExplorer.files = {
        "/p/src/fizz.py": { content: "from seahorse.prelude import *" },
      };
      utils.PgPackage.import.mockResolvedValue({ compileSeahorse: () => [] });

      await expect(run()).rejects.toThrow("Seahorse compile failed");

      expect(utils.PgServer.build).not.toHaveBeenCalled();
      expect(buildEvents()).toEqual([
        ["build_started", { framework: "seahorse" }],
        ["build_failed", { framework: "seahorse", reason: "compile" }],
      ]);
    });

    // By shape, as `buildFailureOf` reads a `PgServerError`
    it.each([
      ["network", { answered: false }],
      ["server", { answered: true }],
      ["server", {}],
    ])("counts a refused request as %s", async (reason, shape) => {
      utils.PgServer.build.mockRejectedValue(
        Object.assign(new Error("Server request failed"), shape)
      );

      await run().catch(() => undefined);

      expect(buildEvents()).toEqual([
        ["build_started", { framework: "anchor" }],
        ["build_failed", { framework: "anchor", reason }],
      ]);
    });

    // The proxy answered 401: the build started, so it still ends in an outcome
    it("counts a sign-in refusal as server", async () => {
      utils.PgServer.build.mockRejectedValue(
        Object.assign(new Error("Sign in with GitHub to build."), {
          answered: true,
          reason: "signed-out",
        })
      );

      await run().catch(() => undefined);

      expect(buildEvents()).toEqual([
        ["build_started", { framework: "anchor" }],
        ["build_failed", { framework: "anchor", reason: "server" }],
      ]);
      clearBuildRefused("id-a");
    });

    // client-v2-build: A build turned away as busy is counted as busy
    it.each([429, 503])(
      "counts a %i with Retry-After as busy",
      async (status) => {
        utils.PgServer.build.mockRejectedValue(
          Object.assign(new Error("The build server is busy."), {
            answered: true,
            status,
            retryAfterSeconds: 30,
          })
        );

        await run().catch(() => undefined);

        expect(buildEvents()).toEqual([
          ["build_started", { framework: "anchor" }],
          ["build_failed", { framework: "anchor", reason: "busy" }],
        ]);
        clearBuildRefused("id-a");
      }
    );

    it("counts a 503 without Retry-After as server", async () => {
      utils.PgServer.build.mockRejectedValue(
        Object.assign(new Error("Server request failed"), {
          answered: true,
          status: 503,
        })
      );

      await run().catch(() => undefined);

      expect(buildEvents()).toEqual([
        ["build_started", { framework: "anchor" }],
        ["build_failed", { framework: "anchor", reason: "server" }],
      ]);
    });
  });
});

describe("commands/build/build frameworkOf", () => {
  it.each([
    ["seahorse", [["/src/fizz.py", "from seahorse.prelude import *"]]],
    ["anchor", [["/src/lib.rs", "use anchor_lang::prelude::*;"]]],
    ["native", [["/src/lib.rs", "use solana_program::entrypoint;"]]],
    ["native", [["/src/lib.rs", "// not anchor_lang, a native program"]]],
    [
      "seahorse",
      [
        ["/src/fizz.py", "from seahorse.prelude import *"],
        ["/src/lib.rs", "use anchor_lang::prelude::*;"],
      ],
    ],
  ] as const)("reads %s", async (framework, files) => {
    const { frameworkOf } = await import("./build");
    expect(frameworkOf(files.map(([p, c]) => [p, c]))).toBe(framework);
  });
});
