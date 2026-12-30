// Calls `vi.mock` of its own, so a file of its own rather than an in-source
// block (AGENTS.md, "a module's unit tests live in the module")
import { afterEach, describe, expect, it, vi } from "vitest";

import { getConnectionFor } from "@/entities/cluster";

import { PgWeb3 } from "../web3";
import { fetchAllAccounts } from "./account";
import { getTokenAccounts } from "./generators";

const ENDPOINT = "https://scan.test";

const env = vi.hoisted(() => ({ connection: undefined as unknown }));

vi.hoisted(() => {
  vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
});

// The real wasm packages need a Rust build; the mock keeps the test off them
vi.mock("../package", () => ({ PgPackage: {} }));
vi.mock("../connection", () => ({
  PgConnection: {
    cluster: "devnet",
    get current() {
      return env.connection;
    },
  },
}));
vi.mock("../wallet", async () => {
  const { PublicKey } = await import("@solana/web3.js");
  return { PgWallet: { current: { publicKey: PublicKey.default } } };
});
vi.mock("../tx", () => ({ PgTx: { onDidSend: vi.fn() } }));
// The Anchor client scans with its connection's own commitment
vi.mock("./program", () => ({
  getAnchorProgram: ({ connection }: { connection: PgWeb3.Connection }) => ({
    account: {
      counter: {
        all: () =>
          connection.getProgramAccounts(PgWeb3.PublicKey.default, {
            commitment: connection.commitment,
          }),
      },
    },
  }),
}));

afterEach(() => vi.restoreAllMocks());

describe("utils/program-interaction, with processed selected", () => {
  it("fetches all accounts at confirmed", async () => {
    env.connection = getConnectionFor("processed")(ENDPOINT);
    const scan = vi
      .spyOn(PgWeb3.Connection.prototype, "getProgramAccounts")
      .mockResolvedValue([] as never);

    await fetchAllAccounts("counter");

    expect(scan.mock.contexts).toEqual([
      getConnectionFor("confirmed")(ENDPOINT),
    ]);
  });

  it("fetches the token accounts at confirmed", async () => {
    env.connection = getConnectionFor("processed")(ENDPOINT);
    const scan = vi
      .spyOn(PgWeb3.Connection.prototype, "getParsedTokenAccountsByOwner")
      .mockResolvedValue({ context: { slot: 1 }, value: [] });

    await getTokenAccounts();

    const confirmed = getConnectionFor("confirmed")(ENDPOINT);
    expect(scan).toHaveBeenCalledTimes(2);
    for (const used of scan.mock.contexts) expect(used).toBe(confirmed);
  });
});
