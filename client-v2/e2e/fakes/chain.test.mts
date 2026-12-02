// @vitest-environment node
import { address, getBase58Decoder } from "@solana/kit";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { beforeEach, describe, expect, it } from "vitest";

import { type FakeChain, fakeChain } from "./chain";

// Mainnet's, so a chain left on its devnet default fails
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
/** Above the rent-exempt minimum, so the transfer opens its account */
const PAID = LAMPORTS_PER_SOL / 100;

interface Frame {
  id?: number;
  method?: string;
  result?: unknown;
}

describe("e2e/fakes/chain", () => {
  let chain: FakeChain;
  let nextId = 0;

  const call = (method: string, params: unknown[]) => {
    nextId += 1;
    return JSON.parse(
      chain.respond(
        JSON.stringify({ jsonrpc: "2.0", id: nextId, method, params })
      )
    );
  };

  const fund = (to: string) =>
    call("requestAirdrop", [to, LAMPORTS_PER_SOL]).result as string;

  const funded = () => {
    const payer = Keypair.generate();
    fund(payer.publicKey.toBase58());
    return payer;
  };

  /** A signed transfer of `lamports` from `payer` to a new account, not sent */
  const transferFrom = (payer: Keypair) => (lamports: number) => {
    const to = Keypair.generate().publicKey;
    const tx = new Transaction({
      feePayer: payer.publicKey,
      recentBlockhash: call("getLatestBlockhash", []).result.value.blockhash,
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
    chain = fakeChain();
  });

  it("answers the genesis hash it is set to and a slot that moves on every read", () => {
    chain.genesisHash = GENESIS;
    expect(call("getGenesisHash", []).result).toBe(GENESIS);
    const first = call("getSlot", []).result;
    expect(call("getSlot", []).result).toBeGreaterThan(first);
  });

  it("answers a new blockhash on each read and still lands a transaction signed with an earlier one", () => {
    const transfer = transferFrom(funded())(PAID);
    const { blockhash } = call("getLatestBlockhash", []).result.value;
    expect(
      Transaction.from(Buffer.from(transfer.wire, "base64")).recentBlockhash
    ).not.toBe(blockhash);
    expect(send(transfer.wire).error).toBeUndefined();
  });

  it("pays an airdrop that every account read sees", () => {
    const payer = funded().publicKey.toBase58();
    expect(chain.balance(payer)).toBe(1);
    expect(call("getBalance", [payer]).result.value).toBe(LAMPORTS_PER_SOL);
    expect(call("getAccountInfo", [payer]).result.value.lamports).toBe(
      LAMPORTS_PER_SOL
    );
    const [held, missing] = call("getMultipleAccounts", [
      [payer, Keypair.generate().publicKey.toBase58()],
    ]).result.value;
    expect(held.lamports).toBe(LAMPORTS_PER_SOL);
    expect(missing).toBeNull();
  });

  it("refuses an airdrop with the faucet's limit while the faucet refuses", () => {
    chain.faucet = "refuse";
    const response = call("requestAirdrop", [
      Keypair.generate().publicKey.toBase58(),
      LAMPORTS_PER_SOL,
    ]);
    expect(response.error.message).toMatch(/airdrop request limit/);
  });

  it("lands a sent transaction in LiteSVM and answers it from every read of history", () => {
    const { to, wire } = transferFrom(funded())(PAID);
    const signature = send(wire).result;
    expect(call("getBalance", [to]).result.value).toBe(PAID);
    expect(
      call("getSignatureStatuses", [[signature]]).result.value[0]
        .confirmationStatus
    ).toBe("finalized");
    const landed = call("getTransaction", [signature]).result;
    expect(landed.meta.fee).toBe(5000);
    expect(landed.transaction.message.accountKeys).toContain(to);
    expect(
      call("getSignaturesForAddress", [to]).result.map(
        (s: { signature: string }) => s.signature
      )
    ).toEqual([signature]);
  });

  it("refuses a transaction LiteSVM fails, and keeps no record of it", () => {
    const { wire, signature } = transferFrom(funded())(2 * LAMPORTS_PER_SOL);
    expect(send(wire).error.code).toBe(-32002);
    expect(call("getSignatureStatuses", [[signature]]).result.value).toEqual([
      // eslint-disable-next-line unicorn/no-null -- the JSON-RPC wire's "not seen"
      null,
    ]);
    expect(chain.unhandled).toEqual([]);
  });

  it("answers no transaction while the index lags", () => {
    const signature = send(transferFrom(funded())(PAID).wire).result;
    chain.index = "lag";
    expect(call("getTransaction", [signature]).result).toBeNull();
  });

  it("answers a batch in order", () => {
    chain.genesisHash = GENESIS;
    const reply = JSON.parse(
      chain.respond(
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

  it("lists a method it does not model and answers it as an error", () => {
    expect(call("getInflationRate", []).error).toBeDefined();
    expect(chain.calls).toEqual(["getInflationRate"]);
    expect(chain.unhandled).toEqual([
      expect.stringMatching(/getInflationRate/),
    ]);
  });

  it("lists the programs deployed since it started, not the Program Metadata program it runs", async () => {
    const program = Keypair.generate().publicKey.toBase58();
    await chain.cluster.deploy(address(program), undefined);
    expect(chain.programs()).toEqual([program]);
  });

  it("notifies a signature subscription made before its transaction lands", () => {
    const { wire, signature } = transferFrom(funded())(PAID);
    const { frames, subscribe } = socket();
    subscribe("signatureSubscribe")(1, [signature]);
    expect(notifications(frames)).toEqual([]);
    send(wire);
    expect(notifications(frames)).toEqual([
      expect.objectContaining({ method: "signatureNotification" }),
    ]);
  });

  it("notifies an account subscription of each change until it unsubscribes", () => {
    const watched = Keypair.generate().publicKey.toBase58();
    const { frames, subscribe } = socket();
    subscribe("accountSubscribe")(1, [watched]);
    const subscription = frames[0].result;
    fund(watched);
    expect(notifications(frames)).toHaveLength(1);
    subscribe("accountUnsubscribe")(2, [subscription]);
    fund(watched);
    expect(notifications(frames)).toHaveLength(1);
  });

  it("stops notifying a socket once it closes", () => {
    const watched = Keypair.generate().publicKey.toBase58();
    const { frames, session, subscribe } = socket();
    subscribe("accountSubscribe")(1, [watched]);
    session.close();
    fund(watched);
    expect(notifications(frames)).toEqual([]);
  });
});
