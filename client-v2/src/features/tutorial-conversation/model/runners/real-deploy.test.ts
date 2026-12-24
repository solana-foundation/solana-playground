import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const SOL = 1_000_000_000;
const WALLET = "Wa11et1111111111111111111111111111111111111";
/** What every rent read answers, buffer and program alike */
const RENT = 0.5 * SOL;

const h = vi.hoisted(() => ({
  cluster: "devnet" as string | undefined,
  balance: 0,
  getBalance: vi.fn(),
  rentRead: vi.fn(),
  requestAirdrop: vi.fn(),
  confirm: vi.fn(),
  /** The native RPC's balance read, which funding never asks */
  nativeGetBalance: vi.fn(),
  /** The build act's runner, which a deploy's build stage calls */
  runBuild: vi.fn(),
  /** The terminal deploy's binary read and its checks */
  fetchDeployableBytes: vi.fn(),
}));

vi.mock("./build", () => ({ runBuild: h.runBuild }));

/** The cluster's native RPC, which airdrops go through */
const native = vi.hoisted(() => ({
  rpcEndpoint: "https://native.test",
  getBalance: (...args: unknown[]) => h.nativeGetBalance(...args),
  requestAirdrop: (...args: unknown[]) => h.requestAirdrop(...args),
}));

// The editor's globals as the funded probe reads them: a wallet, no program
// deployed yet, and a connection that answers a balance and rent
vi.mock("@/utils", () => ({
  PgConnection: {
    get cluster() {
      return h.cluster;
    },
    current: {
      rpcEndpoint: "https://platform.test",
      getBalance: h.getBalance,
      requestAirdrop: () => {
        throw new Error("500 : internal error: please contact Helius support");
      },
      getMinimumBalanceForRentExemption: h.rentRead,
    },
    getAirdropConnection: () => native,
  },
  PgTx: { confirm: h.confirm },
  PgWallet: {
    accounts: [{}],
    currentIndex: 0,
    create: () => ({ publicKey: { toBase58: () => WALLET } }),
    untilLoaded: async () => undefined,
  },
  PgProgramInfo: { pk: undefined, kp: undefined, uuid: "build-uuid" },
  PgExplorer: { currentWorkspaceName: "Hello Anchor", files: {} },
  PgWeb3: {
    PublicKey: class {
      constructor(readonly address: string) {}
    },
    BpfLoaderUpgradeableProgram: {
      getBufferAccountSize: (length: number) => length + 37,
      PROGRAM_ACCOUNT_SIZE: 36,
    },
  },
}));

// Mocked so the module loads without the app's globals and the WASM
// packages; `fetchDeployableBytesFor` is the binary read the port tests steer
vi.mock("@/commands/deploy/deploy", () => ({
  sendAndConfirmTxWithRetriesFor: vi.fn(),
}));
vi.mock("@/commands/deploy/deployable-bytes", () => ({
  fetchDeployableBytesFor: h.fetchDeployableBytes,
}));
vi.mock("@/utils/program-interaction/instruction", () => ({
  createGeneratableInstruction: vi.fn(),
}));
vi.mock("@/utils/sign-in-refusal", () => ({
  isSignInRefusalError: () => false,
}));
vi.mock("@/views/sidebar/assistant/bridge/build-output", () => ({
  PgBuildOutput: {},
  stripKnownNoise: (s: string) => s,
}));
vi.mock("@/views/flow/stages/build-report", () => ({}));

let tutorialRunner: typeof import("./real-deploy").tutorialRunner;
let devnetFunding: typeof import("./real-deploy").devnetFunding;
let realDeployPort: typeof import("./real-deploy").realDeployPort;
beforeAll(async () => {
  ({ tutorialRunner, devnetFunding, realDeployPort } = await import(
    "./real-deploy"
  ));
});

beforeEach(() => {
  h.cluster = "devnet";
  h.getBalance.mockReset().mockImplementation(async () => h.balance);
  h.rentRead.mockReset().mockResolvedValue(RENT);
  h.requestAirdrop.mockReset().mockResolvedValue("airdropSig");
  h.confirm.mockReset().mockResolvedValue(undefined);
  h.nativeGetBalance.mockReset();
});

describe("features/tutorial-conversation/model/runners/real-deploy: tutorialRunner.isFunded", () => {
  it("answers false while the cluster is unknown, without reading the chain", async () => {
    h.cluster = undefined;
    h.balance = 100 * SOL;
    await expect(tutorialRunner.isFunded?.()).resolves.toBe(false);
    expect(h.getBalance).not.toHaveBeenCalled();
    expect(h.rentRead).not.toHaveBeenCalled();
  });

  it("off devnet, answers true for a wallet that covers the deploy, so the airdrop card passes", async () => {
    h.cluster = "localnet";
    h.balance = 100 * SOL;
    await expect(tutorialRunner.isFunded?.()).resolves.toBe(true);
    expect(h.getBalance).toHaveBeenCalled();
  });

  it("on devnet, answers true for a wallet that covers the deploy", async () => {
    h.balance = 5 * SOL;
    await expect(tutorialRunner.isFunded?.()).resolves.toBe(true);
    expect(h.getBalance).toHaveBeenCalledWith(
      expect.objectContaining({ address: WALLET })
    );
  });

  it("on devnet, answers false for a wallet short of the deploy", async () => {
    h.balance = 0.1 * SOL;
    await expect(tutorialRunner.isFunded?.()).resolves.toBe(false);
  });

  it("on devnet, rejects when the chain cannot be read, for the store to handle", async () => {
    h.getBalance.mockRejectedValue(new Error("fetch failed"));
    await expect(tutorialRunner.isFunded?.()).rejects.toThrow("fetch failed");
  });
});

describe("features/tutorial-conversation/model/runners/real-deploy: devnetFunding", () => {
  it("reads the balance through the selected connection, which the deploy spends on", async () => {
    h.balance = 2 * SOL;
    await expect(devnetFunding.balance(WALLET)).resolves.toBe(2 * SOL);
    expect(h.nativeGetBalance).not.toHaveBeenCalled();
  });

  it("requests the airdrop through the cluster's native RPC", async () => {
    await expect(devnetFunding.airdrop(WALLET, SOL)).resolves.toBe(
      "airdropSig"
    );
    expect(h.requestAirdrop).toHaveBeenCalledWith(
      expect.objectContaining({ address: WALLET }),
      SOL
    );
  });

  it("confirms on the RPC that took the airdrop, and counts no error as confirmed", async () => {
    await expect(devnetFunding.confirm("airdropSig")).resolves.toBe(true);
    expect(h.confirm).toHaveBeenCalledWith("airdropSig", {
      connection: native,
    });
  });

  it("counts a confirmation that timed out as not confirmed", async () => {
    h.confirm.mockRejectedValueOnce(
      new Error("TransactionExpiredTimeoutError")
    );
    await expect(devnetFunding.confirm("airdropSig")).resolves.toBe(false);
  });

  it("counts a transaction error as not confirmed", async () => {
    h.confirm.mockResolvedValueOnce({ err: "InstructionError" });
    await expect(devnetFunding.confirm("airdropSig")).resolves.toBe(false);
  });
});

describe("features/tutorial-conversation/model/runners/real-deploy: realDeployPort.build", () => {
  it("carries a build the learner stopped on as stopped (HOO-2822)", async () => {
    h.runBuild.mockResolvedValue({
      act: "build",
      ok: false,
      seconds: 0,
      reason: "stopped",
      // eslint-disable-next-line unicorn/no-null -- a build result with no compiler error holds null
      error: null,
      log: "Stopped.",
    });
    await expect(realDeployPort().build()).resolves.toEqual({
      ok: false,
      message: "Stopped.",
      isStopped: true,
    });
  });

  it("gives a build refused for sign-in the spec's line", async () => {
    h.runBuild.mockResolvedValue({
      act: "build",
      ok: false,
      seconds: 0,
      reason: "signed_out",
      // eslint-disable-next-line unicorn/no-null -- a build result with no compiler error holds null
      error: null,
      log: "Sign in with GitHub to build.",
    });
    await expect(realDeployPort().build()).resolves.toEqual({
      ok: false,
      message: "Sign in with GitHub to build.",
    });
  });

  it("gives a failed build its line, not a stop", async () => {
    h.runBuild.mockResolvedValue({
      act: "build",
      ok: false,
      seconds: 0,
      reason: "compiler",
      // eslint-disable-next-line unicorn/no-null -- a build result with no compiler error holds null
      error: null,
      log: "error: could not compile",
    });
    await expect(realDeployPort().build()).resolves.toEqual({
      ok: false,
      message: "The build failed. See the terminal.",
    });
  });
});

describe("features/tutorial-conversation/model/runners/real-deploy: realDeployPort.bytes", () => {
  /** A port past its refusal, which takes the run's devnet connection */
  const startedPort = () => {
    const port = realDeployPort();
    expect(port.refusal()).toBeNull();
    return port;
  };

  it("reads the build through the terminal deploy's checks, on the run's connection", async () => {
    const { PgConnection } = await import("@/utils");
    const bytes = new Uint8Array([0x7f, 0x45, 0x4c, 0x46]);
    h.fetchDeployableBytes.mockReset().mockResolvedValue(bytes);
    await expect(startedPort().bytes()).resolves.toEqual({ ok: true, bytes });
    expect(h.fetchDeployableBytes).toHaveBeenCalledWith(PgConnection.current, {
      uuid: "build-uuid",
    });
  });

  it("reads the build the last build made, not the one the port started with", async () => {
    const { PgProgramInfo } = await import("@/utils");
    const info = PgProgramInfo as unknown as { uuid: string };
    h.fetchDeployableBytes.mockReset().mockResolvedValue(new Uint8Array(1));
    const port = startedPort();
    try {
      await port.bytes();
      info.uuid = "rebuilt-uuid";
      await port.bytes();
      expect(h.fetchDeployableBytes.mock.calls.map(([, s]) => s)).toEqual([
        { uuid: "build-uuid" },
        { uuid: "rebuilt-uuid" },
      ]);
    } finally {
      info.uuid = "build-uuid";
    }
  });

  it("answers a build the cluster refuses as one to build again, with the terminal's line", async () => {
    const { RebuildNeededError } = await import(
      "@/commands/deploy/rebuild-needed"
    );
    const line =
      "This build is sBPF v2, which this network no longer deploys. Build it again, then deploy.";
    h.fetchDeployableBytes
      .mockReset()
      .mockRejectedValue(new RebuildNeededError(line));
    await expect(startedPort().bytes()).resolves.toEqual({
      ok: false,
      message: line,
    });
  });

  it("lets any other failure throw, for the deploy to report", async () => {
    h.fetchDeployableBytes
      .mockReset()
      .mockRejectedValue(
        new Error(
          "The build server answered with something that is not a program binary."
        )
      );
    await expect(startedPort().bytes()).rejects.toThrow("not a program binary");
  });
});

describe("features/tutorial-conversation/model/runners/real-deploy: realDeployPort.createWallet", () => {
  it("takes the account a loading wallet brings instead of making another", async () => {
    const { PgWallet } = await import("@/utils");
    const wallet = PgWallet as unknown as {
      accounts: unknown[];
      untilLoaded: () => Promise<void>;
      addFirst: () => Promise<boolean>;
    };
    const loaded = wallet.accounts;
    const untilLoaded = wallet.untilLoaded;
    let finishLoad = () => {};
    wallet.accounts = [];
    wallet.untilLoaded = () =>
      new Promise<void>((resolve) => {
        finishLoad = () => {
          wallet.accounts = loaded;
          resolve();
        };
      });
    const addFirst = vi.fn(async () => true);
    wallet.addFirst = addFirst;

    try {
      const made = realDeployPort().createWallet();
      finishLoad();

      expect(await made).toBe(WALLET);
      expect(addFirst).not.toHaveBeenCalled();
    } finally {
      wallet.accounts = loaded;
      wallet.untilLoaded = untilLoaded;
    }
  });
});
