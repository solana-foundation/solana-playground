// A file of its own: `src/commands/` is a runtime module the UI move rule
// never touches, so its tests stay out of the modules (AGENTS.md)
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PgServerError } from "../../utils/server-error";

/** What each test sets: the program, the server's builds, the cluster */
const env = vi.hoisted(() => ({
  importedBytes: undefined as Uint8Array | undefined,
  uuid: undefined as string | undefined,
  lastBuildFailed: false,
  /** What `PgServer.deploy` answers, one entry per call */
  serverBuilds: [] as Array<Uint8Array | Error>,
  /** Whether the cluster's SIMD-0500 feature is active; an `Error` fails the read */
  refused: true as boolean | Error,
  /** What a build does to the program info */
  onBuild: () => undefined as void,
}));

const build = vi.hoisted(() => vi.fn(async () => env.onBuild()));
const println = vi.hoisted(() => vi.fn());

vi.mock("../../utils", () => ({
  PgCommand: { build: { execute: build } },
  PgConnection: { current: {} },
  PgProgramInfo: {
    get importedProgram() {
      return env.importedBytes && { bytes: env.importedBytes };
    },
    get uuid() {
      return env.uuid;
    },
    get lastBuildFailed() {
      return env.lastBuildFailed;
    },
  },
  PgServer: {
    deploy: vi.fn(async () => {
      const next = env.serverBuilds.shift();
      if (next === undefined) throw new Error("no build stubbed");
      if (next instanceof Error) throw next;
      return next;
    }),
  },
  PgTerminal: { warning: (text: string) => `warning: ${text}`, println },
}));

vi.mock("@/entities/program-binary", async (importOriginal) => {
  const { FIRST_DEPLOYABLE_SBPF_VERSION, sbpfVersionOf } = await importOriginal<
    typeof import("@/entities/program-binary")
  >();
  return {
    FIRST_DEPLOYABLE_SBPF_VERSION,
    sbpfVersionOf,
    fetchIsOldSbpfRefused: async () => {
      if (env.refused instanceof Error) throw env.refused;
      return env.refused;
    },
  };
});

/** A 64-bit ELF header that declares sBPF `version` */
const elfOf = (version: number) => {
  const bytes = new Uint8Array(64);
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  new DataView(bytes.buffer).setUint32(48, version, true);
  return bytes;
};

const notBuilt = () =>
  new PgServerError({
    url: "https://server.test/deploy/u",
    status: 500,
    body: "Program is not built",
  });

/** Run the check and return what it ended with: `undefined` or its error */
const runCheck = async () => {
  const { checkBinary } = await import("./check-binary");
  return checkBinary().then(
    () => undefined,
    (e: unknown) => e
  );
};

describe("commands/deploy/check-binary", () => {
  beforeEach(() => {
    env.importedBytes = undefined;
    env.uuid = "uuid-a";
    env.lastBuildFailed = false;
    env.serverBuilds = [];
    env.refused = true;
    env.onBuild = () => undefined;
    build.mockClear();
    println.mockClear();
  });

  it("client-v2-deploy: A v3 build", async () => {
    env.serverBuilds = [elfOf(3)];

    expect(await runCheck()).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
  });

  it("client-v2-deploy: A build the server no longer holds", async () => {
    env.serverBuilds = [notBuilt(), elfOf(3)];

    expect(await runCheck()).toBeUndefined();
    expect(build).toHaveBeenCalledTimes(1);
    expect(println).toHaveBeenCalledWith(
      expect.stringMatching(
        /^warning: Warning: The build server no longer holds/
      ),
      { noColor: true }
    );
  });

  it("client-v2-deploy: A build from before sBPF v3", async () => {
    env.serverBuilds = [elfOf(0), elfOf(3)];

    expect(await runCheck()).toBeUndefined();
    expect(build).toHaveBeenCalledTimes(1);
    expect(println).toHaveBeenCalledWith(
      expect.stringMatching(/^warning: Warning: This build is from before/),
      { noColor: true }
    );
  });

  it("client-v2-deploy: A cluster without SIMD-0500", async () => {
    env.serverBuilds = [elfOf(0)];
    env.refused = false;

    expect(await runCheck()).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
  });

  it("client-v2-deploy: The cluster's feature cannot be read", async () => {
    env.serverBuilds = [elfOf(0), elfOf(3)];
    env.refused = new Error("fetch failed");

    expect(await runCheck()).toBeUndefined();
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("client-v2-deploy: The build server still builds old sBPF", async () => {
    env.serverBuilds = [elfOf(0), elfOf(0)];

    const error = await runCheck();

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(
      /^The build server built the program as sBPF v0, .*Choose a build server that builds sBPF v3/
    );
  });

  it("client-v2-deploy: The build fails again", async () => {
    env.serverBuilds = [notBuilt()];
    env.onBuild = () => void (env.lastBuildFailed = true);

    const error = await runCheck();

    expect((error as Error).message).toMatch(/^The program did not build/);
  });

  it("lets other server failures through", async () => {
    const failure = new PgServerError({
      url: "https://server.test/deploy/u",
      status: 503,
      body: "busy",
    });
    env.serverBuilds = [failure];

    expect(await runCheck()).toBe(failure);
    expect(build).not.toHaveBeenCalled();
  });

  it("client-v2-deploy: An imported sBPF v0 program", async () => {
    env.importedBytes = elfOf(0);

    const error = await runCheck();

    expect((error as Error).message).toMatch(
      /^The imported program is sBPF v0, .*--arch v3/
    );
    expect(build).not.toHaveBeenCalled();
  });

  it("client-v2-deploy: A binary that is not an ELF", async () => {
    env.importedBytes = elfOf(3);
    expect(await runCheck()).toBeUndefined();

    env.importedBytes = new Uint8Array(10);
    expect(await runCheck()).toBeUndefined();
  });
});
