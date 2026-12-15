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
  workspace: "project-a" as string | undefined,
  endpoint: "https://selected.test",
  /** What a build does to the program info */
  onBuild: () => undefined as void,
}));

const build = vi.hoisted(() => vi.fn(async () => env.onBuild()));
/** The selected connection, which the feature read must be given */
const connection = vi.hoisted(() => ({
  cluster: "selected",
  get rpcEndpoint() {
    return env.endpoint;
  },
}));
const fetchIsOldSbpfRefused = vi.hoisted(() =>
  vi.fn<(connection: unknown) => Promise<boolean>>(async () => {
    if (env.refused instanceof Error) throw env.refused;
    return env.refused;
  })
);
const println = vi.hoisted(() => vi.fn());

vi.mock("../../utils", () => ({
  PgCommand: { build: { execute: build } },
  PgConnection: { current: connection },
  PgExplorer: {
    get currentWorkspaceId() {
      return env.workspace;
    },
  },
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
  const { isOldSbpf, isProgramElf, sbpfVersionOf } = await importOriginal<
    typeof import("@/entities/program-binary")
  >();
  return { isOldSbpf, isProgramElf, sbpfVersionOf, fetchIsOldSbpfRefused };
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

beforeEach(() => {
  env.importedBytes = undefined;
  env.uuid = "uuid-a";
  env.lastBuildFailed = false;
  env.serverBuilds = [];
  env.refused = true;
  env.workspace = "project-a";
  env.endpoint = "https://selected.test";
  env.onBuild = () => undefined;
  build.mockClear();
  println.mockClear();
  fetchIsOldSbpfRefused.mockClear();
});

/** The warning lines the check printed */
const warnings = () => println.mock.calls.map(([line]) => line as string);

describe("client-v2-deploy: A v3 build", () => {
  it("goes on without building again or reading the cluster", async () => {
    env.serverBuilds = [elfOf(3)];

    expect(await runCheck()).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
    expect(fetchIsOldSbpfRefused).not.toHaveBeenCalled();
  });
});

describe("client-v2-deploy: A build the server no longer holds", () => {
  it("warns, builds again and checks the new build", async () => {
    env.serverBuilds = [notBuilt(), elfOf(3)];

    expect(await runCheck()).toBeUndefined();
    expect(build).toHaveBeenCalledTimes(1);
    expect(env.serverBuilds).toEqual([]);
    expect(warnings()).toEqual([
      "warning: Warning: The build server holds no binary for this program's build. Building it again.",
    ]);
  });
});

describe("client-v2-deploy: A build the cluster refuses", () => {
  it("warns with its version, builds again and checks the new build", async () => {
    env.serverBuilds = [elfOf(0), elfOf(3)];

    expect(await runCheck()).toBeUndefined();
    expect(build).toHaveBeenCalledTimes(1);
    expect(env.serverBuilds).toEqual([]);
    expect(warnings()).toEqual([
      "warning: Warning: This build is sBPF v0, which the cluster refuses. Building it again.",
    ]);
    expect(fetchIsOldSbpfRefused).toHaveBeenCalledWith(connection);
  });

  it("builds again after the last build failed and the new one succeeds", async () => {
    env.lastBuildFailed = true;
    env.serverBuilds = [elfOf(0), elfOf(3)];
    env.onBuild = () => void (env.lastBuildFailed = false);

    expect(await runCheck()).toBeUndefined();
  });
});

describe("client-v2-deploy: A cluster without SIMD-0500", () => {
  it("deploys the old build as it is", async () => {
    env.serverBuilds = [elfOf(0)];
    env.refused = false;

    expect(await runCheck()).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
  });
});

describe("client-v2-deploy: The cluster's feature cannot be read", () => {
  it("says so and builds again, as on a cluster that refuses", async () => {
    env.serverBuilds = [elfOf(0), elfOf(3)];
    env.refused = new Error("fetch failed");

    expect(await runCheck()).toBeUndefined();
    expect(build).toHaveBeenCalledTimes(1);
    expect(warnings()).toEqual([
      "warning: Warning: Could not read whether this cluster deploys sBPF v0; treating it as refused.",
      "warning: Warning: This build is sBPF v0, which the cluster may refuse. Building it again.",
    ]);
  });
});

describe("client-v2-deploy: The build server still builds old sBPF", () => {
  it("stops, naming the version and a server that builds v3", async () => {
    env.serverBuilds = [elfOf(0), elfOf(0)];

    const error = await runCheck();

    expect((error as Error).message).toBe(
      "The build server built the program as sBPF v0, which this cluster no longer deploys (SIMD-0500). Choose a build server that builds sBPF v3, such as the Solana Foundation's, then deploy again."
    );
  });
});

describe("client-v2-deploy: The build fails again", () => {
  it("stops with the build to fix", async () => {
    env.serverBuilds = [notBuilt()];
    env.onBuild = () => void (env.lastBuildFailed = true);

    const error = await runCheck();

    expect((error as Error).message).toBe(
      "The program did not build. Fix the build errors, then deploy again."
    );
  });
});

describe("client-v2-deploy: The new build holds no binary", () => {
  it("stops and asks for another build", async () => {
    env.serverBuilds = [notBuilt(), notBuilt()];

    const error = await runCheck();

    expect((error as Error).message).toBe(
      "The build server holds no binary for the build it just made. Build again, then deploy."
    );
  });
});

describe("client-v2-deploy: The build server answers with no program binary", () => {
  it("stops before building or deploying", async () => {
    env.serverBuilds = [new TextEncoder().encode("<html>busy</html>")];

    const error = await runCheck();

    expect((error as Error).message).toMatch(
      /^The build server answered with something that is not a program binary/
    );
    expect(build).not.toHaveBeenCalled();
  });
});

describe("client-v2-deploy: An imported sBPF v0 program", () => {
  it("stops without building, naming --arch v3", async () => {
    env.importedBytes = elfOf(0);

    const error = await runCheck();

    expect((error as Error).message).toBe(
      "The imported program is sBPF v0, which this cluster no longer deploys (SIMD-0500). Build it with `cargo build-sbf --arch v3` and import it again."
    );
    expect(build).not.toHaveBeenCalled();
  });

  it("says the refusal was not checked when the feature cannot be read", async () => {
    env.importedBytes = elfOf(1);
    env.refused = new Error("fetch failed");

    const error = await runCheck();

    expect((error as Error).message).toMatch(
      /^The imported program is sBPF v1, which this cluster may not deploy \(SIMD-0500; its feature could not be read\)/
    );
  });
});

describe("client-v2-deploy: A binary that is not an ELF", () => {
  it("lets an imported binary the check cannot read go on", async () => {
    env.importedBytes = new Uint8Array(10);

    expect(await runCheck()).toBeUndefined();
    expect(fetchIsOldSbpfRefused).not.toHaveBeenCalled();
  });
});

describe("client-v2-deploy: The project or network changes during the check", () => {
  it("stops when another project opens while the build runs", async () => {
    env.serverBuilds = [notBuilt(), elfOf(3)];
    env.onBuild = () => {
      env.workspace = "project-b";
      env.uuid = "uuid-b";
    };

    expect(await runCheck()).toMatchObject({
      message:
        "The project changed while the deploy checked its binary. Open the project to deploy, then deploy again.",
    });
  });

  it("stops when the network changes while the cluster is read", async () => {
    env.serverBuilds = [elfOf(0)];
    fetchIsOldSbpfRefused.mockImplementationOnce(async () => {
      env.endpoint = "https://other.test";
      return false;
    });

    expect(await runCheck()).toMatchObject({
      message:
        "The network changed while the deploy checked its binary. Deploy again.",
    });
  });

  it("stops on the move rather than on what the check found", async () => {
    env.importedBytes = elfOf(0);
    fetchIsOldSbpfRefused.mockImplementationOnce(async () => {
      env.endpoint = "https://other.test";
      return true;
    });

    expect(await runCheck()).toMatchObject({
      message:
        "The network changed while the deploy checked its binary. Deploy again.",
    });
  });
});

describe("commands/deploy/check-binary", () => {
  it.each([
    [1, "refused"],
    [2, "refused"],
    [0x20, "refused"],
    [3, "deployable"],
    [4, "deployable"],
  ])("judges an imported sBPF flag %i as %s", async (flags, verdict) => {
    env.importedBytes = elfOf(flags);

    const error = await runCheck();

    expect(error === undefined ? "deployable" : "refused").toBe(verdict);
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

  it("stops with the build's own refusal when building again throws", async () => {
    const refusal = new Error("Sign in to build");
    env.serverBuilds = [notBuilt()];
    build.mockRejectedValueOnce(refusal);

    expect(await runCheck()).toBe(refusal);
  });
});
