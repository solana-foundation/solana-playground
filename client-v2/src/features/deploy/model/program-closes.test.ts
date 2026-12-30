// @vitest-environment node -- web3's keys reject jsdom's Uint8Array
// A file of its own: the module reads the legacy `@/utils` barrel and the
// deploy command's payer, which these tests replace
import type { PublicKey } from "@solana/web3.js";
import { Keypair } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Endpoint } from "@/entities/cluster";

import { fakeChainFor } from "./kora/__fixtures__/fake-chain";
import * as transport from "./kora/transport";

const env = vi.hoisted(() => ({
  cluster: "devnet" as string | undefined,
  program: undefined as undefined | PublicKey,
  payer: undefined as undefined | PublicKey,
  connection: undefined as unknown,
}));

vi.mock("@/utils", () => ({
  PgConnection: {
    get cluster() {
      return env.cluster;
    },
    get current() {
      return env.connection;
    },
  },
  PgProgramInfo: {
    get pk() {
      return env.program;
    },
  },
  PgCommand: {},
}));
vi.mock("@/views/flow/state/call-history", () => ({ PgCallHistory: {} }));

const { PgProgramCloses } = await import("./program-closes");

const DAY_MS = 24 * 60 * 60 * 1000;

/** The chain's accounts, with the latest transaction of every address at `blockTime` seconds */
const connectionFor =
  (chain: ReturnType<typeof fakeChainFor>) => (blockTime: number) => ({
    getAccountInfo: chain.connection.getAccountInfo,
    getSignaturesForAddress: vi.fn(async () => [{ blockTime }]),
  });

describe("features/deploy/model/program-closes", () => {
  let chain: ReturnType<typeof fakeChainFor>;
  let program: PublicKey;
  let payer: PublicKey;

  beforeEach(() => {
    vi.stubEnv("REACT_APP_KORA_DEPLOY", "true");
    chain = fakeChainFor(Endpoint.DEVNET);
    program = Keypair.generate().publicKey;
    payer = Keypair.generate().publicKey;
    env.cluster = "devnet";
    env.program = program;
    env.payer = payer;
    vi.spyOn(transport, "fetchPayer").mockImplementation(async () => payer);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const seedAuthority = (authority: PublicKey) =>
    chain.seedDeployed({
      program,
      authority,
      owner: undefined,
      payer,
      programDataLen: 100,
    });

  it("holds the date of a program whose authority is the paymaster", async () => {
    seedAuthority(payer);
    env.connection = connectionFor(chain)(1_000);

    await PgProgramCloses.refresh();

    expect(PgProgramCloses.get(program.toBase58())).toBe(
      1_000 * 1000 + 7 * DAY_MS
    );
  });

  it("holds no date for a program the wallet is the authority of", async () => {
    seedAuthority(Keypair.generate().publicKey);
    env.connection = connectionFor(chain)(1_000);

    await PgProgramCloses.refresh();

    expect(PgProgramCloses.get(program.toBase58())).toBeUndefined();
  });

  it("clears the date off devnet without reading the chain", async () => {
    seedAuthority(payer);
    const connection = connectionFor(chain)(1_000);
    env.connection = connection;
    await PgProgramCloses.refresh();

    env.cluster = "testnet";
    await PgProgramCloses.refresh();

    expect(PgProgramCloses.get(program.toBase58())).toBeUndefined();
    expect(connection.getSignaturesForAddress).toHaveBeenCalledOnce();
  });

  it("drops a read that a move off devnet overtook", async () => {
    seedAuthority(payer);
    let answer: ((rows: { blockTime: number }[]) => void) | undefined;
    env.connection = {
      getAccountInfo: chain.connection.getAccountInfo,
      getSignaturesForAddress: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    };

    const slow = PgProgramCloses.refresh();
    // The user switches network while the devnet read is still out
    env.cluster = "testnet";
    await PgProgramCloses.refresh();
    await vi.waitFor(() => expect(answer).toBeDefined());
    answer?.([{ blockTime: 1_000 }]);
    await slow;

    expect(PgProgramCloses.get(program.toBase58())).toBeUndefined();
  });
});
