// @vitest-environment node
// A file of its own: `./settings`, `./connection` and `./wallet` need the build's globals, so they are mocked
import { beforeEach, describe, expect, it, vi } from "vitest";

import { buildConnectionWith } from "@/entities/cluster";
import { TEST_ENDPOINT } from "@/test-utils/endpoints.mjs";

import { PgCommon } from "./common";
import { PgTx } from "./tx";
import { PgWeb3 } from "./web3";

vi.mock("./settings", () => ({
  PgSettings: { connection: { preflightChecks: true, priorityFee: 0 } },
}));
vi.mock("./connection", () => ({ PgConnection: {} }));
vi.mock("./wallet", () => ({ PgWallet: {} }));

const payer = PgWeb3.Keypair.generate();
/** A Playground wallet as `PgTx` uses one: its key and its signer */
const wallet = {
  publicKey: payer.publicKey,
  signTransaction: async (tx: PgWeb3.Transaction) => {
    tx.partialSign(payer);
    return tx;
  },
} as never;

/** A connection whose sends answer `answers` in order, then a signature */
const connectionAnswering = (answers: string[]) => {
  const blockhashes = { fetched: 0 };
  const connection = {
    rpcEndpoint: "https://rpc.test/?api-key=secret",
    getLatestBlockhash: async () => {
      blockhashes.fetched++;
      return { blockhash: PgWeb3.Keypair.generate().publicKey.toBase58() };
    },
    sendRawTransaction: vi.fn(async () => {
      const answer = answers.shift();
      if (answer) throw new Error(answer);
      return "sig";
    }),
  };
  return { connection, blockhashes };
};

/** The JSON-RPC error of an RPC that names the cause only in `data.err`, as production answered on 2026-12-25 */
const refusalNaming = (err: unknown) => ({
  code: -32002,
  message: "Transaction simulation failed",
  data: { err, logs: [] },
});

/** A real web3.js connection whose RPC refuses the first sends with `refusals`, then takes them */
const connectionRefusing = (refusals: unknown[]) => {
  /** The transactions sent, in base64 */
  const sent: string[] = [];
  const connection = buildConnectionWith(async (_url, init) => {
    const { id, method, params } = JSON.parse(String(init?.body));
    if (method === "getLatestBlockhash") {
      const blockhash = PgWeb3.Keypair.generate().publicKey.toBase58();
      const value = { blockhash, lastValidBlockHeight: 1 };
      const result = { context: { slot: 1 }, value };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
    }
    sent.push(params[0]);
    const error = refusals.shift();
    return new Response(
      JSON.stringify(
        error
          ? { jsonrpc: "2.0", id, error }
          : { jsonrpc: "2.0", id, result: "sig" }
      )
    );
  })(TEST_ENDPOINT.DEVNET);
  return { connection, sent };
};

const blockhashOf = (encoded: string) =>
  PgWeb3.Transaction.from(Buffer.from(encoded, "base64")).recentBlockhash;

const ix = PgWeb3.SystemProgram.transfer({
  fromPubkey: payer.publicKey,
  toPubkey: payer.publicKey,
  lamports: 1,
});

/** Slot waits end at once, and are counted */
const sleep = vi.spyOn(PgCommon, "sleep").mockResolvedValue(undefined as never);

describe("utils/tx", () => {
  beforeEach(() => {
    // The blockhash is cached on the class between tests
    Object.assign(PgTx, { blockhash: undefined });
    // The send event goes to `document`, which the node environment has none of
    vi.spyOn(PgCommon, "createAndDispatchCustomEvent").mockReturnValue(
      undefined as never
    );
    // `mockReset` in the config drops the spy's implementation before each test
    sleep.mockReset().mockResolvedValue(undefined as never);
  });

  it("sends again with a fresh blockhash after Blockhash not found, and returns the signature", async () => {
    const { connection, blockhashes } = connectionAnswering([
      "Transaction simulation failed: Blockhash not found",
      "This transaction has already been processed",
    ]);

    const signature = await PgTx.send(ix, {
      wallet,
      connection: connection as never,
    });

    expect(signature).toBe("sig");
    expect(connection.sendRawTransaction).toHaveBeenCalledTimes(3);
    expect(blockhashes.fetched).toBe(3);
  });

  it("throws Blockhash not found once three sends with a fresh blockhash answered it too", async () => {
    const { connection } = connectionAnswering(
      new Array(10).fill("Transaction simulation failed: Blockhash not found")
    );

    await expect(
      PgTx.send(ix, { wallet, connection: connection as never })
    ).rejects.toThrow("Blockhash not found");
    expect(connection.sendRawTransaction).toHaveBeenCalledTimes(4);
    // The second and third resends wait a slot, so the cluster's blockhash can move on
    expect(sleep.mock.calls).toEqual([
      [PgWeb3.DEFAULT_MS_PER_SLOT],
      [PgWeb3.DEFAULT_MS_PER_SLOT],
    ]);
  });

  it("throws already processed once three sends with a fresh blockhash answered it too, never another send's signature", async () => {
    const { connection } = connectionAnswering(
      new Array(10).fill("This transaction has already been processed")
    );

    await expect(
      PgTx.send(ix, { wallet, connection: connection as never })
    ).rejects.toThrow("This transaction has already been processed");
    expect(connection.sendRawTransaction).toHaveBeenCalledTimes(4);
  });

  it("throws any other refusal at once", async () => {
    const { connection } = connectionAnswering([
      "Transaction simulation failed: Insufficient funds for fee",
    ]);

    await expect(
      PgTx.send(ix, { wallet, connection: connection as never })
    ).rejects.toThrow("Insufficient funds for fee");
    expect(connection.sendRawTransaction).toHaveBeenCalledTimes(1);
  });

  it("sends again with a fresh blockhash after an RPC names BlockhashNotFound only in data.err", async () => {
    const { connection, sent } = connectionRefusing([
      refusalNaming("BlockhashNotFound"),
    ]);

    await expect(PgTx.send(ix, { wallet, connection })).resolves.toBe("sig");
    expect(sent).toHaveLength(2);
    expect(blockhashOf(sent[1])).not.toBe(blockhashOf(sent[0]));
  });

  it("throws at once a refusal whose data.err names another cause", async () => {
    const { connection, sent } = connectionRefusing([
      refusalNaming({ InstructionError: [0, { Custom: 1 }] }),
    ]);

    await expect(PgTx.send(ix, { wallet, connection })).rejects.toThrow(
      "Transaction simulation failed"
    );
    expect(sent).toHaveLength(1);
  });
});
