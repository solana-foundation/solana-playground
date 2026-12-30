// A file of its own: `src/commands/` is a runtime module the UI move rule
// never touches, so its tests stay out of the modules (AGENTS.md)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PgDeployRun } from "@/entities/deploy-run";
import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";
import { TEST_ENDPOINT } from "@/test-utils/endpoints.mjs";

import { PgTerminal } from "../../utils";
import { isStopped } from "../../utils/stopped";
import { MainnetDeployRefusedError } from "./mainnet-block";
import { NetworkRefusedError } from "./network-refused";

/** An sBPF v3 program: a 64-bit little-endian ELF whose `e_flags` is 3 */
const sbpfV3 = vi.hoisted(() => {
  const bytes = new Uint8Array(64);
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  bytes[48] = 3;
  return bytes;
});

/** What each test sets: the run's stop, the wallet's balance, the terminal */
const env = vi.hoisted(() => ({
  /** Holds the deploy took on the wallet's accounts and has not released */
  accountHolds: 0,
  controller: new AbortController(),
  balance: 0,
  /** The buffer account's balance, read when a stop could not close it */
  bufferBalance: (async () => 0) as () => Promise<number>,
  /** The user has switched network since the deploy began */
  switchedNetwork: false,
  /** What `PgConnection.getCluster` reads from the deploy's endpoint */
  cluster: "devnet",
  /** Runs while `getCluster` reads: the user switching network meanwhile */
  duringClusterRead: () => undefined as void,
  /** What `PgProgramInfo.onChain` holds for the selected network */
  onChain: { deployed: false } as {
    deployed: boolean;
    programDataLen?: number;
  },
  waitForInput: (async () => true) as (msg: string) => Promise<unknown>,
  executeFromStr: (async () => undefined) as (cmd: string) => Promise<unknown>,
  /** What `getAccountInfo` returns for the buffer */
  // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
  bufferAccount: null as { data: Buffer } | null,
  /** `getAccountInfo` fails, as a stuck RPC does */
  accountReadFails: false,
  /** The deploy is from a standard wallet, which hands SOL to the Playground one */
  standard: false,
  /** The Playground wallet's own lamports when set; else it reads `balance` */
  pgLamports: undefined as number | undefined,
  /** The deploy-state listener `loadBufferWithControl` registers */
  onDeployState: (() => undefined) as (state: string) => void,
  /** What the terminal handle printed: the cancel's lines */
  termLines: [] as string[],
  /** What `PgConnection.getReadBufferConnection` answers; the selected connection when unset */
  readBuffer: undefined as
    | {
        rpcEndpoint: string;
        getBalance: () => Promise<number>;
        getAccountInfo: () => Promise<{ data: Buffer } | null>;
      }
    | undefined,
  isConnected: true as boolean | undefined,
  isClusterDown: false as boolean | undefined,
  deployState: "ready",
}));
/** A wallet's key: its address, and the 32 bytes a buffer stores as authority */
const keyOf = vi.hoisted(() => (address: string) => ({
  toBase58: () => address,
  toBuffer: () => Buffer.alloc(32, address),
}));
const pgWallet = vi.hoisted(() => ({
  isPg: true,
  publicKey: keyOf("Pg1111"),
}));
const standardWallet = vi.hoisted(() => ({
  isPg: false,
  name: "Phantom",
  publicKey: keyOf("Std1111"),
}));
const airdrop = vi.hoisted(() => vi.fn());
const transfer = vi.hoisted(() =>
  vi.fn(
    (args: { fromPubkey: unknown; toPubkey: unknown; lamports: number }) => ({
      transfer: args,
    })
  )
);
const termPrintln = vi.hoisted(() => vi.fn());
const send = vi.hoisted(() => vi.fn(async () => "sig"));
const confirm = vi.hoisted(() =>
  vi.fn<(signature: string) => Promise<{ err?: string }>>(async () => ({}))
);
/** The program on chain: the slot of its last deploy, `undefined` while it has none */
const program = vi.hoisted(() => ({
  deploySlot: undefined as number | undefined,
  readFails: false,
  /** The program account shows, but not the data account it names */
  hasData: true,
  /** The run's transaction that succeeded, whatever its confirmation said */
  landed: undefined as string | undefined,
  statusReadFails: false,
}));
const loadBuffer = vi.hoisted(() => vi.fn());
const closeBuffer = vi.hoisted(() => vi.fn(async () => "sig"));
const deployProgram = vi.hoisted(() => vi.fn(async () => "sig"));
const upgradeProgram = vi.hoisted(() => vi.fn(async () => "sig"));
const createBuffer = vi.hoisted(() => vi.fn(async () => "sig"));
const setBufferAuthority = vi.hoisted(() => vi.fn(async () => "sig"));
const openBuffers = vi.hoisted(() => ({
  record: vi.fn(async () => undefined),
  forget: vi.fn(async () => undefined),
}));

vi.mock("../../utils", () => ({
  PgCommand: { airdrop: { execute: airdrop }, build: { execute: vi.fn() } },
  PgCommon: {
    formatSeconds: String,
    makePlural: String,
    sleep: vi.fn(),
    timeout: <R>(promisable: Promise<R>) => promisable,
  },
  PgConnection: {
    cluster: "devnet",
    get isConnected() {
      return env.isConnected;
    },
    get isClusterDown() {
      return env.isClusterDown;
    },
    get current() {
      // A connection stays on the network it was taken for: on another one
      // the buffer does not exist, and its balance reads 0
      const switched = env.switchedNetwork;
      return {
        // The buffer's key is `Keypair.generate`'s; any other is the wallet's
        getBalance: async (key: { toBase58: () => string }) => {
          if (key.toBase58() === "Pg1111" && env.pgLamports !== undefined) {
            return env.pgLamports;
          }
          if (key.toBase58() !== "Buf1111") return env.balance;
          return switched ? 0 : env.bufferBalance();
        },
        rpcEndpoint: TEST_ENDPOINT.DEVNET,
        getMinimumBalanceForRentExemption: async () => 2_000_000_000,
        getAccountInfo: async (key: { toBase58: () => string }) => {
          if (key.toBase58() === "Buf1111") {
            if (env.accountReadFails) throw new Error("fetch failed");
            return env.bufferAccount;
          }
          if (program.readFails) throw new Error("program read failed");
          // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
          if (program.deploySlot === undefined) return null;
          const data = Buffer.alloc(45);
          if (key.toBase58() === "Data1111") {
            // eslint-disable-next-line unicorn/no-null -- as above
            if (!program.hasData) return null;
            data.writeBigUInt64LE(BigInt(program.deploySlot), 4);
          }
          return { data };
        },
        getSignatureStatuses: async (signatures: string[]) => {
          if (program.statusReadFails) throw new Error("status read failed");
          return {
            value: signatures.map((signature) => {
              if (signature === program.landed) {
                // eslint-disable-next-line unicorn/no-null -- a status's `err` is `null` on success
                return { err: null, confirmationStatus: "confirmed" };
              }
              return signature === "sig-failed"
                ? { err: "InstructionError", confirmationStatus: "confirmed" }
                : // eslint-disable-next-line unicorn/no-null -- the RPC answers `null` for a signature it does not know
                  null;
            }),
          };
        },
      };
    },
    getAirdropAmount: () => 5,
    getCluster: async () => {
      env.duringClusterRead();
      return env.cluster;
    },
    getReadBufferConnection: <T>(connection: T) => env.readBuffer ?? connection,
    getAirdropConnection: <T>(connection: T) => connection,
  },
  PgGlobal: {
    get deployState() {
      return env.deployState;
    },
    update: vi.fn(),
    onDidChangeDeployState: (listener: (state: string) => void) => {
      env.onDeployState = listener;
      return { dispose: vi.fn() };
    },
  },
  PgProgramInfo: {
    importedProgram: { bytes: sbpfV3 },
    get onChain() {
      return env.onChain;
    },
    pk: keyOf("Prog1111"),
    kp: { publicKey: keyOf("Prog1111") },
  },
  PgExplorer: { currentWorkspaceId: "id-a" },
  PgServer: { deploy: vi.fn() },
  PgTerminal: {
    bold: String,
    info: (text: string) => `info: ${text}`,
    success: String,
    error: String,
    warning: (text: string) => `warning: ${text}`,
    println: vi.fn(),
    get: async () => ({
      println: (line: string, ...rest: unknown[]) => {
        env.termLines.push(line);
        termPrintln(line, ...rest);
      },
      waitForInput: (msg: string) => env.waitForInput(msg),
      executeFromStr: (cmd: string) => env.executeFromStr(cmd),
    }),
  },
  PgTx: { send, confirm },
  TerminalLineError: class TerminalLineError extends Error {},
  PgView: { setMainSecondaryProgress: vi.fn() },
  PgWallet: {
    get current() {
      return env.standard ? standardWallet : pgWallet;
    },
    accounts: [],
    create: () => pgWallet,
    balance: 100,
    holdSwitch: () => {
      env.accountHolds++;
      return () => void env.accountHolds--;
    },
  },
  PgWeb3: {
    BpfLoaderUpgradeableProgram: {
      getBufferAccountSize: () => 10,
      // The program data always has room, so no upgrade extends it
      getProgramDataAccountSize: () => 0,
      getProgramDataAddress: () => ({ toBase58: () => "Data1111" }),
    },
    lamportsToSol: (lamports: number) => lamports / 1e9,
    solToLamports: (sol: number) => sol * 1e9,
    Keypair: {
      generate: () => ({ publicKey: { toBase58: () => "Buf1111" } }),
    },
    // Built only from a program account, to name its data account
    PublicKey: class {
      toBase58() {
        return "Data1111";
      }
    },
    SystemProgram: { transfer },
    ComputeBudgetProgram: {
      setComputeUnitPrice: (args: { microLamports: number }) => ({
        computeUnitPrice: args.microLamports,
      }),
    },
  },
}));

vi.mock("../checks", () => ({ checkWallet: vi.fn() }));
vi.mock("../create", () => ({ createCmd: <T>(cmd: T) => cmd }));
vi.mock("./bpf-loader-upgradeable", () => ({
  BpfLoaderUpgradeable: {
    createBuffer,
    extendProgram: send,
    loadBuffer,
    closeBuffer,
    deployProgram,
    upgradeProgram,
    setBufferAuthority,
  },
}));
vi.mock("./open-buffers", () => ({
  recordOpenBuffer: openBuffers.record,
  forgetOpenBuffer: openBuffers.forget,
}));

/** What a run says of a buffer it could not find, and could not prove gone */
const MAY_HOLD_SOL =
  "Its buffer Buf1111 may still hold SOL. Run `solana program close --buffers` to get it back.";

/** Run the deploy command's handler and return what it ended with */
const runDeploy = async () => {
  const { deploy } = await import("./deploy");
  return (
    deploy as unknown as {
      handle: (input: {
        signal: AbortSignal;
        lockStop: () => void;
      }) => Promise<unknown>;
    }
  )
    .handle({ signal: env.controller.signal, lockStop: vi.fn() })
    .catch((e: unknown) => e);
};

// A deploy that finished, failed, stopped, paused or was cancelled leaves
// the accounts free; a leaked hold would lock them until a reload
afterEach(() => {
  const leaked = env.accountHolds;
  env.accountHolds = 0;
  expect(leaked).toBe(0);
});

describe("commands/deploy, while the network is down", () => {
  let checkNetwork: () => void;

  beforeEach(async () => {
    const { deploy } = await import("./deploy");
    // Second: the mainnet refusal comes first
    [, checkNetwork] = deploy.preChecks as [unknown, () => void];
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  });

  afterEach(() => {
    env.isConnected = true;
    env.isClusterDown = false;
    env.deployState = "ready";
    vi.restoreAllMocks();
  });

  it("starts with a cluster that answers, or still connects", () => {
    expect(checkNetwork).not.toThrow();
    env.isConnected = undefined;
    expect(checkNetwork).not.toThrow();
  });

  it("refuses with a cluster that does not answer", () => {
    env.isConnected = false;
    expect(checkNetwork).toThrow(
      "Devnet is not responding. Deploy waits for the network."
    );
  });

  it("refuses a cluster whose slot stalled, as a refusal the stage can tell", () => {
    env.isClusterDown = true;
    expect(checkNetwork).toThrow(NetworkRefusedError);
  });

  it("refuses offline", () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect(checkNetwork).toThrow(
      "You're offline. Deploy waits for the network."
    );
  });

  it("still pauses a deploy under way", () => {
    env.isConnected = false;
    env.deployState = "loading";
    expect(checkNetwork).not.toThrow();
  });
});

describe("commands/deploy", () => {
  beforeEach(() => {
    env.controller = new AbortController();
    env.balance = 0;
    env.bufferBalance = async () => 0;
    env.switchedNetwork = false;
    env.cluster = "devnet";
    env.duringClusterRead = () => undefined;
    env.onChain = { deployed: false };
    env.waitForInput = async () => true;
    env.executeFromStr = async () => undefined;
    // A live buffer whose authority is the Playground wallet
    env.bufferAccount = {
      data: Buffer.concat([Buffer.alloc(5), pgWallet.publicKey.toBuffer()]),
    };
    env.accountReadFails = false;
    env.standard = false;
    env.pgLamports = undefined;
    transfer.mockClear();
    env.termLines = [];
    env.readBuffer = undefined;
    airdrop.mockClear();
    termPrintln.mockClear();
    send.mockClear();
    loadBuffer.mockReset();
    closeBuffer.mockReset();
    closeBuffer.mockImplementation(async () => "sig");
    deployProgram.mockReset();
    deployProgram.mockImplementation(async () => "sig");
    upgradeProgram.mockReset();
    upgradeProgram.mockImplementation(async () => "sig");
    confirm.mockReset();
    confirm.mockImplementation(async () => ({}));
    program.deploySlot = undefined;
    program.readFails = false;
    program.hasData = true;
    program.landed = undefined;
    program.statusReadFails = false;
    createBuffer.mockReset();
    createBuffer.mockImplementation(async () => "sig");
    setBufferAuthority.mockReset();
    setBufferAuthority.mockImplementation(async () => "sig");
    openBuffers.record.mockClear();
    openBuffers.forget.mockReset();
    openBuffers.forget.mockImplementation(async () => undefined);
    vi.mocked(PgTerminal.println).mockClear();
  });

  // HOO-2728: the network can move to mainnet while the pre-checks' wallet
  // question waits, so the run reads its own connection again before a send
  it("refuses before any send when its connection is on mainnet", async () => {
    env.cluster = "mainnet";
    env.balance = 100e9;

    const failure = await runDeploy();

    // By type: the stage counts no failure for exactly this error
    expect(failure).toBeInstanceOf(MainnetDeployRefusedError);
    expect(airdrop).not.toHaveBeenCalled();
    expect(createBuffer).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  // The network read waits on the RPC; a switch meanwhile refreshes the
  // program info for the other network, which must not pick deploy or upgrade
  it("deploys as the program info read with its connection, not after a switch", async () => {
    env.balance = 100e9;
    env.duringClusterRead = () => {
      env.onChain = { deployed: true };
    };

    await runDeploy();

    expect(deployProgram).toHaveBeenCalled();
  });

  // The deploy signs with the account it started with, so the hold must be
  // on while it sends, not only taken and released around it
  it("holds the accounts while it sends the deploy", async () => {
    env.balance = 100e9;
    let holdsDuringSend: number | undefined;
    deployProgram.mockImplementation(async () => {
      holdsDuringSend = env.accountHolds;
      return "sig";
    });

    await runDeploy();

    expect(holdsDuringSend).toBe(1);
  });

  it("prints the low balance notice as a warning", async () => {
    env.waitForInput = async () => {
      env.controller.abort();
      return true;
    };

    await runDeploy();

    expect(termPrintln).toHaveBeenCalledWith(
      expect.stringMatching(/^warning: Warning: /),
      { noColor: true }
    );
  });

  it("prints the load's retry notices as warnings", async () => {
    env.balance = 10_000_000_000;
    loadBuffer.mockImplementation(
      async (
        ...args: [
          key: unknown,
          bytes: unknown,
          opts: {
            onMissing: (count: number) => void;
            onRateLimit: (retryAfter: number) => void;
            onRefusal: (message: string) => void;
          }
        ]
      ) => {
        const opts = args[2];
        opts.onMissing(2);
        opts.onRateLimit(3);
        opts.onRefusal(
          "Transaction simulation failed: Insufficient funds for fee"
        );
        env.controller.abort();
        throw new Error("the segment was aborted");
      }
    );

    await runDeploy();

    expect(PgTerminal.println).toHaveBeenCalledWith(
      expect.stringMatching(/^warning: Warning: 2 .* not confirmed/),
      { noColor: true }
    );
    expect(PgTerminal.println).toHaveBeenCalledWith(
      expect.stringMatching(/^warning: Warning: Reached rate-limits/),
      { noColor: true }
    );
    expect(PgTerminal.println).toHaveBeenCalledWith(
      "warning: Warning: The cluster refused a buffer write (Transaction simulation failed: Insufficient funds for fee), sending it again...",
      { noColor: true }
    );
  });

  describe("the program check", () => {
    /** Deploy's last pre-check, with the program in the state a test gives */
    const checkProgram = async (state: Record<string, unknown>) => {
      const { PgProgramInfo } = await import("../../utils");
      const { deploy } = await import("./deploy");
      const { importedProgram } = PgProgramInfo;
      Object.assign(PgProgramInfo, state);
      try {
        const { preChecks } = deploy as unknown as {
          preChecks: Array<() => Promise<unknown>>;
        };
        // The stub is not a whole program, so the check goes on to refuse
        // after the notice these tests are about
        await preChecks
          .at(-1)?.()
          .catch(() => undefined);
      } finally {
        Object.assign(PgProgramInfo, {
          importedProgram,
          uuid: undefined,
          lastBuildFailed: undefined,
        });
      }
    };

    it("prints a program that is not built as a warning", async () => {
      await checkProgram({ importedProgram: undefined, uuid: undefined });

      expect(PgTerminal.println).toHaveBeenCalledWith(
        "warning: Warning: Program is not built.",
        { noColor: true }
      );
    });

    it("prints a last build that failed as a warning", async () => {
      await checkProgram({
        importedProgram: undefined,
        uuid: "uuid",
        lastBuildFailed: true,
      });

      expect(PgTerminal.println).toHaveBeenCalledWith(
        expect.stringMatching(/^warning: Warning: Your last build failed/),
        { noColor: true }
      );
    });

    // A passing build, an edit, then a refusal: the saved verdict is the pass
    // for the older code, so Deploy builds the current source first
    it("builds again when sign-in refused the last build", async () => {
      const { PgCommand } = await import("../../utils");
      const { clearBuildRefused, markBuildRefused } = await import(
        "../build/refused-build"
      );
      vi.mocked(PgCommand.build.execute).mockClear();
      markBuildRefused("id-a");
      try {
        await checkProgram({
          importedProgram: undefined,
          uuid: "uuid",
          lastBuildFailed: false,
        });
      } finally {
        clearBuildRefused("id-a");
      }

      expect(PgCommand.build.execute).toHaveBeenCalledTimes(1);
      expect(PgTerminal.println).toHaveBeenCalledWith(
        expect.stringMatching(/^warning: Warning: Your last build was refused/),
        { noColor: true }
      );
    });
  });

  it("asks for nothing more once stopped during the airdrop question", async () => {
    // The person presses Stop while the question waits, then answers yes
    env.waitForInput = async () => {
      env.controller.abort();
      return true;
    };

    const failure = await runDeploy();

    expect(isStopped(failure)).toBe(true);
    expect(airdrop).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("answers the airdrop question no when stopped, without waiting for the person", async () => {
    let answer: (value: boolean) => void = () => undefined;
    env.waitForInput = () =>
      new Promise((res) => {
        answer = res;
        env.controller.abort();
      });
    const executed: string[] = [];
    env.executeFromStr = async (cmd) => {
      executed.push(cmd);
      answer(cmd === "yes");
    };

    const failure = await runDeploy();

    expect(executed).toEqual(["no"]);
    expect(isStopped(failure)).toBe(true);
    expect(airdrop).not.toHaveBeenCalled();
  });

  /** What the terminal printed during the run, one string per line */
  const printed = () =>
    vi.mocked(PgTerminal.println).mock.calls.map(([line]) => String(line));

  it("closes the buffer when the load fails after a stop", async () => {
    env.balance = 10_000_000_000;
    loadBuffer.mockImplementation(async () => {
      env.controller.abort();
      throw new Error("the segment was aborted");
    });

    const failure = await runDeploy();

    expect(isStopped(failure)).toBe(true);
    expect(closeBuffer).toHaveBeenCalledTimes(1);
    expect((failure as Error).message).toContain("buffer account was closed");
    expect(openBuffers.forget).toHaveBeenCalledWith("Buf1111");
    expect(termPrintln).toHaveBeenCalledWith(
      "info: Stopping after this step…",
      {
        noColor: true,
      }
    );
  });

  /** A load that fails without a stop */
  const failTheLoad = () => {
    env.balance = 10_000_000_000;
    loadBuffer.mockImplementation(async () => {
      throw new Error("The RPC kept refusing buffer writes");
    });
  };

  it("closes the buffer without asking when the Deploy stage's load fails", async () => {
    failTheLoad();
    const asked = vi.fn(async () => true);
    env.waitForInput = asked;

    const failure = await PgDeployRun.runWith({
      confirmStaleBuild: async () => true,
      airdrop: true,
    })(runDeploy);

    expect(asked).not.toHaveBeenCalled();
    expect(closeBuffer).toHaveBeenCalledTimes(1);
    expect((failure as Error).message).toBe(
      "The RPC kept refusing buffer writes"
    );
  });

  it("does not call a buffer reclaimed that reads empty after the Deploy stage's close failed", async () => {
    failTheLoad();
    closeBuffer.mockRejectedValue(new Error("blockhash not found"));
    env.bufferBalance = async () => 0;

    const failure = await PgDeployRun.runWith({
      confirmStaleBuild: async () => true,
      airdrop: true,
    })(runDeploy);

    expect((failure as Error).message).toBe(
      `The RPC kept refusing buffer writes ${MAY_HOLD_SOL}`
    );
    expect(printed().join("\n")).not.toContain("Reclaim successful.");
    expect(openBuffers.forget).not.toHaveBeenCalled();
  });

  it("names the buffer and the close command, and reports, when the Deploy stage's close fails", async () => {
    failTheLoad();
    closeBuffer.mockImplementation(async () => {
      throw new Error("blockhash not found");
    });
    env.readBuffer = {
      rpcEndpoint: "https://read.test",
      getBalance: async () => 1_421_676_960,
      getAccountInfo: async () => env.bufferAccount,
    };
    const logged = memoryProvider();
    initLogger({ providers: [logged] });

    try {
      const failure = await PgDeployRun.runWith({
        confirmStaleBuild: async () => true,
        airdrop: true,
      })(runDeploy);

      expect((failure as Error).message).toBe(
        "The RPC kept refusing buffer writes Its buffer Buf1111 still holds " +
          "1.42 SOL. Run `solana program close --buffers -u 'https://read.test'` " +
          "to get it back."
      );
      expect(
        logged.entries.some(
          (entry) => entry.report && entry.context?.buffer === "Buf1111"
        )
      ).toBe(true);
    } finally {
      resetLogger();
    }
  });

  it("answers the reclaim question no when stopped, without waiting for the person", async () => {
    failTheLoad();
    let answer: (value: boolean) => void = () => undefined;
    env.waitForInput = (msg) =>
      new Promise((res) => {
        if (!msg.includes("reclaim SOL")) return res(true);
        answer = res;
        env.controller.abort();
      });
    const executed: string[] = [];
    env.executeFromStr = async (cmd) => {
      executed.push(cmd);
      answer(cmd === "yes");
    };

    await runDeploy();

    expect(executed).toEqual(["no"]);
    expect(closeBuffer).not.toHaveBeenCalled();
  });

  it("reads a kept buffer's balance through the read-buffer RPC", async () => {
    stopKeepingTheBuffer();
    // The selected connection reads the fresh buffer as empty, as the platform RPC does
    env.bufferBalance = async () => 0;
    env.readBuffer = {
      rpcEndpoint: "https://read.test",
      getBalance: async () => 1_421_676_960,
      getAccountInfo: async () => env.bufferAccount,
    };

    const failure = await runDeploy();

    expect((failure as Error).message).toContain(
      "Its buffer Buf1111 still holds 1.42 SOL. Run " +
        "`solana program close --buffers -u 'https://read.test'`"
    );
  });

  /** A stop whose buffer close fails every retry, so the buffer is kept */
  const stopKeepingTheBuffer = () => {
    env.balance = 10_000_000_000;
    loadBuffer.mockImplementation(async () => {
      env.controller.abort();
      throw new Error("the segment was aborted");
    });
    closeBuffer.mockImplementation(async () => {
      throw new Error("blockhash not found");
    });
  };

  it("names the SOL a buffer it could not close still holds", async () => {
    stopKeepingTheBuffer();
    env.bufferBalance = async () => 1_421_676_960;

    const failure = await runDeploy();

    expect(isStopped(failure)).toBe(true);
    expect((failure as Error).message).toContain(
      "Its buffer Buf1111 still holds 1.42 SOL."
    );
    // The stop settled it: the failure close does not try again
    expect(closeBuffer).toHaveBeenCalledTimes(5);
    expect(openBuffers.forget).not.toHaveBeenCalled();
    expect(printed().join("\n")).not.toContain("Buf1111");
  });

  it("reads a kept buffer on the deploy's network, not one chosen since", async () => {
    stopKeepingTheBuffer();
    env.bufferBalance = async () => 1_421_676_960;
    closeBuffer.mockImplementation(async () => {
      env.switchedNetwork = true;
      throw new Error("blockhash not found");
    });

    const failure = await runDeploy();

    expect((failure as Error).message).toContain(
      "Its buffer Buf1111 still holds 1.42 SOL."
    );
  });

  it('keeps "its SOL" when the kept buffer\'s balance cannot be read', async () => {
    stopKeepingTheBuffer();
    env.bufferBalance = async () => {
      throw new Error("429 Too Many Requests");
    };

    const failure = await runDeploy();

    expect(isStopped(failure)).toBe(true);
    expect((failure as Error).message).toContain(
      "Its buffer Buf1111 still holds its SOL."
    );
  });

  it("keeps a buffer that reads empty after its close failed on record, and names it", async () => {
    stopKeepingTheBuffer();
    // An RPC behind on the account answers 0 for one that still holds rent
    env.bufferBalance = async () => 0;

    const failure = await runDeploy();

    expect(isStopped(failure)).toBe(true);
    expect((failure as Error).message).toContain(MAY_HOLD_SOL);
    expect(openBuffers.forget).not.toHaveBeenCalled();
  });

  // A failure after `createBuffer` used to leave the buffer open, its address
  // nowhere, and its rent stranded
  describe("a deploy that fails after its buffer is created", () => {
    it("records the buffer before creating it", async () => {
      env.balance = 10_000_000_000;
      loadBuffer.mockResolvedValue(undefined);

      await runDeploy();

      expect(openBuffers.record).toHaveBeenCalledWith({
        address: "Buf1111",
        authority: "Pg1111",
        endpoint: TEST_ENDPOINT.DEVNET,
        cluster: "devnet",
        at: expect.any(String),
      });
      expect(openBuffers.record.mock.invocationCallOrder[0]).toBeLessThan(
        createBuffer.mock.invocationCallOrder[0]
      );
      // The deploy consumed it
      expect(openBuffers.forget).toHaveBeenCalledWith("Buf1111");
    });

    it("closes the buffer on a yes when the load fails, then fails with the load's error", async () => {
      env.balance = 10_000_000_000;
      loadBuffer.mockRejectedValue(new Error("write transaction dropped"));

      const failure = await runDeploy();

      expect((failure as Error).message).toBe("write transaction dropped");
      expect(isStopped(failure)).toBe(false);
      expect(closeBuffer).toHaveBeenCalledTimes(1);
      expect(env.termLines).toContain("Reclaim successful.");
      expect(openBuffers.forget).toHaveBeenCalledWith("Buf1111");
    });

    it("keeps the buffer and its record on a no after a failed load", async () => {
      env.balance = 10_000_000_000;
      loadBuffer.mockRejectedValue(new Error("write transaction dropped"));
      env.waitForInput = async () => false;

      await runDeploy();

      expect(closeBuffer).not.toHaveBeenCalled();
      expect(openBuffers.forget).not.toHaveBeenCalled();
      expect(env.termLines.join("\n")).toContain("Reclaim rejected.");
    });

    it("closes the buffer when the deploy transaction fails", async () => {
      env.balance = 10_000_000_000;
      loadBuffer.mockResolvedValue(undefined);
      deployProgram.mockRejectedValue(new Error("program deploy failed"));

      const failure = await runDeploy();

      expect((failure as Error).message).toContain("program deploy failed");
      expect(closeBuffer).toHaveBeenCalledTimes(1);
    });

    it("keeps the record and names the buffer when its close fails", async () => {
      env.balance = 10_000_000_000;
      env.bufferBalance = async () => 1_421_676_960;
      loadBuffer.mockRejectedValue(new Error("write transaction dropped"));
      closeBuffer.mockRejectedValue(new Error("blockhash not found"));

      const failure = await runDeploy();

      expect((failure as Error).message).toContain("write transaction dropped");
      expect(env.termLines.join("\n")).toContain(
        "Its buffer Buf1111 still holds 1.42 SOL."
      );
      expect(openBuffers.forget).not.toHaveBeenCalled();
    });

    it("keeps the record of a buffer that reads empty after a failed close", async () => {
      env.balance = 10_000_000_000;
      loadBuffer.mockResolvedValue(undefined);
      deployProgram.mockRejectedValue(new Error("program deploy failed"));
      closeBuffer.mockRejectedValue(new Error("account not found"));
      env.bufferBalance = async () => 0;

      await runDeploy();

      expect(printed().join("\n")).toContain(MAY_HOLD_SOL);
      expect(openBuffers.forget).not.toHaveBeenCalled();
    });

    it("rethrows the deploy's error when settling the buffer fails", async () => {
      env.balance = 10_000_000_000;
      loadBuffer.mockRejectedValue(new Error("write transaction dropped"));
      openBuffers.forget.mockRejectedValue(new Error("IndexedDB is gone"));

      const failure = await runDeploy();

      expect((failure as Error).message).toContain("write transaction dropped");
    });

    it("closes nothing and keeps the record when the create made no account", async () => {
      env.balance = 10_000_000_000;
      createBuffer.mockRejectedValue(new Error("blockhash not found"));
      // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
      env.bufferAccount = null;

      const failure = await runDeploy();

      expect((failure as Error).message).toContain("Exceeded maximum");
      expect(closeBuffer).not.toHaveBeenCalled();
      expect(openBuffers.forget).not.toHaveBeenCalled();
      expect(printed().join("\n")).not.toContain("buffer");
    });

    it("closes a buffer a failed create still made", async () => {
      env.balance = 10_000_000_000;
      createBuffer.mockRejectedValue(new Error("blockhash not found"));

      await runDeploy();

      expect(closeBuffer).toHaveBeenCalledTimes(1);
    });

    it("names a buffer it cannot read after a failed create, and sends no close", async () => {
      env.balance = 10_000_000_000;
      createBuffer.mockRejectedValue(new Error("blockhash not found"));
      env.accountReadFails = true;

      await runDeploy();

      expect(closeBuffer).not.toHaveBeenCalled();
      expect(openBuffers.forget).not.toHaveBeenCalled();
      expect(printed().join("\n")).toContain(
        "Could not check whether its buffer Buf1111 was created."
      );
    });

    it("sends no close for a created buffer already gone", async () => {
      env.balance = 10_000_000_000;
      loadBuffer.mockResolvedValue(undefined);
      // The deploy landed and consumed it; only its confirmation failed
      deployProgram.mockImplementation(async () => {
        // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
        env.bufferAccount = null;
        program.deploySlot = 9;
        program.landed = "sig-timeout";
        return "sig-timeout";
      });
      confirm.mockImplementation(async (signature) => {
        if (signature === "sig-timeout") throw new Error("timed out");
        return {};
      });

      const result = await runDeploy();

      expect(result).not.toBeInstanceOf(Error);
      expect(closeBuffer).not.toHaveBeenCalled();
      expect(openBuffers.forget).toHaveBeenCalledWith("Buf1111");
    });

    it("closes with the Playground wallet when the hand-over never landed", async () => {
      env.standard = true;
      env.balance = 10_000_000_000;
      loadBuffer.mockResolvedValue(undefined);
      setBufferAuthority.mockRejectedValue(new Error("blockhash not found"));

      await runDeploy();

      expect(closeBuffer).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ wallet: pgWallet })
      );
      expect(openBuffers.record).toHaveBeenCalledTimes(1);
    });

    it("closes with the standard wallet once the buffer names it, and records it", async () => {
      env.standard = true;
      env.balance = 10_000_000_000;
      loadBuffer.mockResolvedValue(undefined);
      // The hand-over lands, but every confirmation of it fails
      setBufferAuthority.mockRejectedValue(new Error("confirmation timed out"));
      env.bufferAccount = {
        data: Buffer.concat([
          Buffer.alloc(5),
          standardWallet.publicKey.toBuffer(),
        ]),
      };

      await runDeploy();

      expect(closeBuffer).toHaveBeenCalledTimes(1);
      expect(closeBuffer).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ wallet: standardWallet })
      );
      expect(openBuffers.record).toHaveBeenLastCalledWith(
        expect.objectContaining({ address: "Buf1111", authority: "Std1111" })
      );
    });
  });

  // HOO-3301: a failed final transaction read as a success when the RPC
  // answered nothing for the buffer
  describe.each([
    { last: "first deploy", before: undefined, send: deployProgram },
    { last: "upgrade", before: 5, send: upgradeProgram },
  ])("the outcome of the $last", ({ before, send: sendFinal }) => {
    const LANDED_SLOT = 9;

    beforeEach(() => {
      env.balance = 10_000_000_000;
      env.onChain = { deployed: before !== undefined, programDataLen: 1000 };
      program.deploySlot = before;
      loadBuffer.mockResolvedValue(undefined);
      confirm.mockImplementation(async (signature) => {
        if (signature === "sig-timeout") throw new Error("timed out");
        return signature === "sig-failed" ? { err: "InstructionError" } : {};
      });
    });

    const loseBuffer = () => {
      // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
      env.bufferAccount = null;
    };

    /** The final transaction takes the buffer and moves the program's deploy slot */
    const land = (signature: string) => {
      loseBuffer();
      program.deploySlot = LANDED_SLOT;
      program.landed = signature;
    };

    /** Another transaction, such as an extend in another tab, moves the slot */
    const moveSlot = () => {
      program.deploySlot = LANDED_SLOT;
    };

    const expectKeptAndNamed = (text: string) => {
      expect(text).toContain(MAY_HOLD_SOL);
      expect(closeBuffer).not.toHaveBeenCalled();
      expect(openBuffers.forget).not.toHaveBeenCalled();
    };

    describe("client-v2-deploy: A failed deploy whose buffer reads as missing", () => {
      it("fails, and keeps the buffer's record", async () => {
        sendFinal.mockImplementation(async () => {
          loseBuffer();
          return "sig-failed";
        });

        expect(await runDeploy()).toBeInstanceOf(Error);
        expectKeptAndNamed(printed().join("\n"));
        expect(printed().join("\n")).toContain(
          "Check Prog1111 before deploying again."
        );
      });

      it("fails the same when every send is refused", async () => {
        sendFinal.mockImplementation(async () => {
          loseBuffer();
          throw new Error("send refused");
        });

        const failure = await runDeploy();

        expect((failure as Error).message).toContain("send refused");
        expectKeptAndNamed(printed().join("\n"));
      });
    });

    describe("client-v2-deploy: A deploy that landed though its confirmation failed", () => {
      it("succeeds with the landed signature, not the failed retry's", async () => {
        sendFinal
          .mockImplementationOnce(async () => {
            land("sig-timeout");
            return "sig-timeout";
          })
          .mockImplementation(async () => "sig-failed");

        expect(await runDeploy()).toMatchObject({ signature: "sig-timeout" });
        expect(closeBuffer).not.toHaveBeenCalled();
        expect(openBuffers.forget).toHaveBeenCalledWith("Buf1111");
      });

      it("succeeds though the buffer still shows", async () => {
        sendFinal
          .mockImplementationOnce(async () => {
            program.landed = "sig-timeout";
            return "sig-timeout";
          })
          .mockImplementation(async () => "sig-failed");

        expect(await runDeploy()).toMatchObject({ signature: "sig-timeout" });
        expect(closeBuffer).not.toHaveBeenCalled();
      });
    });

    const expectUnknown = (failure: unknown) => {
      const { message } = failure as Error;
      expect(message).toContain(
        "Could not confirm whether the program was deployed. Check Prog1111 before deploying again."
      );
      expectKeptAndNamed(message);
    };

    describe("client-v2-deploy: Another transaction moved the program's deploy slot", () => {
      it("ends as unknown, not as a deploy", async () => {
        sendFinal.mockImplementation(async () => {
          loseBuffer();
          moveSlot();
          return "sig-failed";
        });

        expectUnknown(await runDeploy());
      });

      it("ends as unknown when the run's transactions cannot be read", async () => {
        sendFinal.mockImplementation(async () => {
          land("sig-timeout");
          program.statusReadFails = true;
          return "sig-timeout";
        });

        expectUnknown(await runDeploy());
      });
    });

    it("succeeds when only the read before the send failed", async () => {
      program.readFails = true;

      expect(await runDeploy()).toMatchObject({ signature: "sig" });
      expect(openBuffers.forget).toHaveBeenCalledWith("Buf1111");
    });

    it("ends as unknown when the program shows without its data account", async () => {
      sendFinal.mockImplementation(async () => {
        loseBuffer();
        moveSlot();
        program.hasData = false;
        return "sig-failed";
      });

      expectUnknown(await runDeploy());
    });

    describe("client-v2-deploy: The program cannot be read after the final transaction", () => {
      it("ends as unknown and names the buffer", async () => {
        sendFinal.mockImplementation(async () => {
          loseBuffer();
          program.readFails = true;
          return "sig-failed";
        });

        expectUnknown(await runDeploy());
      });

      it("ends as unknown when only the read before the send failed", async () => {
        program.readFails = true;
        sendFinal.mockImplementation(async () => {
          loseBuffer();
          program.readFails = false;
          return "sig-failed";
        });

        expectUnknown(await runDeploy());
      });

      it("ends as unknown when the buffer cannot be read", async () => {
        sendFinal.mockImplementation(async () => {
          env.accountReadFails = true;
          return "sig-failed";
        });

        expectUnknown(await runDeploy());
      });
    });

    it("closes the buffer of a failed deploy that still shows", async () => {
      sendFinal.mockImplementation(async () => "sig-failed");

      expect(await runDeploy()).toBeInstanceOf(Error);
      expect(closeBuffer).toHaveBeenCalledTimes(1);
      expect(openBuffers.forget).toHaveBeenCalledWith("Buf1111");
    });

    it("keeps the record when the close fails and the buffer then reads as missing", async () => {
      sendFinal.mockImplementation(async () => "sig-failed");
      closeBuffer.mockImplementation(async () => {
        loseBuffer();
        return "sig-failed";
      });

      await runDeploy();

      // The deploy can win the race with this close
      expect(printed().join("\n")).toContain(
        `Check Prog1111 before deploying again. ${MAY_HOLD_SOL}`
      );
      expect(openBuffers.forget).not.toHaveBeenCalled();
    });
  });

  // HOO-3301: reads an upgrade's program cannot give on an RPC that is up to date
  it.each([
    { read: "missing after the send", before: 5, after: undefined },
    { read: "missing before the send", before: undefined, after: 5 },
    { read: "older after the send", before: 5, after: 3 },
  ])(
    "ends an upgrade as unknown when its program reads as $read",
    async ({ before, after }) => {
      env.balance = 10_000_000_000;
      env.onChain = { deployed: true, programDataLen: 1000 };
      program.deploySlot = before;
      loadBuffer.mockResolvedValue(undefined);
      confirm.mockImplementation(async (signature) =>
        signature === "sig-failed" ? { err: "InstructionError" } : {}
      );
      upgradeProgram.mockImplementation(async () => {
        // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for a missing account
        env.bufferAccount = null;
        program.deploySlot = after;
        return "sig-failed";
      });

      expect(((await runDeploy()) as Error).message).toContain(
        "Could not confirm whether the program was deployed."
      );
      expect(openBuffers.forget).not.toHaveBeenCalled();
    }
  );

  describe("a cancelled deploy", () => {
    /** Pause during the write, answer "Continue deployment?" no, then `reclaim` */
    const cancelWith = (reclaim: boolean) => {
      env.balance = 10_000_000_000;
      loadBuffer.mockImplementation(async () => env.onDeployState("paused"));
      env.waitForInput = async (msg) =>
        msg.includes("Continue deployment?") ? false : reclaim;
    };

    it("closes the buffer on yes", async () => {
      cancelWith(true);

      const failure = await runDeploy();

      expect((failure as Error).message).toBe("Deployment cancelled");
      expect(closeBuffer).toHaveBeenCalledTimes(1);
      expect(env.termLines).toContain("Reclaim successful.");
      expect(openBuffers.forget).toHaveBeenCalledWith("Buf1111");
    });

    it("names the buffer when the close on yes fails", async () => {
      cancelWith(true);
      closeBuffer.mockRejectedValue(new Error("blockhash not found"));
      env.bufferBalance = async () => 1_421_676_960;

      await runDeploy();

      expect(env.termLines.join("\n")).toContain(
        "Its buffer Buf1111 still holds 1.42 SOL."
      );
      expect(openBuffers.forget).not.toHaveBeenCalled();
    });

    it("does not call a buffer that reads empty after a failed close reclaimed", async () => {
      cancelWith(true);
      closeBuffer.mockRejectedValue(new Error("blockhash not found"));
      env.bufferBalance = async () => 0;

      await runDeploy();

      expect(env.termLines).toContain(MAY_HOLD_SOL);
      expect(openBuffers.forget).not.toHaveBeenCalled();
    });

    it("keeps the buffer and its record on no", async () => {
      cancelWith(false);

      const failure = await runDeploy();

      expect((failure as Error).message).toBe("Deployment cancelled");
      expect(closeBuffer).not.toHaveBeenCalled();
      expect(openBuffers.forget).not.toHaveBeenCalled();
    });
  });
  describe("the signer a run starts with", () => {
    it("keeps signing the final deploy with the Playground wallet when a wallet connects mid-run", async () => {
      env.balance = 10_000_000_000;
      loadBuffer.mockResolvedValue(undefined);
      // A connect during the write makes the extension the current wallet
      createBuffer.mockImplementation(async () => {
        env.standard = true;
        return "sig";
      });

      const result = await runDeploy();

      expect(result).not.toBeInstanceOf(Error);
      const [, , , options] = deployProgram.mock.calls[0] as unknown as [
        unknown,
        unknown,
        unknown,
        { wallet: unknown }
      ];
      expect(options.wallet).toBe(pgWallet);
    });

    it("keeps signing the funding transfer with the standard wallet it started with", async () => {
      env.standard = true;
      env.balance = 10_000_000_000;
      loadBuffer.mockResolvedValue(undefined);

      await runDeploy();

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ transfer: expect.anything() }),
        expect.objectContaining({ wallet: standardWallet })
      );
    });
  });

  describe("a deploy from a standard wallet", () => {
    const FEE = 5000;
    /** The returns to the standard wallet, in lamports */
    const returns = () =>
      transfer.mock.calls
        .map(([args]) => args)
        .filter(
          (args) =>
            args.fromPubkey === pgWallet.publicKey &&
            args.toPubkey === standardWallet.publicKey
        )
        .map((args) => args.lamports);
    /** Move the Playground wallet's lamports by `delta` */
    const movePg = (delta: number) => {
      env.pgLamports = (env.pgLamports ?? 0) + delta;
    };
    /** A transfer moves the Playground wallet's lamports once it is sent */
    const landTransfer = async (...args: unknown[]) => {
      type Ix = {
        transfer?: { fromPubkey: unknown; toPubkey: unknown; lamports: number };
      };
      const ixs = (Array.isArray(args[0]) ? args[0] : [args[0]]) as Ix[];
      const t = ixs.find((ix) => ix?.transfer)?.transfer;
      if (t && env.pgLamports !== undefined) {
        if (t.toPubkey === pgWallet.publicKey) env.pgLamports += t.lamports;
        if (t.fromPubkey === pgWallet.publicKey) env.pgLamports -= t.lamports;
      }
      return "sig";
    };
    afterEach(() => send.mockImplementation(async () => "sig"));
    /** The Playground wallet starts with 1 SOL; the funding transfer adds 2.1 */
    const fromStandard = () => {
      env.standard = true;
      env.balance = 10_000_000_000;
      env.pgLamports = 1_000_000_000;
      loadBuffer.mockResolvedValue(undefined);
      send.mockImplementation(landTransfer);
      // The buffer and the fees spend all but 0.09 SOL of what came in
      createBuffer.mockImplementation(async () => {
        movePg(-2_010_000_000);
        return "sig";
      });
    };

    it("returns what the Playground wallet holds over its balance before the run", async () => {
      fromStandard();

      const result = await runDeploy();

      expect(result).not.toBeInstanceOf(Error);
      expect(returns()).toEqual([90_000_000 - FEE]);
      // A compute unit price of 0 keeps the priority fee off, so the fee is exact
      expect(send).toHaveBeenCalledWith(
        [
          { computeUnitPrice: 0 },
          { transfer: expect.objectContaining({ lamports: 90_000_000 - FEE }) },
        ],
        expect.objectContaining({ wallet: pgWallet })
      );
      expect(vi.mocked(PgTerminal.println).mock.calls.join("\n")).toContain(
        "Returned 0.09 SOL to Phantom."
      );
    });

    it("returns to the account that funded the run, not the one the extension switched to meanwhile", async () => {
      fromStandard();
      const funder = standardWallet.publicKey;
      const other = keyOf("Other1111");
      createBuffer.mockImplementation(async () => {
        movePg(-2_010_000_000);
        // The user switches the extension to another account mid-run
        standardWallet.publicKey = other;
        return "sig";
      });

      try {
        const result = await runDeploy();

        expect(result).not.toBeInstanceOf(Error);
        const toFunder = transfer.mock.calls.filter(
          ([args]) =>
            args.fromPubkey === pgWallet.publicKey && args.toPubkey === funder
        );
        const toOther = transfer.mock.calls.filter(
          ([args]) => args.toPubkey === other
        );
        expect(toFunder.map(([args]) => args.lamports)).toEqual([
          90_000_000 - FEE,
        ]);
        expect(toOther).toEqual([]);
      } finally {
        standardWallet.publicKey = funder;
      }
    });

    it("never returns more than the extension sent, whatever else lands in the Playground wallet", async () => {
      fromStandard();
      // The deploy spends 0.01 SOL while a top-up of 5 SOL lands meanwhile
      createBuffer.mockImplementation(async () => {
        movePg(-10_000_000 + 5_000_000_000);
        return "sig";
      });

      await runDeploy();

      expect(returns()).toEqual([2_100_000_000 - FEE]);
      // The top-up stays in the Playground wallet
      expect(env.pgLamports).toBeGreaterThanOrEqual(
        1_000_000_000 + 5_000_000_000 - 10_000_000
      );
    });

    it("returns after a failed deploy, once its buffer is closed", async () => {
      fromStandard();
      deployProgram.mockRejectedValue(new Error("custom program error: 0x1"));
      // The close gives the buffer's rent back to the Playground wallet
      closeBuffer.mockImplementation(async () => {
        movePg(2_000_000_000);
        // eslint-disable-next-line unicorn/no-null -- a closed account reads `null`
        env.bufferAccount = null;
        return "sig";
      });

      const failure = await runDeploy();

      expect((failure as Error).message).toContain("custom program error");
      expect(closeBuffer).toHaveBeenCalled();
      expect(returns()).toEqual([2_090_000_000 - FEE]);
      expect(closeBuffer.mock.invocationCallOrder[0]).toBeLessThan(
        send.mock.invocationCallOrder.at(-1) ?? 0
      );
    });

    it("returns what came in when the deploy fails before any buffer", async () => {
      fromStandard();
      createBuffer.mockRejectedValue(new Error("blockhash not found"));
      // eslint-disable-next-line unicorn/no-null -- no buffer was made
      env.bufferAccount = null;

      await runDeploy();

      expect(returns()).toEqual([2_100_000_000 - FEE]);
    });

    it("returns after a stop during the write, once its buffer is closed", async () => {
      fromStandard();
      loadBuffer.mockImplementation(async () => env.controller.abort());
      closeBuffer.mockImplementation(async () => {
        movePg(2_000_000_000);
        // eslint-disable-next-line unicorn/no-null -- a closed account reads `null`
        env.bufferAccount = null;
        return "sig";
      });

      const failure = await runDeploy();

      expect(isStopped(failure)).toBe(true);
      expect(returns()).toEqual([2_090_000_000 - FEE]);
    });

    it("sends once when a return lands but its send reports a failure", async () => {
      fromStandard();
      let failedOnce = false;
      send.mockImplementation(async (...args: unknown[]) => {
        const sig = await landTransfer(...args);
        const opts = args[1] as { wallet?: unknown } | undefined;
        if (opts?.wallet === pgWallet && !failedOnce) {
          failedOnce = true;
          throw new Error("confirmation timed out");
        }
        return sig;
      });

      const result = await runDeploy();

      expect(result).not.toBeInstanceOf(Error);
      expect(returns()).toEqual([90_000_000 - FEE]);
      expect(env.pgLamports).toBe(1_000_000_000 + FEE);
    });

    it("sends nothing extra when a return lands but its confirmation throws, with outside SOL present", async () => {
      fromStandard();
      // A top-up of 5 SOL lands meanwhile, so the balance alone would owe more
      createBuffer.mockImplementation(async () => {
        movePg(-10_000_000 + 5_000_000_000);
        return "sig";
      });
      let armed = false;
      send.mockImplementation(async (...args: unknown[]) => {
        const sig = await landTransfer(...args);
        const opts = args[1] as { wallet?: unknown } | undefined;
        if (opts?.wallet === pgWallet && !armed) {
          armed = true;
          confirm.mockRejectedValueOnce(new Error("confirmation timed out"));
        }
        return sig;
      });

      const result = await runDeploy();

      expect(result).not.toBeInstanceOf(Error);
      expect(returns()).toEqual([2_100_000_000 - FEE]);
    });

    /** A return to the standard wallet: its send never lands, and its confirmation throws, `drops` times */
    const dropReturns = (drops: number) => {
      let dropped = 0;
      send.mockImplementation(async (...args: unknown[]) => {
        const ixs = (Array.isArray(args[0]) ? args[0] : [args[0]]) as {
          transfer?: { toPubkey: unknown };
        }[];
        const isReturn = ixs.some(
          (ix) => ix?.transfer?.toPubkey === standardWallet.publicKey
        );
        if (isReturn && dropped < drops) {
          dropped++;
          confirm.mockRejectedValueOnce(new Error("block height exceeded"));
          return "dropped-sig";
        }
        return landTransfer(...args);
      });
    };
    const printedLines = () =>
      vi.mocked(PgTerminal.println).mock.calls.join("\n");

    it("prints no Returned line when every return send is dropped, and says the SOL stayed", async () => {
      fromStandard();
      vi.mocked(PgTerminal.println).mockClear();
      dropReturns(Infinity);

      const result = await runDeploy();

      expect(result).not.toBeInstanceOf(Error);
      expect(printedLines()).not.toContain("Returned");
      expect(printedLines()).toContain("stayed in your Playground wallet");
      expect(env.pgLamports).toBe(1_000_000_000 + 90_000_000);
    });

    it("still owes the whole amount to the retry after a dropped send", async () => {
      fromStandard();
      vi.mocked(PgTerminal.println).mockClear();
      dropReturns(1);

      await runDeploy();

      expect(returns()).toEqual([90_000_000 - FEE, 90_000_000 - FEE]);
      expect(printedLines()).toContain("Returned 0.09 SOL to Phantom.");
      expect(env.pgLamports).toBe(1_000_000_000 + FEE);
    });

    it("sends nothing back and asks nothing more when the first approval is declined", async () => {
      fromStandard();
      send.mockImplementation(async (...args: unknown[]) => {
        const opts = args[1] as { wallet?: unknown } | undefined;
        if (opts?.wallet === standardWallet)
          throw new Error("User rejected the request.");
        return landTransfer(...args);
      });

      const failure = await runDeploy();

      expect(failure).toBeInstanceOf(Error);
      expect(returns()).toEqual([]);
      expect(createBuffer).not.toHaveBeenCalled();
      expect(PgDeployRun.state.approval).toBeNull();
    });

    it("sends nothing when nothing is left over", async () => {
      fromStandard();
      createBuffer.mockImplementation(async () => {
        movePg(-2_100_000_000);
        return "sig";
      });

      await runDeploy();

      expect(returns()).toEqual([]);
    });

    it("says how much stayed when the return fails, and the deploy still succeeds", async () => {
      fromStandard();
      send.mockImplementation(async (...args: unknown[]) => {
        const opts = args[1] as { wallet?: unknown } | undefined;
        if (opts?.wallet === pgWallet) throw new Error("blockhash not found");
        return landTransfer(...args);
      });

      const result = await runDeploy();

      expect(result).not.toBeInstanceOf(Error);
      expect(vi.mocked(PgTerminal.println).mock.calls.join("\n")).toContain(
        "0.09 SOL stayed in your Playground wallet."
      );
    });

    it("names the two approvals while it waits on the standard wallet", async () => {
      fromStandard();
      const approvals: unknown[] = [];
      const sub = PgDeployRun.onDidChange((state) =>
        approvals.push(state.approval)
      );
      try {
        await runDeploy();
      } finally {
        sub.dispose();
      }

      expect(approvals).toContainEqual({ wallet: "Phantom", n: 1 });
      expect(approvals).toContainEqual({ wallet: "Phantom", n: 2 });
      expect(PgDeployRun.state.approval).toBeNull();
    });

    it("names the approval when the standard wallet closes the buffer it holds", async () => {
      fromStandard();
      deployProgram.mockRejectedValue(new Error("custom program error: 0x1"));
      env.bufferAccount = {
        data: Buffer.concat([
          Buffer.alloc(5),
          standardWallet.publicKey.toBuffer(),
        ]),
      };
      const approvals: unknown[] = [];
      const sub = PgDeployRun.onDidChange((state) =>
        approvals.push(state.approval)
      );
      try {
        await runDeploy();
      } finally {
        sub.dispose();
      }

      expect(closeBuffer).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ wallet: standardWallet })
      );
      expect(approvals).toContainEqual({ wallet: "Phantom", n: "close" });
      expect(PgDeployRun.state.approval).toBeNull();
    });

    it("never returns anything for a Playground deploy", async () => {
      env.balance = 10_000_000_000;
      loadBuffer.mockResolvedValue(undefined);

      await runDeploy();

      expect(returns()).toEqual([]);
    });
  });
});
