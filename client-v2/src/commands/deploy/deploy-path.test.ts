// @vitest-environment node -- web3's keys reject jsdom's Uint8Array
// A file of its own: the command's pre-checks run against a fake devnet, with the legacy barrel replaced
import { Keypair } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Endpoint } from "@/entities/cluster";
import { PgSession } from "@/features/auth";
import { deployPathPicks } from "@/features/deploy";
import { fakeChainFor } from "@/features/deploy/model/kora/__fixtures__/fake-chain";

import * as checks from "../checks";
import * as koraCommand from "./deploy-kora";

// The first test loads the whole command graph, which is slow on a busy machine
vi.setConfig({ testTimeout: 30_000 });

const payerKeypair = Keypair.generate();
const PAYER = payerKeypair.publicKey;
const wallet = Keypair.generate();
const programKeypair = Keypair.generate();

const env = vi.hoisted(() => ({
  chain: undefined as undefined | { connection: unknown },
  cluster: "devnet",
  isSignedIn: true,
  /** What `PgProgramInfo.onChain` says, which `checkProgram` reads */
  onChain: { deployed: false } as Record<string, unknown>,
  workspace: "counter",
  koraRuns: 0,
  lines: [] as string[],
  deployState: "ready",
  hasKeypair: true,
  OWN_SOL_RUN: "the own-SOL deploy asked for the binary",
}));

// The legacy barrel reads webpack's globals and imports wasm packages a plain test lacks
vi.mock("../../utils", () => ({
  PgCommand: {
    build: { execute: vi.fn() },
    // The assistant's bridge runs the command through the same terminal path
    deploy: {
      execute: async (...flags: string[]) => {
        const ended = await runTerminal(["deploy"].concat(flags));
        if (ended) throw new Error(ended);
        return { signature: "kora-sig" };
      },
    },
  },
  PgCommon: { formatSeconds: String },
  PgConnection: {
    get cluster() {
      return env.cluster;
    },
    isConnected: true,
    isClusterDown: false,
    get current() {
      return env.chain?.connection;
    },
    getCluster: async () => env.cluster,
  },
  PgExplorer: {
    currentWorkspaceId: "id-a",
    onDidDeleteItem: vi.fn(),
    onDidMoveItem: vi.fn(),
    get currentWorkspaceName() {
      return env.workspace;
    },
  },
  PgGlobal: {
    get deployState() {
      return env.deployState;
    },
    update: (next: { deployState: string }) => {
      env.deployState = next.deployState;
    },
  },
  PgBlockExplorer: {},
  PgProgramInfo: {
    getPkStr: () => undefined,
    uuid: "built",
    lastBuildFailed: false,
    importedProgram: undefined,
    get pk() {
      return programKeypair.publicKey;
    },
    get kp() {
      return env.hasKeypair ? programKeypair : undefined;
    },
    get onChain() {
      return env.onChain;
    },
  },
  // Only the own-SOL deploy gets here, since the Kora one is played: how a run on that path ends
  PgServer: {
    deploy: async () => {
      throw new Error(env.OWN_SOL_RUN);
    },
  },
  PgTerminal: {
    info: String,
    success: String,
    warning: String,
    println: (line: string) => env.lines.push(line),
  },
  PgTx: {},
  PgView: { setMainSecondaryProgress: vi.fn() },
  PgWallet: {
    get current() {
      return { publicKey: wallet.publicKey };
    },
    holdSwitch: () => () => {},
  },
  PgWeb3: {},
  TerminalLineError: class TerminalLineError extends Error {},
}));

const CLOSED =
  "This program was closed, and its id cannot be used again. Create a new program id to deploy.";
const KORA_AUTHORITY =
  "This program's upgrade authority is the Kora paymaster, so it upgrades through Kora. To pay with your own SOL, deploy it as a new program.";
const WALLET_AUTHORITY =
  "This program's upgrade authority is your wallet, so it upgrades with your own SOL.";

/** Every request the deployer got, by JSON-RPC method */
let deployerCalls: string[];

const runPreChecks = async (tokens: string[]) => {
  const { deploy } = await import("./deploy");
  for (const check of [deploy.preChecks].flat() as Array<
    (tokens: string[]) => Promise<void>
  >) {
    await check(tokens);
  }
};

const runHandle = async () => {
  const { deploy } = await import("./deploy");
  return await (
    deploy as unknown as {
      handle: (input: {
        signal: AbortSignal;
        lockStop: () => void;
      }) => Promise<unknown>;
    }
  ).handle({ signal: new AbortController().signal, lockStop: vi.fn() });
};

/** A deploy of `tokens` as the command runs it: its pre-checks, then its handle; the error it ends with */
const runTerminal = async (tokens: string[]) => {
  try {
    await runPreChecks(tokens);
    await runHandle();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return undefined;
};

const seedKora = (programDataLen: number) =>
  (env.chain as unknown as ReturnType<typeof fakeChainFor>).seedDeployed({
    program: programKeypair.publicKey,
    authority: PAYER,
    owner: wallet.publicKey,
    payer: PAYER,
    programDataLen,
  });

const seedOwnSol = () => {
  (env.chain as unknown as ReturnType<typeof fakeChainFor>).seedDeployed({
    program: programKeypair.publicKey,
    authority: wallet.publicKey,
    owner: undefined,
    payer: PAYER,
    programDataLen: 1000,
  });
  env.onChain = {
    deployed: true,
    upgradable: true,
    authority: wallet.publicKey,
  };
};

beforeEach(() => {
  vi.spyOn(PgSession, "get").mockImplementation(
    () =>
      (env.isSignedIn ? { id: "u1" } : undefined) as ReturnType<
        typeof PgSession.get
      >
  );
  vi.spyOn(checks, "checkWallet").mockResolvedValue(undefined);
  vi.spyOn(koraCommand, "processKoraDeploy").mockImplementation(async () => {
    env.koraRuns += 1;
    return {
      signature: "kora-sig",
      cost: 0,
      upgraded: false,
      cluster: "devnet",
    } as Awaited<ReturnType<typeof koraCommand.processKoraDeploy>>;
  });
  vi.stubEnv("REACT_APP_KORA_DEPLOY", "true");
  vi.stubGlobal("navigator", { onLine: true });
  // The mainnet check times its network read with `window.setTimeout`
  vi.stubGlobal("window", globalThis);
  env.chain = fakeChainFor(Endpoint.DEVNET);
  (env.chain.connection as { rpcEndpoint: string }).rpcEndpoint =
    Endpoint.DEVNET;
  env.cluster = "devnet";
  env.isSignedIn = true;
  env.onChain = { deployed: false, upgradable: true };
  env.workspace = "counter";
  env.koraRuns = 0;
  env.lines = [];
  env.deployState = "ready";
  env.hasKeypair = true;
  deployerCalls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const method = JSON.parse(String(init?.body)).method;
    deployerCalls.push(method);
    return new Response(
      JSON.stringify({ result: { signer_address: PAYER.toBase58() } }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  deployPathPicks.set("counter", undefined);
});

describe("The terminal picks the path with flags", () => {
  describe("client-v2-kora-deploy: Kora flag on testnet", () => {
    it("prints the devnet-only sentence and sends nothing", async () => {
      env.cluster = "testnet";

      const ended = await runTerminal(["deploy", "--kora"]);

      expect(ended).toBe("Kora deploys run on devnet only.");
      expect(env.koraRuns).toBe(0);
      expect(deployerCalls).toEqual([]);
    });
  });

  describe("client-v2-kora-deploy: Both flags", () => {
    it("prints the pick-one sentence and sends nothing", async () => {
      const ended = await runTerminal(["deploy", "--kora", "--own-sol"]);

      expect(ended).toBe("Pick one of --kora and --own-sol.");
      expect(env.koraRuns).toBe(0);
      expect(deployerCalls).toEqual([]);
    });
  });

  describe("Without either flag", () => {
    it("takes the stage's pick of own SOL, which hands nothing to Kora", async () => {
      deployPathPicks.set("counter", "own_sol");
      env.onChain = { deployed: false, upgradable: true };

      expect(await runTerminal(["deploy"])).toBe(env.OWN_SOL_RUN);
      expect(env.koraRuns).toBe(0);
    });

    it("lets a flag override the stage's pick", async () => {
      deployPathPicks.set("counter", "own_sol");

      expect(await runTerminal(["deploy", "--kora"])).toBeUndefined();
      expect(env.koraRuns).toBe(1);
    });
  });

  describe("--own-sol on a new program", () => {
    it("takes own SOL, with no request to the deployer", async () => {
      expect(await runTerminal(["deploy", "--own-sol"])).toBe(env.OWN_SOL_RUN);
      expect(env.koraRuns).toBe(0);
      expect(deployerCalls).toEqual([]);
    });
  });
});

describe("A new devnet program defaults to the Kora path", () => {
  describe("client-v2-kora-deploy: First deploy on devnet", () => {
    it("takes Kora for a new program when signed in and nothing is picked", async () => {
      expect(await runTerminal(["deploy"])).toBeUndefined();
      expect(env.koraRuns).toBe(1);
    });
  });

  describe("client-v2-kora-deploy: Signed out", () => {
    it("takes own SOL for a new program when signed out and nothing is picked", async () => {
      env.isSignedIn = false;

      expect(await runTerminal(["deploy"])).toBe(env.OWN_SOL_RUN);
      expect(env.koraRuns).toBe(0);
    });
  });

  describe("client-v2-kora-deploy: Testnet", () => {
    it("takes own SOL and offers no Kora choice on testnet", async () => {
      env.cluster = "testnet";
      // The stage's view is the slice's own; the command shares its rule
      const { getDeployPathView } = await import(
        "@/features/deploy/model/path-view"
      );

      expect(await runTerminal(["deploy"])).toBe(env.OWN_SOL_RUN);
      expect(env.koraRuns).toBe(0);
      expect(deployerCalls).toEqual([]);
      expect(
        getDeployPathView({
          isFlagOn: true,
          cluster: "testnet",
          isSignedIn: true,
          state: { kind: "absent" },
          payer: PAYER,
          wallet: wallet.publicKey,
          pick: undefined,
        })
      ).toBeUndefined();
    });
  });
});

describe("The assistant takes the default path", () => {
  describe("client-v2-kora-deploy: Assistant deploy on devnet", () => {
    it("takes Kora for a new program when signed in, whatever the stage picked", async () => {
      deployPathPicks.set("counter", "own_sol");
      const { realBridge } = await import(
        "@/views/sidebar/assistant/bridge/playground-bridge"
      );

      const { path } = await realBridge.quoteDeploy();
      await realBridge.deploy(path);

      expect(env.koraRuns).toBe(1);
    });

    it("reads the stage's pick again once the assistant's deploy is over", async () => {
      deployPathPicks.set("counter", "own_sol");
      const { resolveDefaultDeployPath, resolveDeployPath } = await import(
        "./deploy-path"
      );

      await resolveDefaultDeployPath(undefined);

      expect((await resolveDeployPath(undefined)).path).toBe("own_sol");
    });

    it("takes own SOL when signed out", async () => {
      env.isSignedIn = false;
      const { resolveDefaultDeployPath } = await import("./deploy-path");

      expect((await resolveDefaultDeployPath(undefined)).path).toBe("own_sol");
    });

    it("takes own SOL with the flag off", async () => {
      vi.stubEnv("REACT_APP_KORA_DEPLOY", "");
      const { resolveDefaultDeployPath } = await import("./deploy-path");

      expect((await resolveDefaultDeployPath(undefined)).path).toBe("own_sol");
    });

    it("runs the deploy command on Kora", async () => {
      deployPathPicks.set("counter", "own_sol");
      const { getPathFlag, resolveDefaultDeployPath } = await import(
        "./deploy-path"
      );
      const { path } = await resolveDefaultDeployPath(undefined);

      const ended = await runTerminal(["deploy", getPathFlag(path)]);

      expect(ended).toBeUndefined();
      expect(env.koraRuns).toBe(1);
    });
  });
});

describe("A build flag turns Kora deploys on", () => {
  describe("client-v2-kora-deploy: Flag off", () => {
    it("ends deploy --kora with the sentence, reading nothing from the network", async () => {
      vi.stubEnv("REACT_APP_KORA_DEPLOY", "");

      const ended = await runTerminal(["deploy", "--kora"]);

      expect(ended).toBe("Kora deploys are not enabled in this build.");
      expect(env.koraRuns).toBe(0);
      expect(deployerCalls).toEqual([]);
    });

    it("keeps the own-SOL path for a plain deploy", async () => {
      vi.stubEnv("REACT_APP_KORA_DEPLOY", "");
      const { resolveDeployPath } = await import("./deploy-path");

      expect((await resolveDeployPath(undefined)).path).toBe("own_sol");
    });
  });
});

describe("An upgrade keeps the path of the first deploy", () => {
  describe("client-v2-kora-deploy: Upgrade of a Kora program", () => {
    it("upgrades through Kora with no flag, though the wallet is not the authority", async () => {
      seedKora(1000);
      env.onChain = { deployed: true, upgradable: true, authority: PAYER };

      expect(await runTerminal(["deploy"])).toBeUndefined();
      expect(env.koraRuns).toBe(1);
    });

    it("refuses --own-sol with the paymaster sentence before processDeploy runs", async () => {
      seedKora(1000);
      env.onChain = { deployed: true, upgradable: true, authority: PAYER };

      expect(await runTerminal(["deploy", "--own-sol"])).toBe(KORA_AUTHORITY);
      expect(env.koraRuns).toBe(0);
    });
  });

  describe("client-v2-kora-deploy: Kora flag on someone else's program", () => {
    it("refuses --kora for another holder's program without naming the wallet", async () => {
      (env.chain as unknown as ReturnType<typeof fakeChainFor>).seedDeployed({
        program: programKeypair.publicKey,
        authority: Keypair.generate().publicKey,
        owner: undefined,
        payer: PAYER,
        programDataLen: 1000,
      });

      expect(await runTerminal(["deploy", "--kora"])).toBe(
        "This program's upgrade authority is neither the Kora paymaster nor your wallet, so you cannot upgrade it. Create a new program id to deploy."
      );
      expect(env.koraRuns).toBe(0);
    });
  });

  describe("client-v2-kora-deploy: Upgrade of an own-SOL program", () => {
    it("refuses --kora with the wallet sentence and sends nothing", async () => {
      seedOwnSol();

      expect(await runTerminal(["deploy", "--kora"])).toBe(WALLET_AUTHORITY);
      expect(env.koraRuns).toBe(0);
    });

    it("keeps its authority check for a deploy that takes the own-SOL path", async () => {
      seedOwnSol();
      env.onChain = {
        deployed: true,
        upgradable: true,
        authority: Keypair.generate().publicKey,
      };

      const ended = await runTerminal(["deploy"]);

      expect(ended).toContain("You don't have the authority to upgrade");
      expect(env.koraRuns).toBe(0);
    });
  });
});

describe("A closed program says so", () => {
  describe("client-v2-kora-deploy: Reaped program", () => {
    it.each([[["deploy"]], [["deploy", "--kora"]], [["deploy", "--own-sol"]]])(
      "ends %j with the closed sentence before processDeploy runs",
      async (tokens) => {
        (env.chain as unknown as ReturnType<typeof fakeChainFor>).seedClosed(
          programKeypair.publicKey
        );
        env.onChain = { deployed: true, upgradable: true };

        expect(await runTerminal(tokens)).toBe(CLOSED);
        expect(env.koraRuns).toBe(0);
      }
    );
  });
});

describe("An id holding another account says so", () => {
  describe("client-v2-kora-deploy: Buffer at the program id", () => {
    it.each([[["deploy"]], [["deploy", "--kora"]], [["deploy", "--own-sol"]]])(
      "ends %j with the foreign sentence before processDeploy runs",
      async (tokens) => {
        (env.chain as unknown as ReturnType<typeof fakeChainFor>).seedBuffer(
          programKeypair.publicKey
        );
        env.onChain = { deployed: true, upgradable: true };

        expect(await runTerminal(tokens)).toBe(
          "This program id holds an account that is not an upgradeable program, so nothing can deploy to it. Create a new program id to deploy."
        );
        expect(env.koraRuns).toBe(0);
        expect(deployerCalls).toEqual([]);
      }
    );
  });
});

describe("client-v2-kora-deploy: Second deploy during a Kora run", () => {
  it("says a Kora deploy cannot be paused, and the run goes on", async () => {
    let finish = () => {};
    vi.mocked(koraCommand.processKoraDeploy).mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      env.koraRuns += 1;
      return { signature: "kora-sig" } as Awaited<
        ReturnType<typeof koraCommand.processKoraDeploy>
      >;
    });
    const first = runTerminal(["deploy"]);
    await vi.waitFor(() =>
      expect(koraCommand.processKoraDeploy).toHaveBeenCalledOnce()
    );

    expect(await runTerminal(["deploy"])).toBeUndefined();

    expect(env.lines).toContain(
      "A Kora deploy can't be paused, so it goes on. Press Stop to end it."
    );
    expect(env.deployState).toBe("loading");
    finish();
    expect(await first).toBeUndefined();
    expect(env.koraRuns).toBe(1);
  });
});

describe("commands/deploy/deploy-path", () => {
  it("takes the path last, after the mainnet check", async () => {
    const { deploy } = await import("./deploy");
    const names = [deploy.preChecks].flat().map((check) => check?.name);

    expect(names[0]).toBe("checkNotMainnet");
    expect(names.at(-1)).toBe("checkPathAndProgram");
  });

  it("falls back to own SOL, without a deployer request, off devnet", async () => {
    env.cluster = "testnet";
    const { resolveDeployPath } = await import("./deploy-path");

    expect((await resolveDeployPath("own_sol")).path).toBe("own_sol");
    expect(deployerCalls).toEqual([]);
  });

  it("refuses a second deploy during the first one's checks, whose path stays", async () => {
    const first = runPreChecks(["deploy", "--kora"]);
    const second = runPreChecks(["deploy", "--own-sol"]);

    await expect(second).rejects.toThrow(
      "Another deploy is starting; nothing was deployed."
    );
    await first;
    await runHandle();

    expect(env.koraRuns).toBe(1);
  });

  it("hands a first deploy without the keypair to the Kora deploy, which names the id", async () => {
    env.hasKeypair = false;

    expect(await runTerminal(["deploy", "--kora"])).toBeUndefined();
    expect(env.koraRuns).toBe(1);
  });

  it("reads the payer once per session", async () => {
    seedKora(1000);
    // A fresh module: an earlier test's payer is not cached
    vi.resetModules();
    const { resolveDeployPath } = await import("./deploy-path");

    await resolveDeployPath(undefined);
    await resolveDeployPath(undefined);

    expect(deployerCalls).toEqual(["getPayerSigner"]);
  });

  it("upgrades an own-SOL program while the deployer is down", async () => {
    seedOwnSol();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("down"));
    // A fresh module: the payer of an earlier test is not cached
    vi.resetModules();
    const { resolveDeployPath } = await import("./deploy-path");

    expect((await resolveDeployPath(undefined)).path).toBe("own_sol");
  });
});
