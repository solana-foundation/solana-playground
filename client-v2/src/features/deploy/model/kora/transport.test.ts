import { afterEach, describe, expect, it, vi } from "vitest";

import {
  KoraRefusedError,
  RATE_LIMIT_SENTENCE,
  transportFor,
  UNREACHABLE_SENTENCE,
  USAGE_LIMIT_SENTENCE,
} from "./transport";

const PAYER = "FEvT5nka9qBSXryv65P8ScjvGtfLUE7LgPu1rzuJ38h8";

const jsonWith = (status: number) => (body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const json = jsonWith(200);

const rpcError = (code: number, message: string) =>
  json({
    jsonrpc: "2.0",
    id: 1,
    error: { code, message, data: { error_type: "Whatever" } },
  });

const refusalOf = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (e) {
    if (e instanceof KoraRefusedError) return e;
    throw e;
  }
  throw new Error("expected a KoraRefusedError");
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("features/deploy/model/kora/transport", () => {
  it("asks getPayerSigner and reads signer_address", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(json({ result: { signer_address: PAYER } }));

    const payer = await transportFor("https://k.test").getPayer();

    expect(payer.toBase58()).toBe(PAYER);
    const init = fetchSpy.mock.calls[0]?.[1];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "getPayerSigner",
      params: [],
    });
  });

  it("sends the transaction and the user id, and answers the signature", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(json({ result: { signature: "5igSig" } }));

    const signature = await transportFor("https://k.test").signAndSend(
      "dHg=",
      "user-1"
    );

    expect(signature).toBe("5igSig");
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "signAndSendTransaction",
      params: { transaction: "dHg=", user_id: "user-1" },
    });
  });

  it("maps the usage-limit code to its sentence", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      rpcError(-32031, "Usage limit exceeded: 4 of 3")
    );

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.kind).toBe("usage-limit");
    expect(refusal.message).toBe(
      "The Kora paymaster's limit for your account is reached. Try again later, or deploy with your own SOL."
    );
    expect(refusal.cause).toMatchObject({ code: -32031 });
  });

  it.each([
    ["the rate-limit code", () => rpcError(-32030, "Rate limit exceeded")],
    ["an HTTP 429 without a JSON-RPC body", () => jsonWith(429)({})],
    [
      "an HTTP 429 with a page",
      () => new Response("slow down", { status: 429 }),
    ],
  ])("maps %s to a rate limit, not the usage limit", async (_title, answer) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(answer());

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.kind).toBe("rate-limit");
    expect(refusal.message).toBe(RATE_LIMIT_SENTENCE);
    expect(refusal.message).not.toBe(USAGE_LIMIT_SENTENCE);
  });

  it.each([-32090, -32093])(
    "maps the deployer's own failure %s to no answer, since the transaction may have left",
    async (code) => {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        rpcError(code, "error sending request for url")
      );

      const refusal = await refusalOf(() =>
        transportFor("https://k.test").signAndSend("dHg=", "user-1")
      );

      expect(refusal.kind).toBe("unreachable");
      expect(refusal.message).toBe(UNREACHABLE_SENTENCE);
    }
  );

  it("keeps the reason of a transaction that failed on chain, which sending again cannot change", async () => {
    const reason =
      "RPC response error: Error processing Instruction 0: custom program error: 0x1";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(rpcError(-32093, reason));

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.kind).toBe("rejected");
    expect(refusal.message).toBe(
      `The Kora paymaster refused the transaction: ${reason}`
    );
  });

  it("keeps the HTTP status of an answer with no result", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("bad", { status: 502 })
    );

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.kind).toBe("unreachable");
    expect(refusal.cause).toMatchObject({ status: 502 });
  });

  it.each([
    ["a gateway error page", () => new Response("bad", { status: 502 })],
    ["an answer with no result", () => json({ jsonrpc: "2.0", id: 1 })],
    ["a result with no signature", () => json({ result: {} })],
  ])("maps %s to the no-answer sentence", async (_title, answer) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(answer());

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.kind).toBe("unreachable");
    expect(refusal.message).toBe(UNREACHABLE_SENTENCE);
  });

  it("refuses a payer address that is not a public key", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      json({ result: { signer_address: "not a key" } })
    );

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").getPayer()
    );

    expect(refusal.kind).toBe("unreachable");
  });

  it("maps a failed request for the payer to the no-answer sentence", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("down"));

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").getPayer()
    );

    expect(refusal.message).toBe(UNREACHABLE_SENTENCE);
  });

  it("keeps a failed request as the cause of the no-answer refusal", async () => {
    const failure = new TypeError("Failed to fetch");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(failure);

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.kind).toBe("unreachable");
    expect(refusal.cause).toBe(failure);
  });

  it("maps a JSON-RPC error to a rejected refusal carrying its message", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      rpcError(-32000, "Invalid transaction")
    );

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.kind).toBe("rejected");
  });

  it("reads a refusal the deployer sends with a non-200 status", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonWith(400)({
        error: { code: -32000, message: "Invalid transaction: nope" },
      })
    );

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.message).toBe(
      "The Kora paymaster refused the transaction: Invalid transaction: nope"
    );
  });

  it("logs the deployer's error data, which the sentence leaves out", async () => {
    const logger = await import("@/shared/lib/logger");
    const logged = logger.memoryProvider();
    logger.initLogger({ providers: [logged] });
    const data = {
      error_type: "InvalidTransaction",
      logs: ["Program BPFLoaderUpgradeab1e11111111111111111111111 failed"],
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32000, message: "Invalid transaction", data },
      })
    );

    try {
      await refusalOf(() =>
        transportFor("https://k.test").signAndSend("dHg=", "user-1")
      );
    } finally {
      logger.resetLogger();
    }

    expect(logged.entries).toContainEqual(
      expect.objectContaining({
        message: "the Kora deployer refused the call",
        context: expect.objectContaining({
          method: "signAndSendTransaction",
          code: -32000,
          data,
        }),
      })
    );
  });
});
