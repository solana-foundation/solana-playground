// @vitest-environment node
import { address, getBase58Decoder } from "@solana/kit";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { beforeEach, describe, expect, it } from "vitest";

import type { TestChain } from "./chain";
import { liteSvmChain } from "./chain-litesvm";

// Mainnet's, so a chain left on its devnet default fails
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
/** Above the rent-exempt minimum, so the transfer opens its account */
const PAID = LAMPORTS_PER_SOL / 100;

interface Frame {
  id?: number;
  method?: string;
  result?: unknown;
}

describe("e2e/fakes/chain-litesvm", () => {
  let chain: TestChain;
  let nextId = 0;

  const call = async (method: string, params: unknown[]) => {
    nextId += 1;
    return JSON.parse(
      await chain.respond(
        JSON.stringify({ jsonrpc: "2.0", id: nextId, method, params })
      )
    );
  };

  const fund = async (to: string) =>
    (await call("requestAirdrop", [to, LAMPORTS_PER_SOL])).result as string;

  const funded = async () => {
    const payer = Keypair.generate();
    await fund(payer.publicKey.toBase58());
    return payer;
  };

  /** A signed transfer of `lamports` from `payer` to a new account, not sent */
  const transferFrom = (payer: Keypair) => async (lamports: number) => {
    const to = Keypair.generate().publicKey;
    const tx = new Transaction({
      feePayer: payer.publicKey,
      recentBlockhash: (await call("getLatestBlockhash", [])).result.value
        .blockhash,
    }).add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: to,
        lamports,
      })
    );
    tx.sign(payer);
    return {
      to: to.toBase58(),
      wire: tx.serialize().toString("base64"),
      signature: getBase58Decoder().decode(tx.signature ?? new Uint8Array()),
    };
  };

  const send = (wire: string) =>
    call("sendTransaction", [wire, { encoding: "base64" }]);

  /** A WebSocket session whose sent frames are kept, parsed */
  const socket = () => {
    const frames: Frame[] = [];
    const session = chain.connect((frame) => frames.push(JSON.parse(frame)));
    const subscribe = (method: string) => (id: number, params: unknown[]) =>
      session.receive(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return { frames, session, subscribe };
  };

  const notifications = (frames: Frame[]) =>
    frames.filter((frame) => frame.method !== undefined);

  beforeEach(() => {
    chain = liteSvmChain();
  });

  it("answers the genesis hash it is set to and a slot that moves on every read", async () => {
    chain.genesisHash = GENESIS;
    expect((await call("getGenesisHash", [])).result).toBe(GENESIS);
    const first = (await call("getSlot", [])).result;
    expect((await call("getSlot", [])).result).toBeGreaterThan(first);
  });

  it("answers a new blockhash on each read and still lands a transaction signed with an earlier one", async () => {
    const transfer = await transferFrom(await funded())(PAID);
    const { blockhash } = (await call("getLatestBlockhash", [])).result.value;
    expect(
      Transaction.from(Buffer.from(transfer.wire, "base64")).recentBlockhash
    ).not.toBe(blockhash);
    expect((await send(transfer.wire)).error).toBeUndefined();
  });

  it("pays an airdrop that every account read sees", async () => {
    const payer = (await funded()).publicKey.toBase58();
    expect(await chain.balance(address(payer))).toBe(BigInt(LAMPORTS_PER_SOL));
    expect((await call("getBalance", [payer])).result.value).toBe(
      LAMPORTS_PER_SOL
    );
    expect((await call("getAccountInfo", [payer])).result.value.lamports).toBe(
      LAMPORTS_PER_SOL
    );
    const [held, missing] = (
      await call("getMultipleAccounts", [
        [payer, Keypair.generate().publicKey.toBase58()],
      ])
    ).result.value;
    expect(held.lamports).toBe(LAMPORTS_PER_SOL);
    expect(missing).toBeNull();
  });

  it("refuses an airdrop with the faucet's limit while the faucet refuses", async () => {
    chain.faucet = "refuse";
    const response = await call("requestAirdrop", [
      Keypair.generate().publicKey.toBase58(),
      LAMPORTS_PER_SOL,
    ]);
    expect(response.error.message).toMatch(/airdrop request limit/);
  });

  it("lands a sent transaction in LiteSVM and answers it from every read of history", async () => {
    const { to, wire } = await transferFrom(await funded())(PAID);
    const signature = (await send(wire)).result;
    expect((await call("getBalance", [to])).result.value).toBe(PAID);
    expect(
      (await call("getSignatureStatuses", [[signature]])).result.value[0]
        .confirmationStatus
    ).toBe("finalized");
    const landed = (await call("getTransaction", [signature])).result;
    expect(landed.meta.fee).toBe(5000);
    expect(landed.transaction.message.accountKeys).toContain(to);
    expect(
      (await call("getSignaturesForAddress", [to])).result.map(
        (s: { signature: string }) => s.signature
      )
    ).toEqual([signature]);
  });

  it("refuses a transaction LiteSVM fails, and keeps no record of it", async () => {
    const { wire, signature } = await transferFrom(await funded())(
      2 * LAMPORTS_PER_SOL
    );
    expect((await send(wire)).error.code).toBe(-32002);
    expect(
      (await call("getSignatureStatuses", [[signature]])).result.value
    ).toEqual([
      // eslint-disable-next-line unicorn/no-null -- the JSON-RPC wire's "not seen"
      null,
    ]);
    expect(chain.unhandled).toEqual([]);
  });

  it("answers no transaction while the index lags", async () => {
    const signature = (
      await send((await transferFrom(await funded())(PAID)).wire)
    ).result;
    chain.index = "lag";
    expect((await call("getTransaction", [signature])).result).toBeNull();
  });

  it("answers a batch in order", async () => {
    chain.genesisHash = GENESIS;
    const reply = JSON.parse(
      await chain.respond(
        JSON.stringify([
          { jsonrpc: "2.0", id: 1, method: "getHealth" },
          { jsonrpc: "2.0", id: 2, method: "getGenesisHash" },
        ])
      )
    );
    expect(reply.map((r: { result: unknown }) => r.result)).toEqual([
      "ok",
      GENESIS,
    ]);
  });

  it("lists a method it does not model and answers it as an error", async () => {
    expect((await call("getInflationRate", [])).error).toBeDefined();
    expect(chain.calls).toEqual(["getInflationRate"]);
    expect(chain.unhandled).toEqual([
      expect.stringMatching(/getInflationRate/),
    ]);
  });

  it("lists the programs deployed since it started, not the Program Metadata program it runs", async () => {
    const program = Keypair.generate().publicKey.toBase58();
    await chain.deploy(address(program), undefined);
    expect(await chain.programs()).toEqual([program]);
  });

  it("notifies a signature subscription made before its transaction lands", async () => {
    const { wire, signature } = await transferFrom(await funded())(PAID);
    const { frames, subscribe } = socket();
    subscribe("signatureSubscribe")(1, [signature]);
    expect(notifications(frames)).toEqual([]);
    await send(wire);
    expect(notifications(frames)).toEqual([
      expect.objectContaining({ method: "signatureNotification" }),
    ]);
  });

  it("notifies an account subscription of each change until it unsubscribes", async () => {
    const watched = Keypair.generate().publicKey.toBase58();
    const { frames, subscribe } = socket();
    subscribe("accountSubscribe")(1, [watched]);
    const subscription = frames[0].result;
    await fund(watched);
    expect(notifications(frames)).toHaveLength(1);
    subscribe("accountUnsubscribe")(2, [subscription]);
    await fund(watched);
    expect(notifications(frames)).toHaveLength(1);
  });

  it("stops notifying a socket once it closes", async () => {
    const watched = Keypair.generate().publicKey.toBase58();
    const { frames, session, subscribe } = socket();
    subscribe("accountSubscribe")(1, [watched]);
    session.close();
    await fund(watched);
    expect(notifications(frames)).toEqual([]);
  });
});
