// A file of its own: `src/commands/` is a runtime module the UI move rule
// never touches, so its tests stay out of the modules (AGENTS.md)
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PgServerError } from "../../utils/server-error";
import { StoppedError } from "../../utils/stopped";

/** What each test sets: the program, the server's builds, the cluster */
const env = vi.hoisted(() => ({
  importedBytes: undefined as Uint8Array | undefined,
  uuid: undefined as string | undefined,
  lastBuildFailed: false,
  /** What `PgServer.deploy` answers, one entry per call */
  serverBuilds: [] as Array<Uint8Array | Error>,
  /** The `uuid` of each download, in order */
  downloads: [] as string[],
  /** Whether the cluster's SIMD-0500 feature is active; an `Error` fails the read */
  refused: true as boolean | Error,
  workspace: "project-a" as string | undefined,
  deployState: "ready" as string,
  /** What a download does first, such as opening another project */
  onDownload: () => undefined as void,
  endpoint: "https://selected.test",
}));

/** A build the check must never start: the user builds from the Build step */
const build = vi.hoisted(() => vi.fn());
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
const log = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../../utils", () => ({
  PgCommand: { build: { execute: build } },
  PgConnection: { current: connection },
  PgGlobal: {
    get deployState() {
      return env.deployState;
    },
  },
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
    deploy: vi.fn(async (uuid: string) => {
      env.downloads.push(uuid);
      env.onDownload();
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

vi.mock("@/shared/lib/logger", async (importOriginal) => {
  const { toError } = await importOriginal<
    typeof import("@/shared/lib/logger")
  >();
  return { toError, createLogger: () => log };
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

/** The bytes the handler would take for the build `uuid` */
const takeChecked = async (uuid: string) => {
  const { takeCheckedBinary } = await import("./check-binary");
  return takeCheckedBinary(uuid);
};

beforeEach(async () => {
  env.importedBytes = undefined;
  env.uuid = "uuid-a";
  env.lastBuildFailed = false;
  env.serverBuilds = [];
  env.downloads = [];
  env.refused = true;
  env.workspace = "project-a";
  env.deployState = "ready";
  env.onDownload = () => undefined;
  env.endpoint = "https://selected.test";
  build.mockClear();
  println.mockClear();
  fetchIsOldSbpfRefused.mockClear();
  Object.values(log).forEach((spy) => spy.mockClear());
  // No bytes a test left behind reach the next one
  await takeChecked("");
});

/** The warning lines the check printed */
const warnings = () => println.mock.calls.map(([line]) => line as string);

describe("client-v2-deploy: A v3 build", () => {
  it("goes on without building again or reading the cluster", async () => {
    env.serverBuilds = [elfOf(3)];

    expect(await runCheck()).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
    expect(fetchIsOldSbpfRefused).not.toHaveBeenCalled();
    expect(env.downloads).toEqual(["uuid-a"]);
  });

  it("hands the checked bytes to the upload once, so they are not downloaded twice", async () => {
    const bytes = elfOf(3);
    env.serverBuilds = [bytes];

    await runCheck();

    expect(await takeChecked("uuid-a")).toBe(bytes);
    expect(await takeChecked("uuid-a")).toBeUndefined();
  });

  it("hands nothing over for another build", async () => {
    env.serverBuilds = [elfOf(3)];

    await runCheck();

    expect(await takeChecked("uuid-b")).toBeUndefined();
  });

  it("goes on after the last build failed when the last good build is v3", async () => {
    env.lastBuildFailed = true;
    env.serverBuilds = [elfOf(3)];

    expect(await runCheck()).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
    expect(env.serverBuilds).toEqual([]);
  });
});

describe("client-v2-deploy: A build the server no longer holds", () => {
  it("stops without building, asking for a build first", async () => {
    env.serverBuilds = [notBuilt()];

    expect(await runCheck()).toMatchObject({
      message:
        "The build server no longer holds this program's build. Build it again, then deploy.",
    });
    expect(build).not.toHaveBeenCalled();
    expect(await takeChecked("uuid-a")).toBeUndefined();
  });
});

describe("client-v2-deploy: A build the cluster refuses", () => {
  it("stops without building, naming the version and a server that builds v3", async () => {
    env.serverBuilds = [elfOf(0)];

    expect(await runCheck()).toMatchObject({
      message:
        "This build is sBPF v0, which this cluster no longer deploys (SIMD-0500). Build it again, then deploy; if the new build is still sBPF v0, choose a build server that builds sBPF v3, such as the Solana Foundation's.",
    });
    expect(build).not.toHaveBeenCalled();
    expect(fetchIsOldSbpfRefused).toHaveBeenCalledWith(connection);
    expect(await takeChecked("uuid-a")).toBeUndefined();
  });

  it("stops after the last build failed too, rather than deploying the refused build", async () => {
    env.lastBuildFailed = true;
    env.serverBuilds = [elfOf(0)];

    expect(await runCheck()).toMatchObject({
      message: expect.stringMatching(/^This build is sBPF v0/),
    });
    expect(build).not.toHaveBeenCalled();
    expect(env.serverBuilds).toEqual([]);
  });
});

describe("client-v2-deploy: A cluster without SIMD-0500", () => {
  it("deploys the old build as it is", async () => {
    env.serverBuilds = [elfOf(0)];
    env.refused = false;

    expect(await runCheck()).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
    expect(fetchIsOldSbpfRefused).toHaveBeenCalledTimes(1);
  });
});

describe("client-v2-deploy: The cluster's feature cannot be read", () => {
  it("says so and stops, as on a cluster that refuses", async () => {
    const failure = new Error("fetch failed");
    env.serverBuilds = [elfOf(0)];
    env.refused = failure;

    expect(await runCheck()).toMatchObject({
      message: expect.stringMatching(
        /^This build is sBPF v0, which this cluster may not deploy \(SIMD-0500; its feature could not be read\)/
      ),
    });
    expect(build).not.toHaveBeenCalled();
    expect(warnings()).toEqual([
      "warning: Warning: Could not read whether this cluster deploys sBPF v0; treating it as refused.",
    ]);
    expect(log.warn).toHaveBeenCalledWith(failure, expect.anything());
  });
});

describe("client-v2-deploy: The build server answers with no program binary", () => {
  it("stops before deploying and reports the answer", async () => {
    env.serverBuilds = [new TextEncoder().encode("<html>busy</html>")];

    expect(await runCheck()).toMatchObject({
      message:
        "The build server answered with something that is not a program binary. Build again, then deploy; if it repeats, check the build server in Settings.",
    });
    expect(build).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledWith(
      "the build server answered with no program binary",
      expect.objectContaining({ report: true })
    );
  });
});

describe("client-v2-deploy: An imported sBPF v0 program", () => {
  it("stops without building, naming --arch v3", async () => {
    env.importedBytes = elfOf(0);

    expect(await runCheck()).toMatchObject({
      message:
        "The imported program is sBPF v0, which this cluster no longer deploys (SIMD-0500). Build it with `cargo build-sbf --arch v3` and import it again.",
    });
    expect(build).not.toHaveBeenCalled();
    expect(env.downloads).toEqual([]);
  });

  it("says the refusal was not checked when the feature cannot be read", async () => {
    env.importedBytes = elfOf(1);
    env.refused = new Error("fetch failed");

    expect(await runCheck()).toMatchObject({
      message: expect.stringMatching(
        /^The imported program is sBPF v1, which this cluster may not deploy \(SIMD-0500; its feature could not be read\)/
      ),
    });
  });
});

describe("client-v2-deploy: An imported file that is not a program", () => {
  it("stops before deploying, naming the file to import", async () => {
    env.importedBytes = new Uint8Array(10);

    expect(await runCheck()).toMatchObject({
      message:
        "The imported file is not a program binary. Import the `.so` that `cargo build-sbf` writes, then deploy.",
    });
    expect(fetchIsOldSbpfRefused).not.toHaveBeenCalled();
  });

  it("judges empty imported bytes, the upload's source, rather than the build", async () => {
    env.importedBytes = new Uint8Array(0);
    env.serverBuilds = [elfOf(3)];

    expect(await runCheck()).toMatchObject({
      message: expect.stringMatching(/^The imported file is not a program/),
    });
    expect(env.downloads).toEqual([]);
  });
});

describe("client-v2-deploy: The project or network changes during the check", () => {
  it("stops when another project opens while the build downloads", async () => {
    env.serverBuilds = [elfOf(3)];
    env.onDownload = () => void (env.workspace = "project-b");

    expect(await runCheck()).toMatchObject({
      message:
        "The project changed while the deploy checked its binary. Open the project to deploy, then deploy again.",
    });
    expect(await takeChecked("uuid-a")).toBeUndefined();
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

  it("stops on the move, keeping what the check found as its cause", async () => {
    env.importedBytes = elfOf(0);
    fetchIsOldSbpfRefused.mockImplementationOnce(async () => {
      env.endpoint = "https://other.test";
      return true;
    });

    const error = await runCheck();

    expect(error).toMatchObject({
      message:
        "The network changed while the deploy checked its binary. Deploy again.",
      cause: expect.objectContaining({
        message: expect.stringMatching(/^The imported program is sBPF v0/),
      }),
    });
    expect(log.warn).toHaveBeenCalledWith(
      "a project or network change replaced the check's failure",
      expect.anything()
    );
  });

  it("keeps a stop as it is, whatever moved", async () => {
    const stop = new StoppedError("Stopped.");
    env.serverBuilds = [stop];
    env.onDownload = () => void (env.workspace = "project-b");

    expect(await runCheck()).toBe(stop);
  });
});

describe("commands/deploy/check-binary", () => {
  it.each([
    [1, "refused"],
    [2, "refused"],
    [0x20, "refused"],
    [3, "deployable"],
    [4, "deployable"],
    [5, "deployable"],
  ])("judges an imported sBPF flag %i as %s", async (flags, verdict) => {
    env.importedBytes = elfOf(flags);

    const error = await runCheck();

    expect(error === undefined ? "deployable" : "refused").toBe(verdict);
  });

  it("leaves flags no loader version knows to the cluster, without reading it", async () => {
    env.serverBuilds = [elfOf(5)];

    expect(await runCheck()).toBeUndefined();
    expect(fetchIsOldSbpfRefused).not.toHaveBeenCalled();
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

  it("checks nothing for a deploy call that pauses or resumes a run", async () => {
    env.deployState = "loading";
    env.serverBuilds = [notBuilt()];

    expect(await runCheck()).toBeUndefined();
    expect(env.downloads).toEqual([]);
  });
});
