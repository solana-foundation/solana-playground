// Calls `vi.mock` of its own, so a file of its own rather than an in-source
// block (AGENTS.md, "a module's unit tests live in the module")
import { afterEach, describe, expect, it, vi } from "vitest";

import { getConnectionFor } from "@/entities/cluster";

import { PgConnection } from "../connection";
import { PgWallet } from "../wallet";
import { PgWeb3 } from "../web3";
import { fetchAllAccounts } from "./account";
import { getTokenAccounts } from "./generators";

const ENDPOINT = "https://scan.test";

vi.hoisted(() => {
  vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
});

// The real wasm packages need a Rust build; the mock keeps the test off them
vi.mock("../package", () => ({ PgPackage: {} }));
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

// The app defines these when it initialises the classes, which no test does
Object.defineProperties(PgConnection, {
  current: { get: () => getConnectionFor("processed")(ENDPOINT) },
  cluster: { get: () => "devnet" },
});
let owner = PgWeb3.PublicKey.default;
Object.defineProperty(PgWallet, "current", {
  get: () => ({ publicKey: owner }),
});

afterEach(() => vi.restoreAllMocks());

describe("utils/program-interaction, on an RPC without the scans", () => {
  const refusal = new PgWeb3.SolanaJSONRPCError({
    code: -32601,
    message: "Method not found",
  });

  it("names getProgramAccounts when fetching all accounts", async () => {
    vi.spyOn(
      PgWeb3.Connection.prototype,
      "getProgramAccounts"
    ).mockRejectedValue(refusal);

    await expect(fetchAllAccounts("counter")).rejects.toThrow(
      "This RPC does not support `getProgramAccounts`."
    );
  });

  it("names getTokenAccountsByOwner when fetching the token accounts", async () => {
    // The accounts are cached by owner, so this case has an owner of its own
    owner = PgWeb3.Keypair.generate().publicKey;
    vi.spyOn(
      PgWeb3.Connection.prototype,
      "getParsedTokenAccountsByOwner"
    ).mockRejectedValue(refusal);

    await expect(getTokenAccounts()).rejects.toThrow(
      "This RPC does not support `getTokenAccountsByOwner`."
    );
  });
});

describe("utils/program-interaction, with processed selected", () => {
  it("fetches all accounts at confirmed", async () => {
    const scan = vi
      .spyOn(PgWeb3.Connection.prototype, "getProgramAccounts")
      .mockResolvedValue([] as never);

    await fetchAllAccounts("counter");

    expect(scan.mock.contexts).toEqual([
      getConnectionFor("confirmed")(ENDPOINT),
    ]);
  });

  it("fetches the token accounts at confirmed", async () => {
    owner = PgWeb3.Keypair.generate().publicKey;
    const scan = vi
      .spyOn(PgWeb3.Connection.prototype, "getParsedTokenAccountsByOwner")
      .mockResolvedValue({ context: { slot: 1 }, value: [] });

    await getTokenAccounts();

    const confirmed = getConnectionFor("confirmed")(ENDPOINT);
    expect(scan).toHaveBeenCalledTimes(2);
    for (const used of scan.mock.contexts) expect(used).toBe(confirmed);
  });
});
