// @vitest-environment node -- web3's keys reject jsdom's Uint8Array
// A file of its own: the flow pulls in the legacy `@/utils` barrel, which this test replaces
import { Keypair, Transaction } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Endpoint } from "@/entities/cluster";
import {
  initTelemetry,
  memoryProvider,
  resetTelemetry,
} from "@/shared/lib/telemetry";
import { StoppedError } from "@/utils/stopped";

import { fakeChainFor } from "./__fixtures__/fake-chain";
import { fakeKoraFor } from "./__fixtures__/fake-transport";
import { KoraUnconfirmedError } from "./confirm";
import {
  QUOTA_UNAVAILABLE_SENTENCE,
  runKoraDeployWithQuotaWith,
} from "./quota";
import {
  KoraQuotaRefusedError,
  OVER_ALLOWANCE_SENTENCE,
  SIGNED_OUT_SENTENCE,
} from "./quota-refused";
import type { KoraWallet } from "./send";
import { KoraRefusedError } from "./transport";

vi.mock("@/utils", () => import("./__fixtures__/mock-utils"));

const payerKeypair = Keypair.generate();
const PAYER = payerKeypair.publicKey;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const GRANT = {
  grant: "grant-token",
  userId: "opaque-user-id",
  tier: "newcomer",
};

/** The route's answers, by action; every call is recorded */
const routeAnswers = (answers: {
  reserve: () => Response;
  settle?: () => Response;
}) => {
  const calls: Array<Record<string, unknown>> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    expect(String(url)).toBe("/api/deploy-quota");
    expect(init?.credentials).toBe("same-origin");
    const body = JSON.parse(String(init?.body));
    calls.push(body);
    if (body.action === "reserve") return answers.reserve();
    return answers.settle?.() ?? new Response(undefined, { status: 204 });
  });
  return calls;
};

const setup = () => {
  const chain = fakeChainFor(Endpoint.DEVNET);
  const kora = fakeKoraFor(PAYER);
  kora.answerSendsWith(({ txBase64, number }) => {
    chain.apply(txBase64, PAYER);
    return `sig-${number}`;
  });
  const owner = Keypair.generate();
  const wallet = {
    publicKey: owner.publicKey,
    signTransaction: async (tx: Transaction) => {
      tx.partialSign(owner);
      return tx;
    },
  } as unknown as KoraWallet;
  const run = runKoraDeployWithQuotaWith({
    transport: kora.transport,
    connection: chain.connection,
    bufferConnection: chain.connection,
    wallet,
    onLine: () => {},
    onProgress: () => {},
    openBuffers: { record: async () => {}, forget: async () => {} },
  });
  const input = (bytes: Uint8Array, program: Keypair) => ({
    programId: program.publicKey,
    programKeypair: program,
    bytes,
    signal: new AbortController().signal,
    lockStop: () => () => undefined,
  });
  return { chain, kora, run, input, owner };
};

let sent: ReturnType<typeof memoryProvider>;

beforeEach(() => {
  sent = memoryProvider();
  initTelemetry({ providers: [sent] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetTelemetry();
});

describe("A Kora deploy needs a grant first", () => {
  describe("client-v2-kora-deploy: Signed out at the grant", () => {
    it("ends with the sign-in sentence and sends nothing to the deployer", async () => {
      const calls = routeAnswers({
        reserve: () => json(401, { error: "signed_out" }),
      });
      const { kora, run, input } = setup();

      const refusal = await run(
        input(new Uint8Array(500), Keypair.generate())
      ).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(KoraQuotaRefusedError);
      expect((refusal as Error).message).toBe(
        "Sign in with GitHub to deploy free with Kora."
      );
      expect(SIGNED_OUT_SENTENCE).toBe((refusal as Error).message);
      expect(kora.requests).toEqual([]);
      expect(calls.map((c) => c.action)).toEqual(["reserve"]);
      expect(sent.events).toEqual([
        expect.objectContaining({
          name: "deploy_quota_refused",
          params: { reason: "signed_out", tier: "unknown" },
        }),
      ]);
    });
  });

  describe("client-v2-kora-deploy: Over the allowance", () => {
    it("ends with the allowance sentence and sends nothing to the deployer", async () => {
      routeAnswers({
        reserve: () =>
          json(429, {
            error: "over_allowance",
            tier: "established",
            maxLamports: 5,
          }),
      });
      const { kora, run, input } = setup();

      const refusal = await run(
        input(new Uint8Array(500), Keypair.generate())
      ).catch((e: unknown) => e);

      expect(refusal).toBeInstanceOf(KoraQuotaRefusedError);
      expect((refusal as Error).message).toBe(
        "This deploy is larger than your free allowance. Deploy with your own SOL instead."
      );
      expect(OVER_ALLOWANCE_SENTENCE).toBe((refusal as Error).message);
      expect(kora.requests).toEqual([]);
      expect(sent.events).toEqual([
        expect.objectContaining({
          name: "deploy_quota_refused",
          params: { reason: "over_allowance", tier: "established" },
        }),
      ]);
      // Neither the tier nor an amount leaves with the event but the tier's name
      expect(JSON.stringify(sent.events)).not.toContain("maxLamports");
    });
  });
});

describe("features/deploy/model/kora/quota", () => {
  it("reserves the buffer, program data and program rent for a first deploy, then settles what stays spent", async () => {
    // The fake chain prices rent at 10 lamports a byte
    const calls = routeAnswers({ reserve: () => json(200, GRANT) });
    const { kora, run, input } = setup();

    const result = await run(input(new Uint8Array(2000), Keypair.generate()));

    expect(result.cost).toBe(0);
    expect(calls).toEqual([
      // buffer 2037 + program data 2045 + program 36 bytes
      { action: "reserve", lamports: 41_180, upgrade: false },
      // program data and program account: the buffer's rent comes back
      {
        action: "settle",
        grant: "grant-token",
        lamports: 20_810,
        outcome: "succeeded",
      },
    ]);
    expect(new Set(kora.getSentUserIds())).toEqual(new Set(["opaque-user-id"]));
  });

  it("reserves the buffer for an upgrade that outgrew the program data, and keeps the rent it grew by", async () => {
    const calls = routeAnswers({ reserve: () => json(200, GRANT) });
    const { chain, run, input, owner } = setup();
    const program = Keypair.generate();
    chain.seedDeployed({
      program: program.publicKey,
      authority: PAYER,
      owner: owner.publicKey,
      payer: PAYER,
      programDataLen: 45 + 1000,
    });

    await run(input(new Uint8Array(1000 + 20_000), program));

    // buffer 21037 bytes; the program data grows from 1045 to 21045 bytes
    expect(calls[0]).toEqual({
      action: "reserve",
      lamports: 210_370,
      upgrade: true,
    });
    expect(calls[1]).toMatchObject({
      lamports: 210_450 - 10_450,
      outcome: "succeeded",
    });
  });

  it("settles a failed run with nothing spent and rethrows its error", async () => {
    const calls = routeAnswers({ reserve: () => json(200, GRANT) });
    const { kora, run, input } = setup();
    const refusal = new KoraRefusedError("rejected", {
      message: "paymaster refused",
      cause: undefined,
    });
    kora.answerSendsWith(() => {
      throw refusal;
    });

    await expect(
      run(input(new Uint8Array(500), Keypair.generate()))
    ).rejects.toThrow("paymaster refused");

    expect(calls.at(-1)).toEqual({
      action: "settle",
      grant: "grant-token",
      lamports: 0,
      outcome: "failed",
    });
  });

  it("settles a deploy devnet did not confirm as if it landed", async () => {
    const calls = routeAnswers({ reserve: () => json(200, GRANT) });
    const { chain, kora, run, input } = setup();
    kora.answerSendsWith(({ txBase64, number }) => {
      const isFinal = Transaction.from(
        Buffer.from(txBase64, "base64")
      ).instructions.some((ix) => ix.data[0] === 2 && ix.data.length === 12);
      const signature = `sig-${number}`;
      if (isFinal) chain.send({ txBase64, payer: PAYER, signature });
      else chain.apply(txBase64, PAYER);
      return signature;
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });

    const ended = run(input(new Uint8Array(2000), Keypair.generate())).catch(
      (e: unknown) => e
    );
    for (let second = 0; second < 200; second++) {
      await vi.advanceTimersByTimeAsync(1000);
    }

    expect(await ended).toBeInstanceOf(KoraUnconfirmedError);
    expect(calls.at(-1)).toEqual({
      action: "settle",
      grant: "grant-token",
      lamports: 20_810,
      outcome: "succeeded",
    });
  });

  it("ends a stopped deploy whose rent is never read, asking the route nothing", async () => {
    const calls = routeAnswers({ reserve: () => json(200, GRANT) });
    const { chain, run } = setup();
    chain.connection.getMinimumBalanceForRentExemption = () =>
      new Promise(() => undefined);
    const abort = new AbortController();
    const program = Keypair.generate();
    let ended: unknown;
    void run({
      programId: program.publicKey,
      programKeypair: program,
      bytes: new Uint8Array(500),
      signal: abort.signal,
      lockStop: () => () => undefined,
    }).catch((e: unknown) => (ended = e));
    await new Promise((resolve) => setTimeout(resolve, 20));
    abort.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(ended).toBeInstanceOf(StoppedError);
    expect(calls).toEqual([]);
  });

  it("logs a settle that fails and still returns the run's result", async () => {
    routeAnswers({
      reserve: () => json(200, GRANT),
      settle: () => json(404, { error: "unknown_grant" }),
    });
    const { run, input } = setup();

    const result = await run(input(new Uint8Array(500), Keypair.generate()));

    expect(result.upgraded).toBe(false);
  });

  it("ends with a sentence of its own when the route does not answer", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    const { kora, run, input } = setup();

    await expect(
      run(input(new Uint8Array(500), Keypair.generate()))
    ).rejects.toThrow(QUOTA_UNAVAILABLE_SENTENCE);
    expect(kora.requests).toEqual([]);
    expect(sent.events).toEqual([]);
  });

  it("ends with the same sentence for a route answer it does not know", async () => {
    routeAnswers({ reserve: () => json(500, { error: "boom" }) });
    const { kora, run, input } = setup();

    await expect(
      run(input(new Uint8Array(500), Keypair.generate()))
    ).rejects.toThrow(QUOTA_UNAVAILABLE_SENTENCE);
    expect(kora.requests).toEqual([]);
  });

  it("refuses a closed program before asking the route", async () => {
    const calls = routeAnswers({ reserve: () => json(200, GRANT) });
    const { chain, run, input } = setup();
    const program = Keypair.generate();
    chain.seedClosed(program.publicKey);

    await expect(run(input(new Uint8Array(500), program))).rejects.toThrow(
      "This program was closed"
    );
    expect(calls).toEqual([]);
  });
});
