// @vitest-environment node -- web3's keys reject jsdom's Uint8Array
// A file of its own: the flow drives several modules and pulls in the legacy `@/utils` barrel, which this test replaces
import { Keypair, Transaction } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PgDeployRun } from "@/commands/deploy/run";
import { Endpoint } from "@/entities/cluster";
import { StoppedError } from "@/utils/stopped";

import { fakeChainFor } from "./__fixtures__/fake-chain";
import { fakeKoraFor } from "./__fixtures__/fake-transport";
import type { KoraWallet } from "./flow";
import {
  CLOSED_BUFFER_LINE,
  DEVNET_ONLY_SENTENCE,
  NOT_OWNER_SENTENCE,
  runKoraDeployWith,
} from "./flow";
import {
  BPF_LOADER_UPGRADEABLE_ID,
  getRegistryEntryAddress,
  getWriteInstruction,
} from "./instructions";
import { KoraRefusedError } from "./transport";
import { KORA_WRITE_CHUNK_SIZE, PACKET_SIZE } from "./writer";

vi.mock("@/utils", () => import("./__fixtures__/mock-utils"));

const USER_ID = "grant-user-id";

const payerKeypair = Keypair.generate();
const PAYER = payerKeypair.publicKey;

/** A Playground wallet: signs the transaction it is handed */
const playgroundWallet = (keypair: Keypair) =>
  ({
    publicKey: keypair.publicKey,
    signTransaction: async (tx: Transaction) => {
      tx.partialSign(keypair);
      return tx;
    },
  } as unknown as KoraWallet);

/** An extension wallet: signs a copy it parsed from the bytes it was sent, and hands that back */
const extensionWallet = (keypair: Keypair) =>
  ({
    publicKey: keypair.publicKey,
    signTransaction: async (tx: Transaction) => {
      const copy = Transaction.from(
        tx.serialize({ requireAllSignatures: false, verifySignatures: false })
      );
      copy.partialSign(keypair);
      return copy;
    },
  } as unknown as KoraWallet);

const binary = (length: number) =>
  Uint8Array.from({ length }, (_, i) => (i * 7) % 251);

/** A deploy against a fresh chain and a recording deployer, scripted by `answer` */
const setup = (endpoint: string) => {
  const chain = fakeChainFor(endpoint);
  const kora = fakeKoraFor(PAYER);
  const lines: string[] = [];
  const abort = new AbortController();
  kora.answerSendsWith(({ txBase64, number }) => {
    chain.apply(txBase64, PAYER);
    return `sig-${number}`;
  });
  const runWith = (wallet: KoraWallet) =>
    runKoraDeployWith({
      transport: kora.transport,
      connection: chain.connection,
      bufferConnection: chain.connection,
      wallet,
      onLine: (line) => lines.push(line),
    });
  return { chain, kora, lines, abort, runWith };
};

const inputFor =
  (signal: AbortSignal) => (program: Keypair, bytes: Uint8Array) => ({
    userId: USER_ID,
    programKeypair: program,
    bytes,
    signal,
  });

/** The pubkeys that signed `tx`, the payer's empty slot left out */
const signersOf = (tx: Transaction) =>
  tx.signatures.filter((s) => s.signature).map((s) => s.publicKey.toBase58());

/** A transaction of one buffer `Write` */
const isWriteTx = (tx: Transaction) =>
  tx.instructions.length === 1 &&
  tx.instructions[0].programId.equals(BPF_LOADER_UPGRADEABLE_ID) &&
  tx.instructions[0].data.readUInt32LE(0) === 1;

/** A transaction of one buffer `Close` */
const isCloseTx = (tx: Transaction) =>
  tx.instructions.length === 1 &&
  tx.instructions[0].programId.equals(BPF_LOADER_UPGRADEABLE_ID) &&
  tx.instructions[0].data.readUInt32LE(0) === 5;

afterEach(() => {
  PgDeployRun.reset();
});

describe("features/deploy/model/kora/flow", () => {
  describe("first deploy", () => {
    it.each([
      ["a Playground wallet", playgroundWallet],
      ["an extension wallet", extensionWallet],
    ])(
      "deploys with %s, the payer fee payer and authority of everything",
      async (_name, walletFor) => {
        const { chain, kora, runWith, abort } = setup(Endpoint.DEVNET);
        const owner = Keypair.generate();
        const program = Keypair.generate();
        const bytes = binary(2000);

        const result = await runWith(walletFor(owner))(
          inputFor(abort.signal)(program, bytes)
        );

        expect(result).toEqual({
          signature: expect.stringMatching(/^fake-signature|^sig-/),
          cost: 0,
          upgraded: false,
          cluster: "devnet",
        });
        // The payer is fee payer of every transaction (the chain refuses another) and the program's upgrade authority
        expect(chain.applied.length).toBeGreaterThan(3);
        for (const tx of chain.applied)
          expect(tx.feePayer?.equals(PAYER)).toBe(true);
        const state = await import("../path").then((m) =>
          m.fetchProgramStateWith(chain.connection)(program.publicKey)
        );
        expect(state).toMatchObject({ kind: "deployed" });
        expect(
          state.kind === "deployed" && state.authority?.equals(PAYER)
        ).toBe(true);
        expect(
          Buffer.from(chain.getProgramBinary(program.publicKey) ?? [])
        ).toEqual(Buffer.from(bytes));
        // The wallet signed only the deploy, with the registration
        const withOwner = chain.applied.filter((tx) =>
          signersOf(tx).includes(owner.publicKey.toBase58())
        );
        expect(withOwner).toHaveLength(1);
        const deploy = withOwner[0];
        expect(signersOf(deploy)).toContain(owner.publicKey.toBase58());
        expect(signersOf(deploy)).toContain(program.publicKey.toBase58());
        expect(signersOf(deploy)).toHaveLength(3);
        expect(chain.has(getRegistryEntryAddress(program.publicKey))).toBe(
          true
        );
        // The first request asked for the payer
        expect(kora.requests[0]).toEqual({ method: "getPayer" });
      }
    );

    it("signs every write with the buffer and takes the payer for the authority", async () => {
      const { chain, runWith, abort } = setup(Endpoint.DEVNET);
      await runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      );

      const writes = chain.applied.filter(isWriteTx);
      expect(writes.length).toBeGreaterThanOrEqual(3);
      for (const tx of writes) {
        expect(signersOf(tx)).toHaveLength(1);
        expect(tx.instructions).toHaveLength(1);
        const [bufferMeta, authorityMeta] = tx.instructions[0].keys;
        expect(bufferMeta.isSigner).toBe(true);
        expect(authorityMeta.pubkey.equals(PAYER)).toBe(true);
      }
    });

    it("reports the buffer, write and deploy steps, the write with its percent", async () => {
      const { runWith, abort } = setup(Endpoint.DEVNET);
      const seen: Array<[string | null, number]> = [];
      const listener = PgDeployRun.onDidChange((state) =>
        seen.push([state.step, state.percent])
      );

      await runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      );
      listener.dispose();

      const steps = Array.from(new Set(seen.map(([step]) => step)));
      expect(steps).toEqual(["buffer", "write", "deploy"]);
      const percents = seen
        .filter(([step]) => step === "write")
        .map(([, p]) => p);
      expect(percents.at(-1)).toBe(100);
    });
  });

  describe("client-v2-kora-deploy: Requests of one deploy", () => {
    it("carries the grant's user id on every request", async () => {
      const { kora, runWith, abort } = setup(Endpoint.DEVNET);

      await runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      );

      const sends = kora.requests.filter((r) => r.method === "signAndSend");
      expect(sends.length).toBeGreaterThan(3);
      expect(kora.getSentUserIds()).toEqual(sends.map(() => USER_ID));
    });
  });

  describe("client-v2-kora-deploy: Called on testnet", () => {
    it("ends with the devnet-only sentence and sends nothing", async () => {
      const { kora, runWith, abort } = setup(Endpoint.TESTNET);

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(Keypair.generate(), binary(100))
        )
      ).rejects.toThrow("Kora deploys run on devnet only.");

      expect(DEVNET_ONLY_SENTENCE).toBe("Kora deploys run on devnet only.");
      expect(kora.requests).toEqual([]);
    });
  });

  describe("closed program", () => {
    it("refuses before any transaction", async () => {
      const { chain, kora, runWith, abort } = setup(Endpoint.DEVNET);
      const program = Keypair.generate();
      chain.seedClosed(program.publicKey);

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(program, binary(100))
        )
      ).rejects.toThrow(/This program was closed/);
      expect(kora.getSentUserIds()).toEqual([]);
    });
  });

  describe("client-v2-kora-deploy: Upgrade by another wallet", () => {
    it("ends with the owner sentence and sends nothing", async () => {
      const { chain, kora, runWith, abort } = setup(Endpoint.DEVNET);
      const program = Keypair.generate();
      const walletA = Keypair.generate();
      const walletB = Keypair.generate();
      chain.seedDeployed({
        program: program.publicKey,
        authority: PAYER,
        owner: walletA.publicKey,
        payer: PAYER,
        programDataLen: 45 + 5000,
      });

      await expect(
        runWith(playgroundWallet(walletB))(
          inputFor(abort.signal)(program, binary(100))
        )
      ).rejects.toThrow(NOT_OWNER_SENTENCE);

      expect(NOT_OWNER_SENTENCE).toBe(
        "Only the wallet that first deployed this program can upgrade it."
      );
      expect(kora.getSentUserIds()).toEqual([]);
    });

    it("refuses a program with no registry entry the same way", async () => {
      const { chain, kora, runWith, abort } = setup(Endpoint.DEVNET);
      const program = Keypair.generate();
      chain.seedDeployed({
        program: program.publicKey,
        authority: PAYER,
        owner: undefined,
        payer: PAYER,
        programDataLen: 45 + 5000,
      });

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(program, binary(100))
        )
      ).rejects.toThrow(NOT_OWNER_SENTENCE);
      expect(kora.getSentUserIds()).toEqual([]);
    });

    it("refuses a program whose authority is not the paymaster", async () => {
      const { chain, kora, runWith, abort } = setup(Endpoint.DEVNET);
      const program = Keypair.generate();
      const wallet = Keypair.generate();
      chain.seedDeployed({
        program: program.publicKey,
        authority: wallet.publicKey,
        owner: wallet.publicKey,
        payer: PAYER,
        programDataLen: 45 + 5000,
      });

      await expect(
        runWith(playgroundWallet(wallet))(
          inputFor(abort.signal)(program, binary(100))
        )
      ).rejects.toThrow(/upgrade authority is your wallet/);
      expect(kora.getSentUserIds()).toEqual([]);
    });
  });

  describe("upgrade", () => {
    it("upgrades a binary that fits, signed by the owner and the buffer", async () => {
      const { chain, runWith, abort } = setup(Endpoint.DEVNET);
      const program = Keypair.generate();
      const owner = Keypair.generate();
      chain.seedDeployed({
        program: program.publicKey,
        authority: PAYER,
        owner: owner.publicKey,
        payer: PAYER,
        programDataLen: 45 + 5000,
      });
      const bytes = binary(1500);

      const result = await runWith(playgroundWallet(owner))(
        inputFor(abort.signal)(program, bytes)
      );

      expect(result.upgraded).toBe(true);
      expect(chain.variants.at(-1)).toBe(3);
      expect(
        Buffer.from(chain.getProgramBinary(program.publicKey) ?? [])
      ).toEqual(Buffer.from(bytes));
      const upgrade = chain.applied.at(-1);
      expect(upgrade && signersOf(upgrade)).toHaveLength(2);
      expect(upgrade && signersOf(upgrade)).toContain(
        owner.publicKey.toBase58()
      );
      for (const tx of chain.applied)
        expect(tx.feePayer?.equals(PAYER)).toBe(true);
    });

    it("upgrades a binary that outgrew the program data with no extend, the loader resizing it", async () => {
      const { chain, runWith, abort } = setup(Endpoint.DEVNET);
      const program = Keypair.generate();
      const owner = Keypair.generate();
      chain.seedDeployed({
        program: program.publicKey,
        authority: PAYER,
        owner: owner.publicKey,
        payer: PAYER,
        programDataLen: 45 + 100,
      });
      const bytes = binary(1000);

      const result = await runWith(extensionWallet(owner))(
        inputFor(abort.signal)(program, bytes)
      );

      expect(result.upgraded).toBe(true);
      expect(chain.variants).not.toContain(6);
      expect(chain.variants).not.toContain(9);
      expect(chain.variants.at(-1)).toBe(3);
      expect(
        Buffer.from(chain.getProgramBinary(program.publicKey) ?? [])
      ).toEqual(Buffer.from(bytes));
    });
  });

  describe("client-v2-kora-deploy: Stopped while writing", () => {
    it("closes the buffer through the paymaster and prints the line", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      kora.answerSendsWith(({ txBase64, number }) => {
        chain.apply(txBase64, PAYER);
        // The create is the first send; stop on the first write
        if (chain.variants.filter((v) => v === 1).length === 1) abort.abort();
        return `sig-${number}`;
      });
      const program = Keypair.generate();

      const run = runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(program, binary(3000))
      );

      await expect(run).rejects.toBeInstanceOf(StoppedError);
      expect(lines).toEqual(["Closed the unfinished buffer."]);
      expect(CLOSED_BUFFER_LINE).toBe("Closed the unfinished buffer.");
      expect(chain.variants.at(-1)).toBe(5);
      const close = chain.applied.at(-1);
      expect(close && signersOf(close)).toHaveLength(1);
      expect(chain.has(program.publicKey)).toBe(false);
      expect(kora.getSentUserIds().every((id) => id === USER_ID)).toBe(true);
    });
  });

  describe("failed run", () => {
    it("closes the buffer after a refused write and keeps the refusal", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      const refusal = new KoraRefusedError("rejected", {
        message: "The Kora paymaster refused the transaction: no",
        cause: undefined,
      });
      kora.answerSendsWith(({ txBase64, number }) => {
        const isWrite = isWriteTx(
          Transaction.from(Buffer.from(txBase64, "base64"))
        );
        if (isWrite) throw refusal;
        chain.apply(txBase64, PAYER);
        return `sig-${number}`;
      });

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(Keypair.generate(), binary(2000))
        )
      ).rejects.toBe(refusal);

      expect(lines).toEqual(["Closed the unfinished buffer."]);
      expect(chain.variants.at(-1)).toBe(5);
    });

    it("keeps the original error and prints no line when the close fails too", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      const refusal = new KoraRefusedError("rejected", {
        message: "The Kora paymaster refused the transaction: no",
        cause: undefined,
      });
      kora.answerSendsWith(({ txBase64, number }) => {
        const tx = Transaction.from(Buffer.from(txBase64, "base64"));
        if (isWriteTx(tx) || isCloseTx(tx)) throw refusal;
        chain.apply(txBase64, PAYER);
        return `sig-${number}`;
      });

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(Keypair.generate(), binary(2000))
        )
      ).rejects.toBe(refusal);

      expect(lines).toEqual([]);
    });

    it("closes no buffer when the create itself is refused", async () => {
      const { kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      const refusal = new KoraRefusedError("usage-limit", {
        message: "limit",
        cause: undefined,
      });
      kora.answerSendsWith(() => {
        throw refusal;
      });

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(Keypair.generate(), binary(2000))
        )
      ).rejects.toBe(refusal);

      expect(kora.getSentUserIds()).toEqual([USER_ID]);
      expect(lines).toEqual([]);
    });
  });

  describe("chunk size", () => {
    it("fills a legacy transaction of two signatures up to the packet limit", () => {
      const payer = Keypair.generate().publicKey;
      const buffer = Keypair.generate();
      const sizeOf = (length: number) => {
        const tx = new Transaction({
          feePayer: payer,
          recentBlockhash: Keypair.generate().publicKey.toBase58(),
        }).add(
          getWriteInstruction({
            buffer: buffer.publicKey,
            payer,
            offset: 1_000_000,
            bytes: new Uint8Array(length),
          })
        );
        tx.partialSign(buffer);
        return tx.serialize({ requireAllSignatures: false }).length;
      };

      expect(PACKET_SIZE).toBe(1232);
      expect(sizeOf(KORA_WRITE_CHUNK_SIZE)).toBe(PACKET_SIZE);
      // One byte more does not serialize at all
      expect(() => sizeOf(KORA_WRITE_CHUNK_SIZE + 1)).toThrow(/too large/);
    });
  });
});
