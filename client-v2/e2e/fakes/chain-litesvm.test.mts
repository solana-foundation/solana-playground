// @vitest-environment node
import { address, getBase58Decoder, lamports } from "@solana/kit";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { readFileSync } from "fs";
import { join } from "path";
import { beforeEach, describe, expect, it } from "vitest";

import { BpfLoaderUpgradeableProgram } from "../../src/utils/web3/bpf-loader-upgradeable";
import { type TestChain, testChain } from "./chain";

// Mainnet's, so a chain left on its devnet default fails
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
/** Above the rent-exempt minimum, so the transfer opens its account */
const PAID = LAMPORTS_PER_SOL / 100;

interface Frame {
  id?: number;
  method?: string;
  result?: unknown;
  error?: { code: number };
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

  /** A signed transfer of `amount` lamports from `payer` to a new account, not sent */
  const transferFor = (payer: Keypair) => async (amount: number) => {
    const to = Keypair.generate().publicKey;
    const tx = new Transaction({
      feePayer: payer.publicKey,
      recentBlockhash: (await call("getLatestBlockhash", [])).result.value
        .blockhash,
    }).add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: to,
        lamports: amount,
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
    const requestFor = (method: string) => (id: number, params: unknown[]) =>
      session.receive(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return { frames, session, requestFor };
  };

  const notifications = (frames: Frame[]) =>
    frames.filter((frame) => frame.method !== undefined);

  beforeEach(() => {
    chain = testChain();
  });

  it("answers the genesis hash it is set to and a slot that moves on every read", async () => {
    chain.genesisHash = GENESIS;
    expect((await call("getGenesisHash", [])).result).toBe(GENESIS);
    const first = (await call("getSlot", [])).result;
    expect((await call("getSlot", [])).result).toBeGreaterThan(first);
  });

  it("answers a new blockhash on each read and still lands a transaction signed with an earlier one", async () => {
    const transfer = await transferFor(await funded())(PAID);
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

  it("adds a second seeding airdrop of another amount to the first", async () => {
    const to = address(Keypair.generate().publicKey.toBase58());
    await chain.airdrop(to, lamports(1_000_000n));
    await chain.airdrop(to, lamports(2_000_000n));
    expect(await chain.balance(to)).toBe(3_000_000n);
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
    const { to, wire } = await transferFor(await funded())(PAID);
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
    const { wire, signature } = await transferFor(await funded())(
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

  describe("an upgrade to a binary larger than the program on chain", () => {
    const BINARY = readFileSync(join(__dirname, "..", "hello-anchor-name.so"));
    /** Bytes of the binary one write transaction holds */
    const CHUNK = 900;
    /** The binary takes about a hundred signed writes, which a CI runner needs more than the default 5 s for */
    const WRITES_TIMEOUT_MS = 60_000;

    const spaceOf = async (at: string) =>
      (await call("getAccountInfo", [at])).result.value.space as number;

    const sendSignedBy =
      (...signers: Keypair[]) =>
      async (...instructions: TransactionInstruction[]) => {
        const tx = new Transaction({
          feePayer: signers[0].publicKey,
          recentBlockhash: (await call("getLatestBlockhash", [])).result.value
            .blockhash,
        }).add(...instructions);
        tx.sign(...signers);
        return send(tx.serialize().toString("base64"));
      };

    /** Writes `binary` to a buffer of `payer`, then upgrades a program of `authority` from it */
    const upgradeFor =
      (payer: Keypair) => (binary: Buffer) => async (authority: string) => {
        const program = Keypair.generate().publicKey;
        await chain.deploy(address(program.toBase58()), address(authority));
        const programData =
          BpfLoaderUpgradeableProgram.getProgramDataAddress(program).toBase58();
        const before = await spaceOf(programData);

        const buffer = Keypair.generate();
        const space = BpfLoaderUpgradeableProgram.getBufferAccountSize(
          binary.length
        );
        await sendSignedBy(payer, buffer)(
          SystemProgram.createAccount({
            fromPubkey: payer.publicKey,
            newAccountPubkey: buffer.publicKey,
            lamports: (
              await call("getMinimumBalanceForRentExemption", [space])
            ).result,
            space,
            programId: BpfLoaderUpgradeableProgram.programId,
          }),
          BpfLoaderUpgradeableProgram.initializeBuffer({
            bufferPk: buffer.publicKey,
            authorityPk: payer.publicKey,
          })
        );
        for (let offset = 0; offset < binary.length; offset += CHUNK) {
          await sendSignedBy(payer)(
            BpfLoaderUpgradeableProgram.write({
              offset,
              bytes: binary.subarray(offset, offset + CHUNK),
              bufferPk: buffer.publicKey,
              authorityPk: payer.publicKey,
            })
          );
        }
        const answer = await sendSignedBy(payer)(
          BpfLoaderUpgradeableProgram.upgrade({
            programPk: program,
            bufferPk: buffer.publicKey,
            authorityPk: payer.publicKey,
            spillPk: payer.publicKey,
          })
        );
        return { answer, before, after: await spaceOf(programData) };
      };

    it(
      "grows the program data to the binary, with no extend before",
      async () => {
        const payer = await funded();
        const { answer, after } = await upgradeFor(payer)(BINARY)(
          payer.publicKey.toBase58()
        );
        expect(answer.error).toBeUndefined();
        expect(after).toBe(
          BpfLoaderUpgradeableProgram.getProgramDataAccountSize(BINARY.length)
        );
      },
      WRITES_TIMEOUT_MS
    );

    it("leaves the program data as it was when the upgrade is refused", async () => {
      const { answer, before, after } = await upgradeFor(await funded())(
        Buffer.alloc(CHUNK)
      )(Keypair.generate().publicKey.toBase58());
      expect(answer.error.code).toBe(-32002);
      expect(after).toBe(before);
    });
  });

  it("keeps the bytes of a send it cannot decode, and answers it as an internal error", async () => {
    const wire = Buffer.from("not a transaction").toString("base64");
    expect((await send(wire)).error.code).toBe(-32603);
    expect(chain.sent).toEqual([Buffer.from(wire, "base64")]);
    expect(chain.unhandled).toEqual([
      expect.stringMatching(/^RPC sendTransaction threw/),
    ]);
  });

  it("answers no transaction while the index lags", async () => {
    const signature = (
      await send((await transferFor(await funded())(PAID)).wire)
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

  it("lists a method it does not model and answers it as not found", async () => {
    expect((await call("getInflationRate", [])).error.code).toBe(-32601);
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

  it.each([
    { order: "subscribes, then sends", isSubscribedFirst: true },
    { order: "sends, then subscribes", isSubscribedFirst: false },
  ])(
    "notifies a signature subscription once when the client $order",
    async ({ isSubscribedFirst }) => {
      const { wire, signature } = await transferFor(await funded())(PAID);
      const { frames, requestFor } = socket();
      const subscribe = () => requestFor("signatureSubscribe")(1, [signature]);
      if (isSubscribedFirst) subscribe();
      await send(wire);
      if (!isSubscribedFirst) subscribe();
      expect(notifications(frames)).toEqual([
        expect.objectContaining({ method: "signatureNotification" }),
      ]);
    }
  );

  it("notifies an account subscription of each change until it unsubscribes", async () => {
    const watched = Keypair.generate().publicKey.toBase58();
    const { frames, requestFor } = socket();
    requestFor("accountSubscribe")(1, [watched]);
    const subscription = frames[0].result;
    await fund(watched);
    expect(notifications(frames)).toHaveLength(1);
    requestFor("accountUnsubscribe")(2, [subscription]);
    await fund(watched);
    expect(notifications(frames)).toHaveLength(1);
  });

  it("notifies each of two sockets watching one account once", async () => {
    const watched = Keypair.generate().publicKey.toBase58();
    const first = socket();
    const second = socket();
    first.requestFor("accountSubscribe")(1, [watched]);
    second.requestFor("accountSubscribe")(1, [watched]);
    await fund(watched);
    expect(notifications(first.frames)).toHaveLength(1);
    expect(notifications(second.frames)).toHaveLength(1);
  });

  it("ignores the keep-alive ping and lists a subscription it does not model", () => {
    const { frames, session, requestFor } = socket();
    session.receive(JSON.stringify({ jsonrpc: "2.0", method: "ping" }));
    requestFor("slotSubscribe")(1, []);
    expect(frames).toEqual([
      expect.objectContaining({
        id: 1,
        error: expect.objectContaining({ code: -32601 }),
      }),
    ]);
    expect(chain.unhandled).toEqual(["websocket slotSubscribe"]);
  });

  it("lists a WebSocket message that is JSON but not an object", () => {
    const { session } = socket();
    session.receive("null");
    expect(chain.unhandled).toEqual(["websocket message null"]);
  });

  it("stops notifying a socket once it closes", async () => {
    const watched = Keypair.generate().publicKey.toBase58();
    const { frames, session, requestFor } = socket();
    requestFor("accountSubscribe")(1, [watched]);
    session.close();
    await fund(watched);
    expect(notifications(frames)).toEqual([]);
  });
});
