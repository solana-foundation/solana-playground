import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The run's transactions the chain took: one that landed, and one that also confirms */
const chain = vi.hoisted(() => ({
  landed: undefined as string | undefined,
  confirmed: undefined as string | undefined,
}));
/** The selected connection and the read-buffer RPC, which alone sees the fresh buffer */
const rpc = vi.hoisted(() => ({
  selected: {
    rpcEndpoint: "https://platform.test",
    getMinimumBalanceForRentExemption: async (length: number) => length,
    // eslint-disable-next-line unicorn/no-null -- web3's `getAccountInfo` answers `null` for no account
    getAccountInfo: vi.fn<(key: unknown) => Promise<object | null>>(
      // eslint-disable-next-line unicorn/no-null -- as above
      async () => null
    ),
    getSignatureStatuses: vi.fn(async (signatures: string[]) => ({
      value: signatures.map((signature) =>
        signature === chain.landed
          ? // eslint-disable-next-line unicorn/no-null -- a status's `err` is `null` on success
            { err: null, confirmationStatus: "confirmed" }
          : // eslint-disable-next-line unicorn/no-null -- the RPC answers `null` for a signature it does not know
            null
      ),
    })),
  },
  readBuffer: {
    rpcEndpoint: "https://read.test",
    getAccountInfo: vi.fn(async () => ({} as object | null)),
  },
}));
const loader = vi.hoisted(() => ({
  extendProgram: vi.fn(async () => "sig-extend"),
  createBuffer: vi.fn(async () => "sig-buffer"),
  loadBuffer: vi.fn<(...args: unknown[]) => Promise<undefined>>(
    async () => undefined
  ),
  closeBuffer: vi.fn(async () => "sig-close"),
  deployProgram: vi.fn(async () => "sig-failed"),
  upgradeProgram: vi.fn(async () => "sig-failed"),
}));
const println = vi.hoisted(() => vi.fn());

// The utils barrel needs build-time globals the unit runner does not define
vi.mock("../../../../utils", () => {
  const pk = { toBase58: () => "Wa11et", equals: () => true };
  return {
    PgConnection: {
      cluster: "devnet",
      clusterIsStale: false,
      hasClusterReadFailed: false,
      current: rpc.selected,
      getReadBufferConnection: () => rpc.readBuffer,
    },
    PgProgramInfo: { pk, kp: { publicKey: pk }, uuid: "u" },
    PgWallet: {
      accounts: [{}],
      currentIndex: 0,
      create: () => ({ publicKey: pk }),
    },
    PgWeb3: {
      Keypair: {
        generate: () => ({ publicKey: { toBase58: () => "Buf1111" } }),
      },
      BpfLoaderUpgradeableProgram: { getBufferAccountSize: (n: number) => n },
      PublicKey: class {
        constructor(readonly address: string) {}
        toBase58() {
          return this.address;
        }
      },
    },
    PgTerminal: { println, warning: (text: string) => `warning: ${text}` },
  };
});
vi.mock("../../../../commands/deploy/bpf-loader-upgradeable", () => ({
  BpfLoaderUpgradeable: loader,
}));
// Sends once. One that does not confirm fails unless the send's own check passes
vi.mock("../../../../commands/deploy/deploy", () => ({
  sendAndConfirmTxWithRetriesFor:
    () =>
    async (
      send: () => Promise<string>,
      // eslint-disable-next-line layers/curry-order -- the order `sendAndConfirmTxWithRetriesFor` returns
      check: () => Promise<boolean>
    ) => {
      const signature = await send();
      if (signature === chain.confirmed) return signature;
      if (!(await check())) throw new Error("not confirmed");
      return signature;
    },
}));
vi.mock("./real-run", () => ({
  currentTarget: () => ({
    workspace: "lumberjack",
    endpoint: "https://platform.test",
    cluster: "devnet",
  }),
  runOnDevnet: () => vi.fn(),
}));
vi.mock("./build", () => ({ runBuild: vi.fn() }));

import { PgConnection } from "../../../../utils";
import { runDeploy } from "./deploy";
import { realDeployPort } from "./real-deploy";

/** A port that has passed its refusal and read its wallet and program, as `runDeploy` asks them */
const startedPort = () => {
  const port = realDeployPort();
  expect(port.refusal()).toBeNull();
  expect(port.wallet()).toBe("Wa11et");
  expect(port.program().id).toBe("Wa11et");
  return port;
};

describe("realDeployPort().refusal", () => {
  // HOO-2728: right after a switch to a custom RPC the cached name is still
  // the old network's, which may hide mainnet behind "devnet"
  it("refuses while the network's name is still the previous endpoint's", () => {
    Object.defineProperty(PgConnection, "clusterIsStale", {
      value: true,
      configurable: true,
    });
    try {
      expect(realDeployPort().refusal()).toBe(
        "The network is still loading. Try again in a moment."
      );
    } finally {
      Object.defineProperty(PgConnection, "clusterIsStale", {
        value: false,
        configurable: true,
      });
    }
  });
});

describe("realDeployPort().refusal on a failed read", () => {
  // A custom RPC that is down never stops being stale; the learner gets the
  // devnet line, not a wait that never ends
  it("says devnet when the network's read failed", () => {
    const set = (key: string, value: unknown) =>
      Object.defineProperty(PgConnection, key, { value, configurable: true });
    set("clusterIsStale", true);
    set("hasClusterReadFailed", true);
    set("cluster", undefined);
    try {
      expect(realDeployPort().refusal()).toBe(
        "Tutorials deploy to devnet. Switch the network to devnet in Settings and try again."
      );
    } finally {
      set("clusterIsStale", false);
      set("hasClusterReadFailed", false);
      set("cluster", "devnet");
    }
  });
});

describe("realDeployPort().writeBuffer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("checks the new buffer through the read-buffer RPC and hands onWrite to loadBuffer", async () => {
    const onWrite = vi.fn();

    await startedPort().writeBuffer(new Uint8Array(10), onWrite);

    expect(rpc.readBuffer.getAccountInfo).toHaveBeenCalled();
    expect(rpc.selected.getAccountInfo).not.toHaveBeenCalled();
    expect(loader.loadBuffer.mock.calls[0][2]).toMatchObject({ onWrite });
  });

  it("prints a refused write and a rate limit as warnings, as the Deploy stage does", async () => {
    loader.loadBuffer.mockImplementationOnce(async (...args: unknown[]) => {
      const opts = args[2] as {
        onRefusal: (message: string) => void;
        onRateLimit: (retryAfter: number, reason: string) => void;
      };
      opts.onRefusal(
        "Transaction simulation failed: Insufficient funds for fee"
      );
      opts.onRateLimit(10, "Solana RPC: Too many requests");
      return undefined;
    });

    await startedPort().writeBuffer(new Uint8Array(10), vi.fn());

    expect(println.mock.calls).toEqual([
      [
        "warning: Warning: The cluster refused a buffer write (Transaction simulation failed: Insufficient funds for fee), sending it again...",
        { noColor: true },
      ],
      [
        "warning: Warning: Reached rate-limits (Solana RPC: Too many requests), waiting 10s...",
        { noColor: true },
      ],
    ]);
  });

  it("sends on the connection the run started on after the settings switch it", async () => {
    const port = startedPort();
    const switched = {
      rpcEndpoint: "https://other.test",
      getMinimumBalanceForRentExemption: async () => 1,
      getAccountInfo: vi.fn(async () => ({} as object | null)),
    };
    const mutable = PgConnection as { current: unknown };
    mutable.current = switched;
    try {
      await port.writeBuffer(new Uint8Array(10), vi.fn());
    } finally {
      mutable.current = rpc.selected;
    }

    expect(loader.createBuffer.mock.calls[0]).toContainEqual(
      expect.objectContaining({ connection: rpc.selected })
    );
    expect(loader.loadBuffer.mock.calls[0][2]).toMatchObject({
      connection: rpc.selected,
    });
  });

  it("prints how to reclaim a buffer it could not close after a failed write", async () => {
    loader.loadBuffer.mockRejectedValueOnce(new Error("writes refused"));
    loader.closeBuffer.mockRejectedValueOnce(new Error("blockhash not found"));

    const writing = startedPort().writeBuffer(new Uint8Array(10), vi.fn());

    await expect(writing).rejects.toThrow("writes refused");
    expect(println).toHaveBeenCalledWith(
      "Its buffer Buf1111 could not be closed. Run " +
        "`solana program close --buffers -u 'https://read.test'` to reclaim its SOL."
    );
  });
});

// SIMD-0433: `Upgrade` resizes the program data from the buffer's rent
describe("tutorial-runs: A tutorial upgrade to a larger binary", () => {
  const LENGTH = 10;
  /** `FEE_HEADROOM` of `runDeploy` */
  const FEES = 20_000_000;

  beforeEach(() => {
    vi.clearAllMocks();
    chain.confirmed = "sig-upgrade";
    loader.upgradeProgram.mockImplementationOnce(async () => "sig-upgrade");
  });

  /** Runs the card's deploy of a program on chain that the build outgrew */
  const runUpgrade = (balance: number) => {
    const port = realDeployPort();
    vi.spyOn(port, "program").mockReturnValue({
      id: port.program().id,
      keypair: true,
      stale: false,
      length: LENGTH,
    });
    vi.spyOn(port, "bytes").mockResolvedValue({
      ok: true,
      bytes: new Uint8Array(LENGTH),
    });
    vi.spyOn(port, "onChain").mockResolvedValue({
      deployed: true,
      authority: "Wa11et",
    });
    vi.spyOn(port.funding, "balance").mockResolvedValue(balance);
    vi.spyOn(port, "instructions").mockReturnValue([]);
    return runDeploy(port, "deploy", vi.fn());
  };

  it("sends the upgrade with no extend before it", async () => {
    const result = await runUpgrade(1_000_000_000);

    expect(loader.extendProgram).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      upgraded: true,
      signature: "sig-upgrade",
    });
  });

  it("needs the buffer's rent and the fees only", async () => {
    await expect(runUpgrade(LENGTH + FEES)).resolves.toMatchObject({
      ok: true,
    });
  });
});

// HOO-3301: no transaction confirms unless a test says so, so only a send's
// own check can call it landed
describe.each([{ last: "deploy" }, { last: "upgrade" }] as const)(
  "realDeployPort().$last after a failed transaction",
  ({ last }) => {
    const BEFORE = 5;
    const LANDED = 9;
    let deploySlot: number | undefined;

    beforeEach(() => {
      vi.clearAllMocks();
      chain.landed = undefined;
      chain.confirmed = undefined;
      deploySlot = last === "upgrade" ? BEFORE : undefined;
      rpc.selected.getAccountInfo.mockImplementation(async () => {
        // eslint-disable-next-line unicorn/no-null -- web3's `getAccountInfo` answers `null` for no account
        if (deploySlot === undefined) return null;
        // Read as the program account, then as its data account
        const data = Buffer.alloc(45);
        data.writeBigUInt64LE(BigInt(deploySlot), 4);
        return { data };
      });
      // eslint-disable-next-line unicorn/no-null -- as above
      rpc.readBuffer.getAccountInfo.mockImplementation(async () => null);
    });

    afterEach(() => {
      rpc.readBuffer.getAccountInfo.mockImplementation(async () => ({}));
      // eslint-disable-next-line unicorn/no-null -- as above
      rpc.selected.getAccountInfo.mockImplementation(async () => null);
    });

    const sendLast = () => {
      const port = startedPort();
      return last === "deploy"
        ? port.deploy("Buf1111", 4)
        : port.upgrade("Buf1111");
    };
    const sent =
      last === "deploy" ? loader.deployProgram : loader.upgradeProgram;

    describe("tutorial-runs: A failed tutorial deploy whose buffer reads as missing", () => {
      it("fails instead of answering the failed signature", async () => {
        await expect(sendLast()).rejects.toThrow(
          "The transaction failed, and its buffer could not be found"
        );
      });
    });

    it("answers a confirmed transaction's signature", async () => {
      chain.confirmed = "sig-confirmed";
      sent.mockImplementationOnce(async () => "sig-confirmed");

      await expect(sendLast()).resolves.toBe("sig-confirmed");
    });

    it("does not take another transaction's deploy slot for its own", async () => {
      sent.mockImplementationOnce(async () => {
        deploySlot = LANDED;
        return "sig-failed";
      });

      await expect(sendLast()).rejects.toThrow(
        "Could not confirm whether the program was deployed."
      );
    });

    it("answers the signature of its transaction that landed unconfirmed", async () => {
      sent.mockImplementationOnce(async () => {
        deploySlot = LANDED;
        chain.landed = "sig-landed";
        return "sig-landed";
      });

      await expect(sendLast()).resolves.toBe("sig-landed");
    });

    it("says the outcome is unknown when the program cannot be read", async () => {
      sent.mockImplementationOnce(async () => {
        rpc.selected.getAccountInfo.mockRejectedValue(new Error("rpc down"));
        return "sig-failed";
      });

      await expect(sendLast()).rejects.toThrow(
        "Could not confirm whether the program was deployed. Check Wa11et before deploying again. " +
          "Its buffer Buf1111 may still hold SOL. Run `solana program close --buffers -u 'https://read.test'` to get it back."
      );
    });
  }
);

describe("realDeployPort().closeBuffer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chain.landed = undefined;
    chain.confirmed = undefined;
  });

  it("prints nothing after a confirmed close", async () => {
    chain.confirmed = "sig-close";

    await startedPort().closeBuffer("Buf1111");

    expect(loader.closeBuffer).toHaveBeenCalledTimes(1);
    expect(println).not.toHaveBeenCalled();
  });

  it("names a buffer that reads as missing after a failed close", async () => {
    // Shows before the close, and not after it
    rpc.readBuffer.getAccountInfo
      .mockResolvedValueOnce({})
      // eslint-disable-next-line unicorn/no-null -- web3's `getAccountInfo` answers `null` for no account
      .mockResolvedValueOnce(null);

    await startedPort().closeBuffer("Buf1111");

    expect(loader.closeBuffer).toHaveBeenCalledTimes(1);
    expect(println).toHaveBeenCalledWith(
      expect.stringContaining("Its buffer Buf1111 may still hold SOL.")
    );
  });

  it("still closes a buffer it could not read first", async () => {
    chain.confirmed = "sig-close";
    rpc.readBuffer.getAccountInfo.mockRejectedValueOnce(new Error("rpc down"));

    await startedPort().closeBuffer("Buf1111");

    expect(loader.closeBuffer).toHaveBeenCalledTimes(1);
  });

  it("names a buffer that reads as missing, and sends no close", async () => {
    // eslint-disable-next-line unicorn/no-null -- web3's `getAccountInfo` answers `null` for no account
    rpc.readBuffer.getAccountInfo.mockResolvedValueOnce(null);

    await startedPort().closeBuffer("Buf1111");

    expect(loader.closeBuffer).not.toHaveBeenCalled();
    // The deploy whose failure asked for the close can still have landed
    expect(println).toHaveBeenCalledWith(
      expect.stringContaining(
        "Check Wa11et before deploying again. Its buffer Buf1111 may still hold SOL."
      )
    );
  });

  it("names a buffer whose close failed", async () => {
    loader.closeBuffer.mockRejectedValueOnce(new Error("blockhash not found"));

    await startedPort().closeBuffer("Buf1111");

    expect(println).toHaveBeenCalledWith(
      expect.stringContaining("Its buffer Buf1111 could not be closed.")
    );
  });
});
