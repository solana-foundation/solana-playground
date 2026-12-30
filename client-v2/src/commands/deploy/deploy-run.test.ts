import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeployRunState } from "@/entities/deploy-run";
import {
  DeployCancelledError,
  DeployFundingError,
  PgDeployRun,
} from "@/entities/deploy-run";
import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";
import { TEST_ENDPOINT } from "@/test-utils/endpoints.mjs";

import { PgSession } from "../../features/auth";
import { PgCommand, PgProgramInfo, PgServer, PgTerminal } from "../../utils";
import { PgServerError } from "../../utils/server-error";
import { TerminalLineError } from "../../utils/terminal/line-error";
import {
  forgetFaucetClosed,
  rememberFaucetClosed,
} from "../airdrop/closed-faucet";
import { getAirdropVia } from "../airdrop/via";
import { deploy } from "./deploy";
import { DEPLOY_NETWORK_UNREAD } from "./mainnet-block";
import { RebuildNeededError } from "./rebuild-needed";

const WALLET = "Wa11et1111111111111111111111111111111111111";
/** The RPC airdrops go to; hoisted, as the `../../utils` mock reads it */
const { DEVNET_RPC } = await vi.hoisted(async () => ({
  DEVNET_RPC: (await import("@/test-utils/endpoints.mjs")).TEST_ENDPOINT.DEVNET,
}));
const balance = vi.fn(async () => 10_000_000_000);
const waitForInput = vi.fn(async () => true);
/** A program of this sBPF version: a 64-bit little-endian ELF whose `e_flags` is the version */
const sbpf = vi.hoisted(() => (version: number) => {
  const bytes = new Uint8Array(100);
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  new DataView(bytes.buffer).setUint32(48, version, true);
  return bytes;
});

/** The deploy's hold on the current account: taken, and released */
const accountHold = vi.hoisted(() => ({ taken: 0, held: 0 }));
const chain = vi.hoisted(() => ({
  /** What `getReadBufferConnection` answers; the selected connection when unset */
  readBuffer: undefined as
    | { getAccountInfo: () => Promise<object | undefined> }
    | undefined,
  /** Buffer reads through the selected connection */
  selectedReads: 0,
  /** The slot of the program's last deploy; `undefined` while it has none */
  deploySlot: undefined as number | undefined,
  /** The transaction that succeeded, whatever its confirmation said */
  landedSignature: "",
  /** A confirmation's `err`; once set, every send's own check decides whether it landed */
  confirmErr: undefined as string | undefined,
}));

vi.mock("../../features/auth", () => ({
  PgSession: { get: vi.fn(() => ({ id: "u1" })) },
  SIGNED_OUT_REASON: "signed-out",
}));

// The chain answers every transaction at once; the tests read the steps the
// run reports and what it asks, not what reaches the cluster
vi.mock("./bpf-loader-upgradeable", () => ({
  BpfLoaderUpgradeable: {
    createBuffer: vi.fn(async () => "sig-buffer"),
    // The arguments are (program id, bytes, options); only the options matter
    loadBuffer: vi.fn(
      async (
        ...args: [unknown, unknown, { onWrite: (c: number, t: number) => void }]
      ) => {
        const [, , opts] = args;
        opts.onWrite(1, 2);
        opts.onWrite(2, 2);
      }
    ),
    deployProgram: vi.fn(async () => "sig-deploy"),
    extendProgram: vi.fn(async () => "sig-extend"),
    upgradeProgram: vi.fn(async () => "sig-upgrade"),
  },
}));

vi.mock("../../utils", () => {
  const pk = { toBase58: () => WALLET, equals: () => true };
  return {
    PgCommand: { airdrop: { execute: vi.fn(async () => {}) } },
    PgCommon: { formatSeconds: () => "1s", makePlural: (s: string) => s },
    TerminalLineError: class MockTerminalLineError extends Error {},
    PgConnection: {
      cluster: "devnet",
      getCluster: vi.fn(async () => "devnet"),
      getAirdropAmount: vi.fn((): number | null => 5),
      getReadBufferConnection: <T>(connection: T) =>
        chain.readBuffer ?? connection,
      getAirdropConnection: () => ({ rpcEndpoint: DEVNET_RPC }),
      current: {
        getBalance: (...args: unknown[]) => balance(...(args as [])),
        getMinimumBalanceForRentExemption: async (len: number) => len,
        getAccountInfo: async (key: { toBase58?: () => string }) => {
          if (key.toBase58?.() === "Buf1111") chain.selectedReads++;
          // eslint-disable-next-line unicorn/no-null -- web3's `getAccountInfo` answers `null` for no account
          if (chain.deploySlot === undefined) return null;
          // Read as the program account, then as its data account
          const data = Buffer.alloc(45);
          data.writeBigUInt64LE(BigInt(chain.deploySlot), 4);
          return { data };
        },
        getSignatureStatuses: async (signatures: string[]) => ({
          value: signatures.map((signature) =>
            signature === chain.landedSignature
              ? // eslint-disable-next-line unicorn/no-null -- a status's `err` is `null` on success
                { err: null, confirmationStatus: "confirmed" }
              : // eslint-disable-next-line unicorn/no-null -- the RPC answers `null` for a signature it does not know
                null
          ),
        }),
      },
    },
    PgGlobal: {
      deployState: "ready",
      update: vi.fn(),
      onDidChangeDeployState: () => ({ dispose: () => {} }),
    },
    PgProgramInfo: {
      uuid: "u",
      importedProgram: { bytes: sbpf(3) },
      lastBuildFailed: false,
      pk,
      kp: { publicKey: pk },
      onChain: { deployed: false, upgradable: true, programDataLen: 0 },
    },
    PgExplorer: { currentWorkspaceId: "id-a" },
    PgServer: {},
    PgTerminal: {
      println: vi.fn(),
      info: (t: string) => t,
      success: (t: string) => t,
      warning: (t: string) => t,
      error: (t: string) => t,
      bold: (t: string) => t,
      get: async () => ({ waitForInput, println: vi.fn() }),
    },
    PgTx: {
      // eslint-disable-next-line unicorn/no-null -- an RPC confirmation's `err` is `null` on success
      confirm: vi.fn(async () => ({ err: chain.confirmErr ?? null })),
    },
    PgView: { setMainSecondaryProgress: vi.fn() },
    PgWallet: {
      current: { publicKey: pk, isPg: true },
      holdSwitch: () => {
        accountHold.taken++;
        accountHold.held++;
        return () => void accountHold.held--;
      },
    },
    PgWeb3: {
      Keypair: {
        generate: () => ({ publicKey: { toBase58: () => "Buf1111" } }),
      },
      // Holds the bytes it was made from, so a stubbed read can tell accounts apart
      PublicKey: class {
        constructor(readonly bytes: Uint8Array) {}
      },
      BpfLoaderUpgradeableProgram: {
        getBufferAccountSize: (n: number) => n,
        getProgramDataAccountSize: (n: number) => n + 45,
        MINIMUM_EXTEND_PROGRAM_BYTES: 100,
        getProgramDataAddress: () => ({ toBase58: () => "Data1111" }),
      },
      lamportsToSol: (l: number) => l / 1e9,
      solToLamports: (s: number) => s * 1e9,
      DEFAULT_MS_PER_SLOT: 1,
    },
  };
});

const answers = (stale: boolean) => ({
  confirmStaleBuild: vi.fn(async () => stale),
  airdrop: true,
});

/** The stage's answers with automatic airdrop off, the setting's default */
const answersWithoutAirdrop = (stale: boolean) => ({
  confirmStaleBuild: vi.fn(async () => stale),
  airdrop: false,
});

const subscriptions: Array<{ dispose: () => void }> = [];

/** Every step the run reported, in order, without repeats */
const recordSteps = () => {
  const steps: Array<DeployRunState["step"]> = [];
  subscriptions.push(
    PgDeployRun.onDidChange(({ step }) => {
      if (step && steps.at(-1) !== step) steps.push(step);
    })
  );
  return steps;
};

const runChecks = async () => {
  const checks = deploy.preChecks as Array<() => Promise<void>>;
  for (const check of checks.slice(1)) await check();
};

// Every run, whether it deployed, failed or stopped, lets go of the accounts
afterEach(() => {
  expect(accountHold.held).toBe(0);
  accountHold.taken = 0;
});

beforeEach(() => {
  for (const sub of subscriptions.splice(0)) sub.dispose();
  vi.clearAllMocks();
  chain.readBuffer = undefined;
  chain.selectedReads = 0;
  chain.confirmErr = undefined;
  chain.deploySlot = undefined;
  chain.landedSignature = "";
  balance.mockResolvedValue(10_000_000_000);
  Object.assign(PgProgramInfo, {
    lastBuildFailed: false,
    importedProgram: { bytes: sbpf(3) },
    onChain: { deployed: false, upgradable: true, programDataLen: 0 },
  });
});

/** The last build failed, and the binary comes from the build server */
const lastBuildFailed = () =>
  Object.assign(PgProgramInfo, {
    lastBuildFailed: true,
    importedProgram: undefined,
  });

/** The command context of a run nobody stops */
const noStop = () =>
  ({ signal: new AbortController().signal, lockStop: () => {} } as never);

/** The deploy command's handler, run on a context nobody stops */
const handleDeploy = () => {
  if (!deploy.handle) throw new Error("The deploy command has no handler");
  return deploy.handle(noStop());
};

describe("deploy run", () => {
  it("reports buffer, write and deploy in order, and returns the deploy's result", async () => {
    const steps = recordSteps();
    balance
      .mockResolvedValueOnce(10_000_000_000) // read against what it needs
      .mockResolvedValueOnce(10_000_000_000) // before the run spends
      .mockResolvedValueOnce(9_000_000_000); // after it

    const result = await handleDeploy();

    expect(steps).toEqual(["buffer", "write", "deploy"]);
    // The accounts were held for the run; afterEach checks the release
    expect(accountHold.taken).toBe(1);
    expect(accountHold.held).toBe(0);
    expect(result).toEqual({
      signature: "sig-deploy",
      cost: 1_000_000_000,
      upgraded: false,
      path: "own_sol",
      cluster: "devnet",
    });
    expect(PgDeployRun.state.step).toBeNull();
  });

  it.each([
    { verb: "deploys", deployed: false, last: "deployProgram" },
    { verb: "upgrades", deployed: true, last: "upgradeProgram" },
  ] as const)(
    "$verb the program it started with when another project opens during the write",
    async ({ deployed, last }) => {
      const { BpfLoaderUpgradeable } = await import("./bpf-loader-upgradeable");
      const { pk, kp } = PgProgramInfo;
      const otherPk = { toBase58: () => "0ther", equals: () => true };
      Object.assign(PgProgramInfo, {
        onChain: { deployed, upgradable: true, programDataLen: 1000 },
      });
      vi.mocked(BpfLoaderUpgradeable.loadBuffer).mockImplementationOnce(
        async () => {
          Object.assign(PgProgramInfo, {
            pk: otherPk,
            kp: { publicKey: otherPk },
          });
        }
      );

      try {
        await handleDeploy();
      } finally {
        Object.assign(PgProgramInfo, { pk, kp });
      }

      const [target] =
        vi.mocked(BpfLoaderUpgradeable[last]).mock.calls[0] ?? [];
      expect(target).toBe(deployed ? pk : kp);
    }
  );

  it("reports a confirmed deploy with no cost when the balance after it cannot be read", async () => {
    balance
      .mockResolvedValueOnce(10_000_000_000) // read against what it needs
      .mockResolvedValueOnce(10_000_000_000) // before the run spends
      .mockRejectedValueOnce(new Error("rpc down")); // after it

    const result = await handleDeploy();

    expect(result).toEqual({
      signature: "sig-deploy",
      cost: undefined,
      upgraded: false,
      path: "own_sol",
      cluster: "devnet",
    });
  });

  it("reports the network of the connection it used, not the one selected", async () => {
    const { PgConnection } = await import("../../utils");
    // The selected network is derived later and still names the old one
    Object.assign(PgConnection, { cluster: "devnet" });
    vi.mocked(PgConnection.getCluster).mockResolvedValueOnce("testnet");
    balance
      .mockResolvedValueOnce(10_000_000_000)
      .mockResolvedValueOnce(10_000_000_000)
      .mockResolvedValueOnce(9_000_000_000);

    const result = await handleDeploy();

    expect(result?.cluster).toBe("testnet");
  });

  /**
   * Change the network while the run's first balance read is in flight, as a
   * pick in Settings or the Deploy stage's network chip can
   */
  const switchNetworkOnFirstRead = async (lamports: number) => {
    const { PgConnection } = await import("../../utils");
    const start = PgConnection.current;
    const switched = {
      getBalance: start.getBalance,
      getMinimumBalanceForRentExemption:
        start.getMinimumBalanceForRentExemption,
      getAccountInfo: start.getAccountInfo,
      rpcEndpoint: TEST_ENDPOINT.TESTNET,
    };
    balance.mockImplementationOnce(async () => {
      Object.assign(PgConnection, { current: switched });
      return lamports;
    });
    return {
      start,
      restore: () => Object.assign(PgConnection, { current: start }),
    };
  };

  it.each([
    { verb: "deploys", deployed: false, last: "deployProgram" },
    { verb: "upgrades", deployed: true, last: "upgradeProgram" },
  ] as const)(
    "sends and confirms on the connection it started on when the network changes as it $verb",
    async ({ deployed, last }) => {
      const { PgTx } = await import("../../utils");
      const { BpfLoaderUpgradeable } = await import("./bpf-loader-upgradeable");
      Object.assign(PgProgramInfo, {
        onChain: { deployed, upgradable: true, programDataLen: 1000 },
      });
      const { start, restore } = await switchNetworkOnFirstRead(10_000_000_000);

      try {
        await handleDeploy();
      } finally {
        restore();
      }

      const lastArg = (calls: unknown[][]) => calls[0]?.at(-1);
      for (const opts of [
        lastArg(vi.mocked(BpfLoaderUpgradeable.createBuffer).mock.calls),
        lastArg(vi.mocked(BpfLoaderUpgradeable.loadBuffer).mock.calls),
        lastArg(vi.mocked(BpfLoaderUpgradeable[last]).mock.calls),
      ]) {
        expect(opts).toMatchObject({ connection: start });
      }
      const confirms = vi.mocked(PgTx.confirm).mock.calls as unknown[][];
      expect(confirms.length).toBeGreaterThan(0);
      for (const [, opts] of confirms) {
        expect(opts).toMatchObject({ connection: start });
      }
    }
  );

  it("asks no faucet when the network changed since the run started", async () => {
    const { restore } = await switchNetworkOnFirstRead(0);

    const run = PgDeployRun.runWith(answers(true))(handleDeploy);

    try {
      await expect(run).rejects.toThrow(
        "The network changed during the deploy"
      );
    } finally {
      restore();
    }
    expect(PgCommand.airdrop.execute).not.toHaveBeenCalled();
  });

  // HOO-2728: an endpoint that does not say which network it is could be
  // mainnet, so nothing is sent on a guess
  it("sends nothing when the connection's network cannot be read", async () => {
    const { PgConnection } = await import("../../utils");
    vi.mocked(PgConnection.getCluster).mockRejectedValueOnce(
      new Error("genesis hash unreadable")
    );

    await expect(handleDeploy()).rejects.toThrow(DEPLOY_NETWORK_UNREAD);
    expect(balance).not.toHaveBeenCalled();
    expect(PgCommand.airdrop.execute).not.toHaveBeenCalled();
  });

  it("records no network for one of its own, and deploys", async () => {
    const { PgConnection } = await import("../../utils");
    const { UnknownClusterError } = await import("@/entities/cluster");
    vi.mocked(PgConnection.getCluster).mockRejectedValueOnce(
      new UnknownClusterError("Own1111")
    );
    balance
      .mockResolvedValueOnce(10_000_000_000)
      .mockResolvedValueOnce(10_000_000_000)
      .mockResolvedValueOnce(9_000_000_000);

    const result = await handleDeploy();

    expect(result?.signature).toBe("sig-deploy");
    expect(result?.cluster).toBeNull();
  });

  it("funds first, without a question, when the stage started it", async () => {
    const steps = recordSteps();
    balance.mockResolvedValueOnce(0);
    let via = "";
    vi.mocked(PgCommand.airdrop.execute).mockImplementationOnce(async () => {
      via = getAirdropVia();
    });

    await PgDeployRun.runWith(answers(true))(handleDeploy);

    expect(steps[0]).toBe("funding");
    expect(PgCommand.airdrop.execute).toHaveBeenCalledWith("1");
    // `fund_airdropped` counts the top-up as the deploy's
    expect(via).toBe("deploy");
    expect(getAirdropVia()).toBe("terminal");
    expect(waitForInput).not.toHaveBeenCalled();
  });

  it("stops at the funding card without requesting SOL when the stage may not airdrop", async () => {
    balance.mockResolvedValueOnce(0);

    const run = PgDeployRun.runWith(answersWithoutAirdrop(true))(handleDeploy);

    await expect(run).rejects.toMatchObject({
      detail: { reason: "airdrop_off", balance: 0, address: WALLET },
    });
    expect(PgCommand.airdrop.execute).not.toHaveBeenCalled();
    expect(waitForInput).not.toHaveBeenCalled();
  });

  it("asks in the terminal before funding a typed deploy", async () => {
    balance.mockResolvedValueOnce(0);

    await handleDeploy();

    expect(waitForInput).toHaveBeenCalledOnce();
  });

  it("stops with the reason when the stage's airdrop is refused", async () => {
    balance.mockResolvedValueOnce(0);
    vi.mocked(PgCommand.airdrop.execute).mockRejectedValueOnce(
      new Error("429 Too Many Requests")
    );

    const run = PgDeployRun.runWith(answers(true))(handleDeploy);

    await expect(run).rejects.toBeInstanceOf(DeployFundingError);
    await run.catch((e: DeployFundingError) => {
      expect(e.detail).toMatchObject({
        reason: "airdrop_failed",
        balance: 0,
        address: WALLET,
        cause: "429 Too Many Requests",
      });
    });
  });

  it("warns of a faucet the stage's top-up finds closed, without reporting it or logging the wallet", async () => {
    const logged = memoryProvider();
    initLogger({ providers: [logged] });
    // The logger hands a new provider what it kept from before
    const earlier = logged.entries.length;
    try {
      balance.mockResolvedValueOnce(0);
      const line = `The devnet RPC faucet is closed. Request test SOL at https://faucet.solana.com/?walletAddress=${WALLET}&cluster=devnet`;
      vi.mocked(PgCommand.airdrop.execute).mockRejectedValueOnce(
        new TerminalLineError(line)
      );

      const run = PgDeployRun.runWith(answers(true))(handleDeploy);

      await expect(run).rejects.toMatchObject({
        detail: { reason: "airdrop_failed", cause: line },
      });
      const entries = logged.entries.slice(earlier);
      expect(entries).toEqual([
        expect.objectContaining({
          ns: "commands:deploy",
          level: "warn",
          report: false,
        }),
      ]);
      expect(JSON.stringify(entries)).not.toContain(WALLET);
    } finally {
      resetLogger();
    }
  });

  describe("once the faucet answered closed", () => {
    beforeEach(() => rememberFaucetClosed(DEVNET_RPC));
    afterEach(() => forgetFaucetClosed(DEVNET_RPC));

    it("stops at the funding card with the web faucet, without asking the faucet again", async () => {
      balance.mockResolvedValueOnce(0);

      const run = PgDeployRun.runWith(answers(true))(handleDeploy);

      await expect(run).rejects.toMatchObject({
        detail: {
          reason: "airdrop_failed",
          cause: `The devnet RPC faucet is closed. Request test SOL at https://faucet.solana.com/?walletAddress=${WALLET}&cluster=devnet`,
        },
      });
      expect(PgCommand.airdrop.execute).not.toHaveBeenCalled();
    });

    it("ends a typed deploy with the web faucet's line, without the question", async () => {
      balance.mockResolvedValueOnce(0);

      await expect(handleDeploy()).rejects.toThrow(
        `The devnet RPC faucet is closed. Request test SOL at https://faucet.solana.com/?walletAddress=${WALLET}&cluster=devnet`
      );
      expect(waitForInput).not.toHaveBeenCalled();
      expect(PgCommand.airdrop.execute).not.toHaveBeenCalled();
    });
  });

  it("asks a signed-out user to sign in instead of requesting SOL", async () => {
    balance.mockResolvedValueOnce(0);
    // eslint-disable-next-line unicorn/no-null -- `PgSession.get()` is `null` when signed out
    vi.mocked(PgSession.get).mockReturnValueOnce(null as never);

    const run = PgDeployRun.runWith(answers(true))(handleDeploy);

    await expect(run).rejects.toMatchObject({
      detail: { reason: "signed_out" },
    });
    expect(PgCommand.airdrop.execute).not.toHaveBeenCalled();
  });

  it("funds a signed-out user from the local faucet on localnet", async () => {
    const { PgConnection } = await import("../../utils");
    Object.assign(PgConnection, { cluster: "localnet" });
    vi.mocked(PgConnection.getAirdropAmount).mockReturnValueOnce(100);
    balance.mockResolvedValueOnce(0);
    // eslint-disable-next-line unicorn/no-null -- `PgSession.get()` is `null` when signed out
    vi.mocked(PgSession.get).mockReturnValue(null as never);

    try {
      const run = PgDeployRun.runWith(answers(true))(handleDeploy);

      await expect(run).resolves.toMatchObject({ signature: "sig-deploy" });
      expect(PgCommand.airdrop.execute).toHaveBeenCalledWith("1");
    } finally {
      Object.assign(PgConnection, { cluster: "devnet" });
      vi.mocked(PgSession.get).mockReturnValue({ id: "u1" } as never);
    }
  });

  it("says there is no faucet where the network has none", async () => {
    balance.mockResolvedValueOnce(0);
    const { PgConnection } = await import("../../utils");
    // eslint-disable-next-line unicorn/no-null -- `getAirdropAmount()` is `null` for a network with no faucet
    vi.mocked(PgConnection.getAirdropAmount).mockReturnValueOnce(null);

    const run = PgDeployRun.runWith(answers(true))(handleDeploy);

    await expect(run).rejects.toMatchObject({
      detail: { reason: "no_faucet" },
    });
  });

  it("takes the stage's answer about a failed build, not the terminal's", async () => {
    lastBuildFailed();
    const said = answers(false);

    const run = PgDeployRun.runWith(said)(runChecks);

    await expect(run).rejects.toBeInstanceOf(DeployCancelledError);
    expect(said.confirmStaleBuild).toHaveBeenCalledOnce();
    expect(waitForInput).not.toHaveBeenCalled();
    expect(PgTerminal.println).not.toHaveBeenCalled();
  });

  it("keeps the terminal's question about a failed build for a typed deploy", async () => {
    lastBuildFailed();

    await runChecks();

    expect(waitForInput).toHaveBeenCalledOnce();
  });

  it("upgrades a program that is already on the cluster", async () => {
    Object.assign(PgProgramInfo, {
      onChain: { deployed: true, upgradable: true, programDataLen: 1000 },
    });
    const upgrades: boolean[] = [];
    subscriptions.push(
      PgDeployRun.onDidChange(({ upgrade }) => upgrades.push(upgrade))
    );

    const result = await handleDeploy();

    expect(result).toMatchObject({ signature: "sig-upgrade", upgraded: true });
    expect(upgrades).toContain(true);
  });

  describe("a balance at the buffer's rent", () => {
    // The stubbed rent is one lamport per byte, and `sbpf` makes 100 bytes
    const RENT = 100;

    it("is enough", async () => {
      balance.mockResolvedValueOnce(RENT);

      await expect(
        PgDeployRun.runWith(answersWithoutAirdrop(true))(handleDeploy)
      ).resolves.toMatchObject({ signature: "sig-deploy" });
    });

    it("is too little by one lamport", async () => {
      balance.mockResolvedValueOnce(RENT - 1);

      await expect(
        PgDeployRun.runWith(answersWithoutAirdrop(true))(handleDeploy)
      ).rejects.toMatchObject({
        detail: { balance: RENT - 1, needed: RENT },
      });
    });
  });

  it("sends no extend on an upgrade to a binary that outgrew the program data", async () => {
    const { BpfLoaderUpgradeable } = await import("./bpf-loader-upgradeable");
    Object.assign(PgProgramInfo, {
      onChain: { deployed: true, upgradable: true, programDataLen: 10 },
    });

    const result = await handleDeploy();

    expect(result).toMatchObject({ signature: "sig-upgrade", upgraded: true });
    expect(BpfLoaderUpgradeable.extendProgram).not.toHaveBeenCalled();
  });

  it.each([
    {
      last: "deploy",
      onChain: { deployed: false, upgradable: true, programDataLen: 0 },
      signature: "sig-deploy",
    },
    {
      last: "upgrade",
      onChain: { deployed: true, upgradable: true, programDataLen: 1000 },
      signature: "sig-upgrade",
    },
  ] as const)(
    "checks the buffer through the read-buffer RPC on the way to the $last",
    async ({ last, onChain, signature }) => {
      Object.assign(PgProgramInfo, { onChain });
      if (onChain.deployed) chain.deploySlot = 5;
      const { BpfLoaderUpgradeable } = await import("./bpf-loader-upgradeable");
      let bufferExists = false;
      vi.mocked(BpfLoaderUpgradeable.createBuffer).mockImplementationOnce(
        async () => {
          bufferExists = true;
          return "sig-buffer";
        }
      );
      vi.mocked(
        last === "deploy"
          ? BpfLoaderUpgradeable.deployProgram
          : BpfLoaderUpgradeable.upgradeProgram
      ).mockImplementationOnce(async () => {
        bufferExists = false;
        chain.deploySlot = 9;
        chain.landedSignature = signature;
        return signature;
      });
      chain.readBuffer = {
        getAccountInfo: async () => (bufferExists ? {} : undefined),
      };
      chain.confirmErr = "unconfirmed";

      await expect(handleDeploy()).resolves.toMatchObject({ signature });
      expect(chain.selectedReads).toBe(0);
    }
  );

  describe("before anything is sent", () => {
    let refusal: { mockRestore: () => void } | undefined;
    /** The cluster refuses sBPF v0 to v2: SIMD-0500's feature is active */
    const refusingOldSbpf = async () => {
      const { PgConnection } = await import("../../utils");
      refusal = vi
        .spyOn(PgConnection.current, "getAccountInfo")
        .mockImplementation(async () => ({ data: Buffer.from([1]) } as never));
    };
    afterEach(() => refusal?.mockRestore());

    const expectNothingSent = async () => {
      const { BpfLoaderUpgradeable } = await import("./bpf-loader-upgradeable");
      expect(BpfLoaderUpgradeable.createBuffer).not.toHaveBeenCalled();
      expect(PgCommand.airdrop.execute).not.toHaveBeenCalled();
    };

    it("asks for a new build when the build server no longer holds it", async () => {
      Object.assign(PgProgramInfo, { importedProgram: undefined });
      Object.assign(PgServer, {
        deploy: vi.fn(async () => {
          throw new PgServerError({
            url: "https://server.test/deploy/u",
            status: 500,
            body: "Program is not built",
          });
        }),
      });

      await expect(handleDeploy()).rejects.toThrow(RebuildNeededError);
      await expectNothingSent();
    });

    it("asks for a new build the cluster would refuse for its sBPF version", async () => {
      await refusingOldSbpf();
      Object.assign(PgProgramInfo, { importedProgram: undefined });
      Object.assign(PgServer, { deploy: vi.fn(async () => sbpf(0)) });

      await expect(handleDeploy()).rejects.toThrow(
        new RebuildNeededError(
          "This build is sBPF v0, which this network no longer deploys. Build it again, then deploy."
        )
      );
      await expectNothingSent();
    });

    it("checks the build on the network the deploy started on when the network changes during its download", async () => {
      await refusingOldSbpf();
      const { PgConnection } = await import("../../utils");
      const start = PgConnection.current;
      // A network without the SIMD-0500 feature, which would pass sBPF v0
      const local = {
        getBalance: start.getBalance,
        getMinimumBalanceForRentExemption:
          start.getMinimumBalanceForRentExemption,
        // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
        getAccountInfo: async () => null,
        rpcEndpoint: TEST_ENDPOINT.TESTNET,
      };
      Object.assign(PgProgramInfo, { importedProgram: undefined });
      Object.assign(PgServer, {
        deploy: vi.fn(async () => {
          Object.assign(PgConnection, { current: local });
          return sbpf(0);
        }),
      });

      try {
        await expect(handleDeploy()).rejects.toThrow(RebuildNeededError);
      } finally {
        Object.assign(PgConnection, { current: start });
      }
      await expectNothingSent();
    });

    it("stops an imported program the cluster would refuse, naming the import", async () => {
      await refusingOldSbpf();
      Object.assign(PgProgramInfo, { importedProgram: { bytes: sbpf(2) } });

      const error = await handleDeploy().catch((e: unknown) => e);
      expect(error).not.toBeInstanceOf(RebuildNeededError);
      expect(String(error)).toContain("import it again");
      await expectNothingSent();
    });

    it("deploys sBPF v3 where the cluster refuses older versions", async () => {
      await refusingOldSbpf();
      Object.assign(PgProgramInfo, { importedProgram: { bytes: sbpf(3) } });

      await expect(handleDeploy()).resolves.toBeTruthy();
    });

    it("deploys flags no loader version knows, for the cluster to judge", async () => {
      await refusingOldSbpf();
      Object.assign(PgProgramInfo, { importedProgram: { bytes: sbpf(0x40) } });

      await expect(handleDeploy()).resolves.toBeTruthy();
    });

    it("stops an imported file that is no program binary", async () => {
      const elf32 = sbpf(3);
      elf32[4] = 1;
      Object.assign(PgProgramInfo, { importedProgram: { bytes: elf32 } });

      await expect(handleDeploy()).rejects.toThrow(
        "The imported file is not a program binary"
      );
      await expectNothingSent();
    });

    it("stops and reports a build server answer that is no program binary", async () => {
      const logged = memoryProvider();
      initLogger({ providers: [logged] });
      const earlier = logged.entries.length;
      try {
        Object.assign(PgProgramInfo, { importedProgram: undefined });
        Object.assign(PgServer, {
          deploy: vi.fn(async () => new TextEncoder().encode("<html>")),
        });

        await expect(handleDeploy()).rejects.toThrow(
          "The build server answered with something that is not a program binary"
        );
        await expectNothingSent();
        expect(logged.entries.slice(earlier)).toEqual([
          expect.objectContaining({ level: "error", report: true }),
        ]);
      } finally {
        resetLogger();
      }
    });
  });

  it("goes back to no run after a failure", async () => {
    const { BpfLoaderUpgradeable } = await import("./bpf-loader-upgradeable");
    vi.mocked(BpfLoaderUpgradeable.deployProgram).mockRejectedValue(
      new Error("rpc down")
    );

    await expect(handleDeploy()).rejects.toThrow();

    expect(PgDeployRun.state.step).toBeNull();
    expect(PgDeployRun.lastStep).toBe("deploy");
    vi.mocked(BpfLoaderUpgradeable.deployProgram).mockResolvedValue(
      "sig-deploy"
    );
  });

  it("deploys the last successful build when the stage says yes", async () => {
    lastBuildFailed();
    const said = answers(true);

    await expect(PgDeployRun.runWith(said)(runChecks)).resolves.toBeUndefined();

    expect(said.confirmStaleBuild).toHaveBeenCalledOnce();
    expect(waitForInput).not.toHaveBeenCalled();
  });

  it("drops the stage's answers once its run ends, however it ends", async () => {
    await PgDeployRun.runWith(answers(true))(async () => undefined);
    expect(PgDeployRun.answers).toBeUndefined();

    await expect(
      PgDeployRun.runWith(answers(true))(async () => {
        throw new Error("failed");
      })
    ).rejects.toThrow("failed");
    expect(PgDeployRun.answers).toBeUndefined();
  });

  it("counts what both wallets spent when a connected wallet pays", async () => {
    const utils = await import("../../utils");
    const pgPk = { toBase58: () => "PgWa11et", equals: () => true };
    const before: Record<string, number> = {
      [WALLET]: 5_000_000_000,
      PgWa11et: 0,
    };
    const after: Record<string, number> = {
      [WALLET]: 3_000_000_000,
      PgWa11et: 1_500_000_000,
    };
    let reads = 0;
    balance.mockImplementation(async (...args: unknown[]) => {
      reads += 1;
      const key = (args[0] as { toBase58: () => string }).toBase58();
      // The first read checks the balance against what the deploy needs,
      // the next two are the run's "before", the last two its "after"
      return (reads <= 3 ? before : after)[key];
    });
    const current = utils.PgWallet.current;
    if (!current) throw new Error("The mocked wallet has no current account");
    const standard = {
      publicKey: current.publicKey,
      isPg: false,
    };
    Object.assign(utils.PgWallet, {
      current: standard,
      accounts: [{}],
      create: () => ({ publicKey: pgPk, isPg: true }),
    });
    Object.assign(utils.PgTx, { send: async () => "sig-transfer" });
    Object.assign(utils.PgWeb3, {
      SystemProgram: { transfer: () => ({}) },
    });
    const { BpfLoaderUpgradeable } = await import("./bpf-loader-upgradeable");
    Object.assign(BpfLoaderUpgradeable, {
      setBufferAuthority: async () => "sig-authority",
    });

    try {
      const result = await handleDeploy();
      expect(result?.cost).toBe(500_000_000);
    } finally {
      Object.assign(utils.PgWallet, {
        current: { publicKey: standard.publicKey, isPg: true },
      });
    }
  });
});
