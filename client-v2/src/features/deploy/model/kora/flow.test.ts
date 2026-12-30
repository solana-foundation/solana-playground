// @vitest-environment node -- web3's keys reject jsdom's Uint8Array
// A file of its own: the flow drives several modules and pulls in the legacy `@/utils` barrel, which this test replaces
import {
  Connection,
  Keypair,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BPF_LOADER_UPGRADEABLE_ID } from "@/entities/bpf-loader";
import { Endpoint } from "@/entities/cluster";
import { GENESIS_HASHES } from "@/entities/cluster/model/genesis-hashes";
import type { DeployRunState } from "@/entities/deploy-run";
import { initLogger, memoryProvider, resetLogger } from "@/shared/lib/logger";
import { StoppedError } from "@/utils/stopped";

import { fakeChainFor } from "./__fixtures__/fake-chain";
import { fakeKoraFor } from "./__fixtures__/fake-transport";
import { CLOSED_BUFFER_LINE } from "./buffer";
import { getUnconfirmedSentence, KoraUnconfirmedError } from "./confirm";
import type { OpenBufferRecords } from "./flow";
import {
  DEVNET_ONLY_SENTENCE,
  getKeypairNeededSentence,
  getNetworkUnreadSentence,
  NOT_OWNER_SENTENCE,
  runKoraDeployWith,
} from "./flow";
import { getRegistryEntryAddress, getWriteInstruction } from "./instructions";
import { runKoraDeployWithQuotaWith } from "./quota";
import type { KoraWallet } from "./send";
import { getBuildTransport, KoraRefusedError } from "./transport";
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
  const progress: Array<Partial<DeployRunState>> = [];
  const abort = new AbortController();
  /** The buffers on record, each with its authority */
  const records = new Map<string, string>();
  const openBuffers: OpenBufferRecords = {
    record: async ({ address, authority }) => {
      records.set(address.toBase58(), authority.toBase58());
    },
    forget: async (address) => {
      records.delete(address.toBase58());
    },
  };
  kora.answerSendsWith(({ txBase64, number }) => {
    chain.apply(txBase64, PAYER);
    return `sig-${number}`;
  });
  /** The native RPC, which a provider's `connection` may differ from */
  const buffers = { getAccountInfo: chain.connection.getAccountInfo };
  const runWith = (wallet: KoraWallet) =>
    runKoraDeployWith({
      transport: kora.transport,
      connection: chain.connection,
      bufferConnection: buffers,
      wallet,
      onLine: (line) => lines.push(line),
      onProgress: (moved) => progress.push(moved),
      openBuffers,
    });
  return {
    chain,
    kora,
    lines,
    progress,
    records,
    openBuffers,
    abort,
    buffers,
    runWith,
  };
};

/** A deployer that did not answer, as the transport throws it */
const getLostAnswer = () =>
  new KoraRefusedError("unreachable", {
    message:
      "The Kora paymaster did not answer. Try again, or deploy with your own SOL.",
    cause: undefined,
  });

const isFinalTx = (txBase64: string) =>
  loaderVariantsOf(txBase64).some((variant) => variant === 2 || variant === 3);

/** The buffer the run's create made, whether or not it still exists */
const getCreatedBuffer = (applied: readonly Transaction[]) =>
  applied
    .flatMap((tx) => tx.instructions)
    .find((ix) => ix.programId.equals(SystemProgram.programId))
    ?.keys[1].pubkey.toBase58();

/** How `run` ended, under fake timers: at most ten minutes of them */
const endOf = async (run: Promise<unknown>) => {
  let ended: { value: unknown } | { error: unknown } | undefined;
  void run.then(
    (value) => (ended = { value }),
    (error: unknown) => (ended = { error })
  );
  for (let second = 0; second < 600 && !ended; second++) {
    await vi.advanceTimersByTimeAsync(1000);
  }
  if (!ended) throw new Error("the run did not end in ten minutes");
  return ended;
};

/** Buffer records nobody reads */
const noRecords = {
  record: async () => undefined,
  forget: async () => undefined,
};

const playClock = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

const inputFor =
  (signal: AbortSignal) => (program: Keypair, bytes: Uint8Array) => ({
    userId: USER_ID,
    programId: program.publicKey,
    programKeypair: program,
    bytes,
    signal,
    lockStop: () => () => undefined,
  });

/** The pubkeys that signed `tx`, the payer's empty slot left out */
const signersOf = (tx: Transaction) =>
  tx.signatures.filter((s) => s.signature).map((s) => s.publicKey.toBase58());

/** A transaction of one buffer `Write` */
const isWriteTx = (tx: Transaction) =>
  tx.instructions.length === 1 &&
  tx.instructions[0].programId.equals(BPF_LOADER_UPGRADEABLE_ID) &&
  tx.instructions[0].data.readUInt32LE(0) === 1;

/** The loader variants a transaction carries (`InitializeBuffer` is 0, `DeployWithMaxDataLen` 2) */
const loaderVariantsOf = (txBase64: string) =>
  Transaction.from(Buffer.from(txBase64, "base64"))
    .instructions.filter((ix) => ix.programId.equals(BPF_LOADER_UPGRADEABLE_ID))
    .map((ix) => ix.data.readUInt32LE(0));

/** A transaction of one buffer `Close` */
const isCloseTx = (tx: Transaction) =>
  tx.instructions.length === 1 &&
  tx.instructions[0].programId.equals(BPF_LOADER_UPGRADEABLE_ID) &&
  tx.instructions[0].data.readUInt32LE(0) === 5;

afterEach(() => {
  vi.restoreAllMocks();
  resetLogger();
  vi.useRealTimers();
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
          path: "kora",
          cluster: "devnet",
        });
        // The payer is fee payer of every transaction (the chain refuses another) and the program's upgrade authority
        expect(chain.applied.length).toBeGreaterThan(3);
        for (const tx of chain.applied)
          expect(tx.feePayer?.equals(PAYER)).toBe(true);
        const state = await import("../program-state").then((m) =>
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
      const { progress, runWith, abort } = setup(Endpoint.DEVNET);

      await runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      );

      const steps = Array.from(new Set(progress.map(({ step }) => step)));
      expect(steps).toEqual(["buffer", "write", "deploy"]);
      const percents = progress
        .filter(({ step }) => step === "write")
        .map(({ percent }) => percent);
      expect(percents.at(-1)).toBe(100);
    });
  });

  describe("client-v2-kora-deploy: Requests of one deploy", () => {
    it("carries the grant's user id on every request", async () => {
      const { chain, kora, abort } = setup(Endpoint.DEVNET);
      // The quota route's grant is where the user id comes from
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        const { action } = JSON.parse(String(init?.body));
        return action === "reserve"
          ? Response.json({
              grant: "grant-1",
              userId: USER_ID,
              tier: "newcomer",
            })
          : new Response(undefined, { status: 204 });
      });

      await runKoraDeployWithQuotaWith({
        transport: kora.transport,
        connection: chain.connection,
        bufferConnection: chain.connection,
        wallet: playgroundWallet(Keypair.generate()),
        onLine: () => undefined,
        onProgress: () => undefined,
        openBuffers: noRecords,
      })(inputFor(abort.signal)(Keypair.generate(), binary(2000)));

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

  describe("client-v2-kora-deploy: Network not read", () => {
    it("ends with the sentence naming the RPC and sends nothing", async () => {
      // A custom RPC: its genesis read goes through `fetch`, which the tests make throw
      const endpoint = "https://rpc.custom.test";
      const { kora, runWith, abort } = setup(endpoint);

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(Keypair.generate(), binary(100))
        )
      ).rejects.toThrow(
        "Could not tell which network https://rpc.custom.test serves, so nothing was sent to the Kora paymaster. Check the RPC, or deploy with your own SOL."
      );

      expect(getNetworkUnreadSentence(endpoint)).toContain(endpoint);
      expect(kora.requests).toEqual([]);
    });
  });

  describe("client-v2-kora-deploy: Create answer lost", () => {
    it("closes the buffer the create made when the deploy fails", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      const lost = new KoraRefusedError("unreachable", {
        message: "The Kora paymaster did not answer.",
        cause: undefined,
      });
      kora.answerSendsWith(({ txBase64, number }) => {
        // The create lands, and its answer never comes back
        chain.apply(txBase64, PAYER);
        if (loaderVariantsOf(txBase64).includes(0)) throw lost;
        return `sig-${number}`;
      });

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(Keypair.generate(), binary(2000))
        )
      ).rejects.toBe(lost);

      expect(chain.variants.at(-1)).toBe(5);
      expect(lines).toEqual(["Closed the unfinished buffer."]);
    });
  });

  describe("client-v2-kora-deploy: Create unconfirmed", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("closes the buffer and ends with a failure, not an unconfirmed deploy", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      kora.answerSendsWith(({ txBase64, number }) => {
        chain.apply(txBase64, PAYER);
        // The create lands, and devnet tells nothing of it while its blockhash still holds
        if (loaderVariantsOf(txBase64).includes(0))
          chain.forget(`sig-${number}`);
        return `sig-${number}`;
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

      let ended: unknown;
      const run = runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      ).then(
        () => (ended = "deployed"),
        (e: unknown) => (ended = e)
      );
      while (ended === undefined) await vi.advanceTimersByTimeAsync(1000);
      await run;

      expect(ended).toBeInstanceOf(Error);
      expect(ended).not.toBeInstanceOf(KoraUnconfirmedError);
      expect((ended as Error).message).toBe(
        "Devnet did not confirm a transaction of the deploy in time, so nothing was deployed. Try again, or deploy with your own SOL."
      );
      expect(chain.variants).not.toContain(2);
      expect(chain.variants.at(-1)).toBe(5);
      expect(lines).toEqual(["Closed the unfinished buffer."]);
    });
  });

  describe("client-v2-kora-deploy: Expired final transaction", () => {
    it("sends the deploy again and succeeds with the second send's signature", async () => {
      const { chain, kora, runWith, abort } = setup(Endpoint.DEVNET);
      let deploySends = 0;
      let secondSignature: string | undefined;
      kora.answerSendsWith(({ txBase64, number }) => {
        if (loaderVariantsOf(txBase64).includes(2)) {
          deploySends += 1;
          if (deploySends === 1) {
            // Lost on its way: devnet never sees it, and its blockhash runs out
            chain.forget("sig-lost");
            chain.expireBlockhashes();
            return "sig-lost";
          }
          secondSignature = `sig-${number}`;
        }
        chain.apply(txBase64, PAYER);
        return `sig-${number}`;
      });
      const program = Keypair.generate();
      const bytes = binary(2000);

      const result = await runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(program, bytes)
      );

      expect(deploySends).toBe(2);
      expect(secondSignature).toBeDefined();
      expect(result.signature).toBe(secondSignature);
      expect(chain.getProgramBinary(program.publicKey)).toEqual(bytes);
    });
  });

  describe("client-v2-kora-deploy: Unconfirmed final transaction", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("ends with the sentence naming its signature and keeps the buffer", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      kora.answerSendsWith(({ txBase64, number }) => {
        if (loaderVariantsOf(txBase64).includes(2)) {
          // Sent, and devnet tells nothing of it while its blockhash still holds
          chain.forget("sig-pending");
          return "sig-pending";
        }
        chain.apply(txBase64, PAYER);
        return `sig-${number}`;
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

      let ended: unknown;
      const run = runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      ).then(
        () => (ended = "deployed"),
        (e: unknown) => (ended = e)
      );
      while (ended === undefined) await vi.advanceTimersByTimeAsync(1000);
      await run;

      expect(ended).toBeInstanceOf(KoraUnconfirmedError);
      expect((ended as Error).message).toBe(
        "The Kora paymaster sent the deploy, but devnet has not confirmed it yet: sig-pending. Look it up in the explorer before deploying again."
      );
      expect(getUnconfirmedSentence("sig-pending")).toBe(
        (ended as Error).message
      );
      expect(chain.variants).not.toContain(5);
      expect(lines).toEqual([]);
    });
  });

  describe("client-v2-kora-deploy: Final answer lost after it landed", () => {
    it("succeeds with the signature devnet holds for the deploy and keeps the buffer closed by the deploy", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      kora.answerSendsWith(({ txBase64, number }) => {
        chain.apply(txBase64, PAYER);
        if (loaderVariantsOf(txBase64).includes(2)) {
          // The deploy lands, and its answer never comes back
          throw new KoraRefusedError("unreachable", {
            message: "The Kora paymaster did not answer.",
            cause: undefined,
          });
        }
        return `sig-${number}`;
      });
      const program = Keypair.generate();
      const bytes = binary(2000);

      const result = await runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(program, bytes)
      );

      expect(result.signature).toBe(chain.getLastSignature());
      expect(chain.getProgramBinary(program.publicKey)).toEqual(bytes);
      expect(chain.variants).not.toContain(5);
      expect(lines).toEqual([]);
    });
  });

  describe("client-v2-kora-deploy: Final answer lost before it landed", () => {
    it("ends with the no-answer sentence and closes the buffer once the blockhash expired", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      const lost = new KoraRefusedError("unreachable", {
        message:
          "The Kora paymaster did not answer. Try again, or deploy with your own SOL.",
        cause: undefined,
      });
      kora.answerSendsWith(({ txBase64, number }) => {
        if (loaderVariantsOf(txBase64).includes(2)) {
          // Lost on its way: devnet never sees it, and its blockhash runs out
          chain.expireBlockhashes();
          throw lost;
        }
        chain.apply(txBase64, PAYER);
        return `sig-${number}`;
      });
      const program = Keypair.generate();

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(program, binary(2000))
        )
      ).rejects.toThrow(
        "The Kora paymaster did not answer. Try again, or deploy with your own SOL."
      );

      expect(chain.variants.at(-1)).toBe(5);
      expect(lines).toEqual(["Closed the unfinished buffer."]);
      expect(chain.has(program.publicKey)).toBe(false);
    });
  });

  describe("client-v2-kora-deploy: Final answer lost on a lagging read", () => {
    it("ends with the no-answer sentence and closes the buffer, taking no write for the deploy", async () => {
      const { chain, kora, lines, buffers, runWith, abort } = setup(
        Endpoint.DEVNET
      );
      const lost = getLostAnswer();
      // Once the deploy is sent, the connection's own commitment shows no
      // buffer yet, while a confirmed read does
      let isLagging = false;
      const read = chain.connection.getAccountInfo;
      chain.connection.getAccountInfo = ((address, commitment) =>
        isLagging && commitment !== "confirmed"
          ? // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for no account
            Promise.resolve(null)
          : read(address, commitment)) as typeof read;
      buffers.getAccountInfo = chain.connection.getAccountInfo;
      kora.answerSendsWith(({ txBase64, number }) => {
        if (loaderVariantsOf(txBase64).includes(2)) {
          // Lost on its way: devnet never sees it, and its blockhash runs out
          isLagging = true;
          chain.expireBlockhashes();
          throw lost;
        }
        chain.apply(txBase64, PAYER);
        return `sig-${number}`;
      });
      const program = Keypair.generate();

      await expect(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(program, binary(2000))
        )
      ).rejects.toBe(lost);

      expect(chain.variants.at(-1)).toBe(5);
      expect(lines).toEqual(["Closed the unfinished buffer."]);
      expect(chain.has(program.publicKey)).toBe(false);
    });
  });

  describe("client-v2-kora-deploy: Stopped during the wallet's approval", () => {
    it("hands nothing to the deployer, closes the buffer and ends as stopped", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      const owner = Keypair.generate();
      const lockStop = vi.fn();
      // The person stops while the approval is open, and the wallet then approves
      const approvingAfterStop = {
        publicKey: owner.publicKey,
        signTransaction: async (tx: Transaction) => {
          abort.abort();
          tx.partialSign(owner);
          return tx;
        },
      } as unknown as KoraWallet;
      const program = Keypair.generate();

      await expect(
        runWith(approvingAfterStop)({
          userId: USER_ID,
          programId: program.publicKey,
          programKeypair: program,
          bytes: binary(2000),
          signal: abort.signal,
          lockStop,
        })
      ).rejects.toBeInstanceOf(StoppedError);

      const sent = kora.requests.flatMap((r) =>
        r.method === "signAndSend" ? [loaderVariantsOf(r.txBase64)] : []
      );
      expect(sent.some((variants) => variants.includes(2))).toBe(false);
      expect(chain.has(program.publicKey)).toBe(false);
      expect(chain.variants.at(-1)).toBe(5);
      expect(lines).toEqual(["Closed the unfinished buffer."]);
      expect(lockStop).not.toHaveBeenCalled();
    });

    it("ends at once when the wallet never answers", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      const silentWallet = {
        publicKey: Keypair.generate().publicKey,
        signTransaction: () => {
          setTimeout(() => abort.abort(), 1000);
          return new Promise(() => undefined);
        },
      } as unknown as KoraWallet;
      playClock();

      const ended = await endOf(
        runWith(silentWallet)(
          inputFor(abort.signal)(Keypair.generate(), binary(2000))
        )
      );

      expect(ended).toEqual({ error: expect.any(StoppedError) });
      expect(
        kora.requests.some(
          (r) => r.method === "signAndSend" && isFinalTx(r.txBase64)
        )
      ).toBe(false);
      expect(chain.variants.at(-1)).toBe(5);
      expect(lines).toEqual(["Closed the unfinished buffer."]);
    });

    it("does not ask the wallet again when the approval outlived its blockhash", async () => {
      const { chain, lines, runWith, abort } = setup(Endpoint.DEVNET);
      const owner = Keypair.generate();
      let approvals = 0;
      const lateWallet = {
        publicKey: owner.publicKey,
        signTransaction: async (tx: Transaction) => {
          approvals += 1;
          chain.expireBlockhashes();
          abort.abort();
          tx.partialSign(owner);
          return tx;
        },
      } as unknown as KoraWallet;

      await expect(
        runWith(lateWallet)(
          inputFor(abort.signal)(Keypair.generate(), binary(2000))
        )
      ).rejects.toBeInstanceOf(StoppedError);

      expect(approvals).toBe(1);
      expect(lines).toEqual(["Closed the unfinished buffer."]);
    });

    it("locks the stop as the final deploy is handed off", async () => {
      const { chain, kora, runWith, abort } = setup(Endpoint.DEVNET);
      const lockStop = vi.fn();
      let lockedAtDeploySend: boolean | undefined;
      kora.answerSendsWith(({ txBase64, number }) => {
        if (loaderVariantsOf(txBase64).includes(2)) {
          lockedAtDeploySend = lockStop.mock.calls.length > 0;
        }
        chain.apply(txBase64, PAYER);
        return `sig-${number}`;
      });
      const program = Keypair.generate();

      await runWith(playgroundWallet(Keypair.generate()))({
        userId: USER_ID,
        programId: program.publicKey,
        programKeypair: program,
        bytes: binary(2000),
        signal: abort.signal,
        lockStop,
      });

      expect(lockedAtDeploySend).toBe(true);
    });
  });

  describe("client-v2-kora-deploy: Stalled confirmation", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("ends with the sentence naming its signature once the wait ends and keeps the buffer", async () => {
      const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
      const answer = chain.connection.getSignatureStatuses;
      kora.answerSendsWith(({ txBase64, number }) => {
        if (loaderVariantsOf(txBase64).includes(2)) {
          // Devnet stops answering the reads of the deploy's confirmation
          chain.connection.getSignatureStatuses = (() =>
            new Promise(() => undefined)) as typeof answer;
          return "sig-stalled";
        }
        chain.apply(txBase64, PAYER);
        return `sig-${number}`;
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

      let ended: unknown;
      const run = runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      ).then(
        () => (ended = "deployed"),
        (e: unknown) => (ended = e)
      );
      // Past the two-minute wait with room to spare; a stalled read never ends without its bound
      for (let tick = 0; tick < 300 && ended === undefined; tick++) {
        await vi.advanceTimersByTimeAsync(1000);
      }
      chain.connection.getSignatureStatuses = answer;
      await Promise.race([run, Promise.resolve()]);

      expect(ended).toBeInstanceOf(KoraUnconfirmedError);
      expect((ended as Error).message).toBe(
        getUnconfirmedSentence("sig-stalled")
      );
      expect(chain.variants).not.toContain(5);
      expect(lines).toEqual([]);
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

  describe("client-v2-kora-deploy: Upgrade at a custom id", () => {
    it("upgrades the program at the id with no keypair, and creates or changes nothing else", async () => {
      const { chain, runWith, abort } = setup(Endpoint.DEVNET);
      const custom = Keypair.generate().publicKey;
      const owner = Keypair.generate();
      chain.seedDeployed({
        program: custom,
        authority: PAYER,
        owner: owner.publicKey,
        payer: PAYER,
        programDataLen: 45 + 5000,
      });
      // The stored keypair names another program, which must stay untouched
      const stored = Keypair.generate();
      const bytes = binary(1500);

      const result = await runWith(playgroundWallet(owner))({
        userId: USER_ID,
        programId: custom,
        programKeypair: stored,
        bytes,
        signal: abort.signal,
        lockStop: () => () => undefined,
      });

      expect(result.upgraded).toBe(true);
      expect(chain.getProgramBinary(custom)).toEqual(bytes);
      expect(chain.has(stored.publicKey)).toBe(false);
      for (const tx of chain.applied) {
        expect(signersOf(tx)).not.toContain(stored.publicKey.toBase58());
      }
    });

    it("upgrades with no program keypair at all", async () => {
      const { chain, runWith, abort } = setup(Endpoint.DEVNET);
      const custom = Keypair.generate().publicKey;
      const owner = Keypair.generate();
      chain.seedDeployed({
        program: custom,
        authority: PAYER,
        owner: owner.publicKey,
        payer: PAYER,
        programDataLen: 45 + 5000,
      });

      const result = await runWith(playgroundWallet(owner))({
        userId: USER_ID,
        programId: custom,
        programKeypair: undefined,
        bytes: binary(1500),
        signal: abort.signal,
        lockStop: () => () => undefined,
      });

      expect(result.upgraded).toBe(true);
    });
  });

  describe("client-v2-kora-deploy: First deploy without the keypair", () => {
    it("ends with the keypair sentence naming the id and sends nothing", async () => {
      const { kora, runWith, abort } = setup(Endpoint.DEVNET);
      const custom = Keypair.generate().publicKey;

      await expect(
        runWith(playgroundWallet(Keypair.generate()))({
          userId: USER_ID,
          programId: custom,
          programKeypair: Keypair.generate(),
          bytes: binary(100),
          signal: abort.signal,
          lockStop: () => () => undefined,
        })
      ).rejects.toThrow(
        `A first deploy through Kora needs the keypair of program ${custom.toBase58()}, and only its address is set. Import its keypair, or pick a new program id.`
      );
      expect(getKeypairNeededSentence(custom.toBase58())).toContain(
        custom.toBase58()
      );
      expect(kora.getSentUserIds()).toEqual([]);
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

    it("keeps the original error, prints no line and reports the buffer when the close fails too", async () => {
      const logged = memoryProvider();
      initLogger({ providers: [logged] });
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
      const address = getCreatedBuffer(chain.applied);
      expect(logged.entries).toContainEqual(
        expect.objectContaining({
          level: "error",
          report: true,
          context: expect.objectContaining({ buffer: address }),
        })
      );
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

/**
 * A deploy on devnet through the build's own transport, with the deployer's
 * address answering through `fetch`: `refuseSend` may answer a send the chain
 * never gets, and `answerSend` plays the deployer's answer
 * to a send, after the chain applied it
 */
const deployThroughFetchWith =
  (refuseSend: (sent: { txBase64: string }) => Response | undefined) =>
  (answerSend: (applied: { signature: string }) => Response) => {
    const chain = fakeChainFor(Endpoint.DEVNET);
    const urls: string[] = [];
    let sends = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      urls.push(String(url));
      const { method, params } = JSON.parse(String(init?.body));
      if (method === "getPayerSigner") {
        return Response.json({ result: { signer_address: PAYER.toBase58() } });
      }
      const refusal = refuseSend({ txBase64: params.transaction });
      if (refusal) return refusal;
      sends += 1;
      chain.apply(params.transaction, PAYER);
      return answerSend({ signature: `sig-${sends}` });
    });
    const program = Keypair.generate();
    const run = () =>
      runKoraDeployWith({
        transport: getBuildTransport(),
        connection: chain.connection,
        bufferConnection: chain.connection,
        wallet: playgroundWallet(Keypair.generate()),
        onLine: () => undefined,
        onProgress: () => undefined,
        openBuffers: noRecords,
      })(inputFor(new AbortController().signal)(program, binary(100)));
    return { run, urls, chain, program };
  };
const deployThroughFetch = deployThroughFetchWith(() => undefined);

const answerSignature = ({ signature }: { signature: string }) =>
  Response.json({ result: { signature } });

describe("client-v2-kora-deploy: Deployer address from the build", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sends every request of the deploy to the configured address", async () => {
    vi.stubEnv("REACT_APP_KORA_URL", "https://deployer.example.test");
    const { run, urls } = deployThroughFetch(({ signature }) =>
      Response.json({ result: { signature } })
    );

    await run();

    expect(urls.length).toBeGreaterThan(3);
    expect(new Set(urls)).toEqual(new Set(["https://deployer.example.test"]));
  });
});

describe("client-v2-kora-deploy: Deployer unreachable", () => {
  it("ends the deploy with the no-answer sentence", async () => {
    const { run } = deployThroughFetch(() => Response.json({}));
    // The address answers nothing, from the first request on
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("Failed to fetch")
    );

    await expect(run()).rejects.toMatchObject({
      message:
        "The Kora paymaster did not answer. Try again, or deploy with your own SOL.",
    });
  });
});

describe("client-v2-kora-deploy: Rejected transaction", () => {
  it("ends the deploy with the deployer's message in the sentence", async () => {
    const { run } = deployThroughFetch(() =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32000, message: "Invalid transaction" },
      })
    );

    await expect(run()).rejects.toMatchObject({
      message:
        "The Kora paymaster refused the transaction: Invalid transaction",
    });
  });
});

describe("client-v2-kora-deploy: Rate-limited write", () => {
  it("sends the write again on the deployer's rate-limit code and goes on with the deploy", async () => {
    let refused = 0;
    const { run, chain, program } = deployThroughFetchWith(({ txBase64 }) => {
      if (refused > 0 || !loaderVariantsOf(txBase64).includes(1)) return;
      refused += 1;
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32030, message: "Rate limit exceeded" },
      });
    })(answerSignature);

    await run();

    expect(refused).toBe(1);
    expect(chain.getProgramBinary(program.publicKey)).toEqual(binary(100));
  });
});

describe("client-v2-kora-deploy: Deployer's own failure on a write", () => {
  it.each([-32090, -32093])(
    "sends the write again on code %s and goes on with the deploy",
    async (code) => {
      let refused = 0;
      const { run, chain, program } = deployThroughFetchWith(({ txBase64 }) => {
        if (refused > 0 || !loaderVariantsOf(txBase64).includes(1)) return;
        refused += 1;
        return Response.json({
          jsonrpc: "2.0",
          id: 1,
          error: { code, message: "error sending request" },
        });
      })(answerSignature);

      await run();

      expect(refused).toBe(1);
      expect(chain.getProgramBinary(program.publicKey)).toEqual(binary(100));
    }
  );
});

describe("client-v2-kora-deploy: Stopped before the create landed", () => {
  it("waits for the buffer and closes it once it shows", async () => {
    const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
    kora.answerSendsWith(({ txBase64, number }) => {
      if (loaderVariantsOf(txBase64).includes(0)) {
        chain.send({ txBase64, payer: PAYER, signature: "sig-create" });
        setTimeout(() => abort.abort(), 1000);
        setTimeout(() => chain.landSent("sig-create"), 5000);
        return "sig-create";
      }
      chain.apply(txBase64, PAYER);
      return `sig-${number}`;
    });
    playClock();

    const ended = await endOf(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      )
    );

    expect(ended).toEqual({ error: expect.any(StoppedError) });
    expect(chain.variants).toEqual([0, 5]);
    expect(lines).toEqual(["Closed the unfinished buffer."]);
  });

  it("closes nothing once the create can no longer land", async () => {
    const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
    kora.answerSendsWith(({ txBase64 }) => {
      chain.send({ txBase64, payer: PAYER, signature: "sig-create" });
      setTimeout(() => abort.abort(), 1000);
      setTimeout(() => chain.expireBlockhashes(), 5000);
      return "sig-create";
    });
    playClock();

    const ended = await endOf(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      )
    );

    expect(ended).toEqual({ error: expect.any(StoppedError) });
    expect(kora.getSentUserIds()).toHaveLength(1);
    expect(lines).toEqual([]);
  });

  it("reports the buffer when devnet tells neither in time", async () => {
    const logged = memoryProvider();
    initLogger({ providers: [logged] });
    const { chain, kora, runWith, abort } = setup(Endpoint.DEVNET);
    kora.answerSendsWith(({ txBase64 }) => {
      chain.send({ txBase64, payer: PAYER, signature: "sig-create" });
      setTimeout(() => abort.abort(), 1000);
      return "sig-create";
    });
    playClock();

    const ended = await endOf(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      )
    );

    expect(ended).toEqual({ error: expect.any(StoppedError) });
    expect(logged.entries).toContainEqual(
      expect.objectContaining({
        level: "error",
        report: true,
        context: expect.objectContaining({ buffer: expect.any(String) }),
      })
    );
  });
});

describe("client-v2-kora-deploy: Stopped before the create is sent", () => {
  it("sends nothing and ends as stopped", async () => {
    const { chain, kora, lines, abort, runWith } = setup(Endpoint.DEVNET);
    const fetchBlockhash = chain.connection.getLatestBlockhash;
    vi.spyOn(chain.connection, "getLatestBlockhash").mockImplementation(
      async () => {
        abort.abort();
        return await fetchBlockhash();
      }
    );

    await expect(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(100))
      )
    ).rejects.toThrow(StoppedError);
    expect(kora.getSentUserIds()).toEqual([]);
    expect(lines).toEqual([]);
  });
});

describe("client-v2-kora-deploy: Buffers only the native RPC returns", () => {
  /** A provider's RPC, which answers no account for a loader buffer */
  const hideBuffersOf = (chain: ReturnType<typeof setup>["chain"]) => {
    const read = chain.connection.getAccountInfo;
    chain.connection.getAccountInfo = (async (
      ...args: Parameters<typeof read>
    ) => {
      const [address] = args;
      const account = await read(...args);
      const isBuffer =
        account?.owner.equals(BPF_LOADER_UPGRADEABLE_ID) &&
        address.toBase58() === getCreatedBuffer(chain.applied);
      // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for no account
      return isBuffer ? null : account;
    }) as typeof read;
  };

  it("closes the buffer of a failed deploy", async () => {
    const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
    hideBuffersOf(chain);
    const lost = getLostAnswer();
    kora.answerSendsWith(({ txBase64, number }) => {
      chain.apply(txBase64, PAYER);
      if (loaderVariantsOf(txBase64).includes(0)) throw lost;
      return `sig-${number}`;
    });

    await expect(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      )
    ).rejects.toBe(lost);

    expect(chain.variants.at(-1)).toBe(5);
    expect(lines).toEqual(["Closed the unfinished buffer."]);
  });

  it("takes no write for a deploy whose answer was lost", async () => {
    const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
    hideBuffersOf(chain);
    const lost = getLostAnswer();
    kora.answerSendsWith(({ txBase64, number }) => {
      if (isFinalTx(txBase64)) {
        chain.expireBlockhashes();
        throw lost;
      }
      chain.apply(txBase64, PAYER);
      return `sig-${number}`;
    });

    await expect(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      )
    ).rejects.toBe(lost);

    expect(lines).toEqual(["Closed the unfinished buffer."]);
  });
});

describe("client-v2-kora-deploy: Slow wallet approval", () => {
  it("asks the wallet again with a fresh blockhash and keeps the writes", async () => {
    const { chain, runWith, abort } = setup(Endpoint.DEVNET);
    const owner = Keypair.generate();
    let approvals = 0;
    const slowWallet = {
      publicKey: owner.publicKey,
      signTransaction: async (tx: Transaction) => {
        approvals += 1;
        // The first approval outlives the blockhash it was asked with
        if (approvals === 1) chain.expireBlockhashes();
        tx.partialSign(owner);
        return tx;
      },
    } as unknown as KoraWallet;
    const program = Keypair.generate();

    await runWith(slowWallet)(inputFor(abort.signal)(program, binary(2000)));

    expect(approvals).toBe(2);
    expect(chain.getProgramBinary(program.publicKey)).toEqual(binary(2000));
    expect(chain.variants).not.toContain(5);
  });
});

describe("client-v2-kora-deploy: Stopped while the wallet is asked again", () => {
  it("takes the stop again once the final deploy expired, and closes the buffer", async () => {
    const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
    const owner = Keypair.generate();
    let isLocked = false;
    const lockedAtApproval: boolean[] = [];
    kora.answerSendsWith(({ txBase64, number }) => {
      const signature = `sig-${number}`;
      if (isFinalTx(txBase64)) {
        // Sent and never landed: its blockhash runs out
        chain.send({ txBase64, payer: PAYER, signature });
        chain.expireBlockhashes();
      } else {
        chain.apply(txBase64, PAYER);
      }
      return signature;
    });
    const wallet = {
      publicKey: owner.publicKey,
      signTransaction: async (tx: Transaction) => {
        lockedAtApproval.push(isLocked);
        if (lockedAtApproval.length === 2) {
          setTimeout(() => abort.abort(), 1000);
          return await new Promise(() => undefined);
        }
        tx.partialSign(owner);
        return tx;
      },
    } as unknown as KoraWallet;
    const program = Keypair.generate();
    playClock();

    const ended = await endOf(
      runWith(wallet)({
        userId: USER_ID,
        programId: program.publicKey,
        programKeypair: program,
        bytes: binary(2000),
        signal: abort.signal,
        lockStop: () => {
          isLocked = true;
          return () => {
            isLocked = false;
          };
        },
      })
    );

    expect(lockedAtApproval).toEqual([false, false]);
    expect(ended).toEqual({ error: expect.any(StoppedError) });
    expect(chain.variants.at(-1)).toBe(5);
    expect(lines).toEqual(["Closed the unfinished buffer."]);
  });
});

describe("client-v2-kora-deploy: Final transaction that fails on devnet", () => {
  it("ends as a failure naming the transaction and closes the buffer", async () => {
    const { chain, kora, lines, runWith, abort } = setup(Endpoint.DEVNET);
    kora.answerSendsWith(({ txBase64, number }) => {
      const signature = `sig-${number}`;
      if (isFinalTx(txBase64)) {
        const err = { InstructionError: [1, "InvalidAccountData"] };
        chain.fail({ txBase64, payer: PAYER, signature, err });
      } else {
        chain.apply(txBase64, PAYER);
      }
      return signature;
    });
    const program = Keypair.generate();

    await expect(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(program, binary(2000))
      )
    ).rejects.toThrow(/^Transaction sig-\d+ failed: .*InvalidAccountData/);

    expect(chain.has(program.publicKey)).toBe(false);
    expect(lines).toEqual(["Closed the unfinished buffer."]);
  });
});

/** Every write is refused, so the run fails and closes; `answerClose` plays the closes */
const failingRun = (
  answerClose: (close: {
    land: () => void;
    number: number;
    buffers: ReturnType<typeof setup>["buffers"];
  }) => void
) => {
  const parts = setup(Endpoint.DEVNET);
  const refusal = new KoraRefusedError("rejected", {
    message: "The Kora paymaster refused the transaction: no",
    cause: undefined,
  });
  let closes = 0;
  let hasFailed = false;
  parts.kora.answerSendsWith(({ txBase64, number }) => {
    const tx = Transaction.from(Buffer.from(txBase64, "base64"));
    const land = () => parts.chain.apply(txBase64, PAYER);
    if (isWriteTx(tx)) {
      hasFailed = true;
      throw refusal;
    }
    if (isCloseTx(tx)) {
      closes += 1;
      answerClose({ land, number: closes, buffers: parts.buffers });
    } else {
      land();
    }
    return `sig-${number}`;
  });
  playClock();
  const run = endOf(
    parts.runWith(playgroundWallet(Keypair.generate()))(
      inputFor(parts.abort.signal)(Keypair.generate(), binary(2000))
    )
  );
  return {
    run,
    refusal,
    parts,
    hasFailed: () => hasFailed,
  };
};

describe("client-v2-kora-deploy: Close refused once", () => {
  it("closes the buffer again after a rate limit", async () => {
    const { run, refusal, parts } = failingRun(({ land, number }) => {
      if (number === 1) {
        throw new KoraRefusedError("rate-limit", {
          message: "busy",
          cause: undefined,
        });
      }
      land();
    });

    expect(await run).toEqual({ error: refusal });
    expect(parts.chain.variants).toEqual([0, 5]);
    expect(parts.lines).toEqual(["Closed the unfinished buffer."]);
  });

  it("takes a close whose answer was lost for closed once the buffer is gone", async () => {
    const { run, parts } = failingRun(({ land }) => {
      land();
      throw getLostAnswer();
    });

    await run;
    expect(parts.chain.variants).toEqual([0, 5]);
    expect(parts.lines).toEqual(["Closed the unfinished buffer."]);
  });
});

describe("client-v2-kora-deploy: Close rate-limited on an RPC that hides the buffer", () => {
  /** From now on the read-back RPC answers no account */
  const hideBuffers = (buffers: ReturnType<typeof setup>["buffers"]) =>
    // eslint-disable-next-line unicorn/no-null -- `getAccountInfo` answers `null` for no account
    vi.spyOn(buffers, "getAccountInfo").mockResolvedValue(null);

  it("sends a rate-limited close again until one lands", async () => {
    const { run, parts } = failingRun(({ land, number, buffers }) => {
      hideBuffers(buffers);
      if (number < 3) {
        throw new KoraRefusedError("rate-limit", {
          message: "busy",
          cause: undefined,
        });
      }
      land();
    });

    await run;

    expect(parts.chain.variants).toEqual([0, 5]);
    expect(parts.lines).toEqual(["Closed the unfinished buffer."]);
  });

  it("sends a close whose answer was lost again when the RPC never showed the buffer", async () => {
    const { run, parts } = failingRun(({ land, number }) => {
      if (number === 1) throw getLostAnswer();
      land();
    });
    hideBuffers(parts.buffers);

    await run;

    expect(parts.chain.variants).toEqual([0, 5]);
    expect(parts.lines).toEqual(["Closed the unfinished buffer."]);
  });
});

describe("client-v2-kora-deploy: Lost close found later", () => {
  it("takes the buffer for closed when the next close is refused because the first landed", async () => {
    const { run, parts } = failingRun(({ land, number, buffers }) => {
      if (number === 1) {
        land();
        // The next read fails, so the run cannot tell yet
        vi.spyOn(buffers, "getAccountInfo").mockRejectedValueOnce(
          new Error("503")
        );
        throw getLostAnswer();
      }
      throw new KoraRefusedError("rejected", {
        message: "no such buffer",
        cause: undefined,
      });
    });

    await run;

    expect(parts.lines).toEqual(["Closed the unfinished buffer."]);
    expect(parts.records.size).toBe(0);
  });
});

describe("client-v2-kora-deploy: RPC outage during the close", () => {
  it("sends the close once the blockhash can be read again", async () => {
    const {
      run,
      parts,
      hasFailed: hasWriteFailed,
    } = failingRun(({ land }) => land());
    const fetchBlockhash = parts.chain.connection.getLatestBlockhash;
    let failed = 0;
    vi.spyOn(parts.chain.connection, "getLatestBlockhash").mockImplementation(
      async () => {
        // The create stands: from now on it is the close that asks
        if (parts.chain.variants.includes(0) && hasWriteFailed()) {
          failed += 1;
          if (failed <= 2) throw new Error("fetch failed");
        }
        return await fetchBlockhash();
      }
    );

    await run;

    expect(failed).toBeGreaterThan(2);
    expect(parts.chain.variants).toEqual([0, 5]);
    expect(parts.lines).toEqual(["Closed the unfinished buffer."]);
  });

  it("takes a buffer it could not read for still held", async () => {
    const { run, parts } = failingRun(({ land, number, buffers }) => {
      if (number === 1) {
        vi.spyOn(buffers, "getAccountInfo").mockRejectedValue(
          new Error("fetch failed")
        );
        throw getLostAnswer();
      }
      land();
    });

    await run;

    expect(parts.chain.variants).toEqual([0, 5]);
    expect(parts.lines).toEqual(["Closed the unfinished buffer."]);
  });
});

describe("client-v2-kora-deploy: Reads that never answer", () => {
  it("ends a stopped deploy and closes the buffer while the program's rent is read", async () => {
    const { chain, lines, runWith, abort } = setup(Endpoint.DEVNET);
    const rent = chain.connection.getMinimumBalanceForRentExemption;
    chain.connection.getMinimumBalanceForRentExemption = ((length: number) => {
      if (length !== 36) return rent(length);
      setTimeout(() => abort.abort(), 1000);
      return new Promise(() => undefined);
    }) as typeof rent;
    playClock();

    const ended = await endOf(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      )
    );

    expect(ended).toEqual({ error: expect.any(StoppedError) });
    expect(lines).toEqual(["Closed the unfinished buffer."]);
  });

  it.each(["buffer", "deploy"])(
    "ends a stopped deploy at once while the blockhash of the %s step is read",
    async (step) => {
      const { chain, progress, runWith, abort } = setup(Endpoint.DEVNET);
      const fetchBlockhash = chain.connection.getLatestBlockhash;
      let stoppedAt: number | undefined;
      vi.spyOn(chain.connection, "getLatestBlockhash").mockImplementation(
        async () => {
          if (stoppedAt !== undefined || progress.at(-1)?.step !== step) {
            return await fetchBlockhash();
          }
          stoppedAt = Date.now();
          abort.abort();
          return await new Promise(() => undefined);
        }
      );
      playClock();

      const ended = await endOf(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(Keypair.generate(), binary(2000))
        )
      );

      expect(ended).toEqual({ error: expect.any(StoppedError) });
      // Well under the 30 s one read may take
      expect(Date.now() - (stoppedAt ?? 0)).toBeLessThan(5000);
      expect(chain.variants.filter((v) => v === 0).length).toBe(
        chain.variants.filter((v) => v === 5).length
      );
    }
  );

  it("ends the deploy when the program's state never comes", async () => {
    const { chain, kora, runWith, abort } = setup(Endpoint.DEVNET);
    chain.connection.getAccountInfo = (() =>
      new Promise(() => undefined)) as typeof chain.connection.getAccountInfo;
    playClock();

    const ended = await endOf(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(2000))
      )
    );

    expect(ended).toEqual({ error: expect.any(Error) });
    expect(kora.getSentUserIds()).toEqual([]);
  });
});

describe("client-v2-kora-deploy: Tab closed during a deploy", () => {
  it("has the buffer on record, with the paymaster for its authority, when the create leaves", async () => {
    const { chain, kora, records, runWith, abort } = setup(Endpoint.DEVNET);
    let recordedAtCreate: unknown;
    kora.answerSendsWith(({ txBase64, number }) => {
      if (loaderVariantsOf(txBase64).includes(0)) {
        recordedAtCreate = Array.from(records);
      }
      chain.apply(txBase64, PAYER);
      return `sig-${number}`;
    });

    await runWith(playgroundWallet(Keypair.generate()))(
      inputFor(abort.signal)(Keypair.generate(), binary(100))
    );

    expect(recordedAtCreate).toEqual([
      [getCreatedBuffer(chain.applied), PAYER.toBase58()],
    ]);
  });
});

describe("client-v2-kora-deploy: Record of a settled buffer", () => {
  it("is removed once the deploy took the buffer", async () => {
    const { records, runWith, abort } = setup(Endpoint.DEVNET);

    await runWith(playgroundWallet(Keypair.generate()))(
      inputFor(abort.signal)(Keypair.generate(), binary(100))
    );

    expect(records.size).toBe(0);
  });

  it("is removed once the buffer is closed", async () => {
    const { run, parts } = failingRun(({ land }) => land());

    await run;

    expect(parts.lines).toEqual(["Closed the unfinished buffer."]);
    expect(parts.records.size).toBe(0);
  });

  it("is removed when the deployer refuses the create", async () => {
    const { kora, records, runWith, abort } = setup(Endpoint.DEVNET);
    const refusal = new KoraRefusedError("usage-limit", {
      message: "limit",
      cause: undefined,
    });
    kora.answerSendsWith(() => {
      throw refusal;
    });

    await expect(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(100))
      )
    ).rejects.toBe(refusal);

    expect(records.size).toBe(0);
  });

  it("stays when the close is refused", async () => {
    const { run, parts } = failingRun(() => {
      throw new KoraRefusedError("rejected", {
        message: "no",
        cause: undefined,
      });
    });

    await run;

    expect(Array.from(parts.records.keys())).toEqual([
      getCreatedBuffer(parts.chain.applied),
    ]);
  });

  it("stays while the final deploy may still take the buffer", async () => {
    const { chain, kora, records, runWith, abort } = setup(Endpoint.DEVNET);
    kora.answerSendsWith(({ txBase64, number }) => {
      const signature = `sig-${number}`;
      if (isFinalTx(txBase64)) {
        chain.send({ txBase64, payer: PAYER, signature });
      } else {
        chain.apply(txBase64, PAYER);
      }
      return signature;
    });
    playClock();

    const ended = await endOf(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(100))
      )
    );

    expect(ended).toEqual({ error: expect.any(KoraUnconfirmedError) });
    expect(Array.from(records.keys())).toEqual([
      getCreatedBuffer(chain.applied),
    ]);
  });
});

describe("client-v2-kora-deploy: Browser storage that never answers", () => {
  const never = () => new Promise<void>(() => undefined);

  it.each(["record", "forget"] as const)(
    "deploys and ends when the %s of the buffer hangs",
    async (call) => {
      const { chain, openBuffers, runWith, abort } = setup(Endpoint.DEVNET);
      vi.spyOn(openBuffers, call).mockImplementation(never);
      const program = Keypair.generate();
      playClock();

      const ended = await endOf(
        runWith(playgroundWallet(Keypair.generate()))(
          inputFor(abort.signal)(program, binary(100))
        )
      );

      expect(ended).toEqual({
        value: expect.objectContaining({ path: "kora" }),
      });
      expect(chain.getProgramBinary(program.publicKey)).toEqual(binary(100));
    }
  );

  it("sends no create when stopped while the record hangs", async () => {
    const { kora, openBuffers, runWith, abort } = setup(Endpoint.DEVNET);
    let stoppedAt = 0;
    vi.spyOn(openBuffers, "record").mockImplementation(() => {
      setTimeout(() => {
        stoppedAt = Date.now();
        abort.abort();
      }, 1000);
      return never();
    });
    vi.spyOn(openBuffers, "forget").mockImplementation(never);
    playClock();

    const ended = await endOf(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(100))
      )
    );

    expect(ended).toEqual({ error: expect.any(StoppedError) });
    expect(Date.now() - stoppedAt).toBeLessThan(10_000);
    expect(kora.getSentUserIds()).toEqual([]);
  });

  it("removes a record that lands after the deploy ended", async () => {
    const { openBuffers, records, runWith, abort } = setup(Endpoint.DEVNET);
    const { record } = openBuffers;
    const wasRecorded = vi.fn();
    vi.spyOn(openBuffers, "record").mockImplementation(async (buffer) => {
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      await record(buffer);
      wasRecorded(records.size);
    });
    playClock();

    await endOf(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(100))
      )
    );
    expect(wasRecorded).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(wasRecorded).toHaveBeenCalledExactlyOnceWith(1);
    expect(records.size).toBe(0);
  });
});

describe("A custom RPC whose network can be read", () => {
  /** The custom RPC answers its genesis read; web3 keeps the `fetch` it loaded with, so the call is played */
  const answerGenesis = (hash: string) =>
    vi.spyOn(Connection.prototype, "getGenesisHash").mockResolvedValue(hash);

  it("deploys on one that serves devnet", async () => {
    answerGenesis(GENESIS_HASHES.devnet);
    const { chain, runWith, abort } = setup("https://rpc.custom.test");
    const program = Keypair.generate();

    await runWith(playgroundWallet(Keypair.generate()))(
      inputFor(abort.signal)(program, binary(100))
    );

    expect(chain.has(program.publicKey)).toBe(true);
  });

  it("refuses one that serves mainnet, sending nothing", async () => {
    answerGenesis(GENESIS_HASHES.mainnet);
    const { kora, runWith, abort } = setup("https://rpc.custom.test");

    await expect(
      runWith(playgroundWallet(Keypair.generate()))(
        inputFor(abort.signal)(Keypair.generate(), binary(100))
      )
    ).rejects.toThrow("Kora deploys run on devnet only.");
    expect(kora.requests).toEqual([]);
  });
});
