import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getBuildTransport,
  KoraRefusedError,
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

describe("client-v2-kora-deploy: Deployer address from the build", () => {
  it("sends every request to the configured address", async () => {
    vi.stubEnv("REACT_APP_KORA_URL", "https://deployer.example.test");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_url, init) => {
        const method = JSON.parse(String(init?.body)).method;
        return method === "getPayerSigner"
          ? json({ result: { signer_address: PAYER } })
          : json({ result: { signature: "sig" } });
      });

    const transport = getBuildTransport();
    await transport.getPayer();
    await transport.signAndSend("dHg=", "user-1");
    await transport.signAndSend("dHg=", "user-1");

    expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([
      "https://deployer.example.test",
      "https://deployer.example.test",
      "https://deployer.example.test",
    ]);
  });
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
  ])("maps %s to the usage-limit sentence", async (_title, answer) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(answer());

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.message).toBe(USAGE_LIMIT_SENTENCE);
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
});

describe("client-v2-kora-deploy: Deployer unreachable", () => {
  it("ends with the no-answer sentence and keeps the failure as the cause", async () => {
    const failure = new TypeError("Failed to fetch");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(failure);

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.kind).toBe("unreachable");
    expect(refusal.message).toBe(
      "The Kora paymaster did not answer. Try again, or deploy with your own SOL."
    );
    expect(refusal.cause).toBe(failure);
  });

  it("does the same when asking for the payer", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("down"));

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").getPayer()
    );

    expect(refusal.message).toBe(UNREACHABLE_SENTENCE);
  });
});

describe("client-v2-kora-deploy: Rejected transaction", () => {
  it("ends with the deployer's message in the sentence", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      rpcError(-32000, "Invalid transaction")
    );

    const refusal = await refusalOf(() =>
      transportFor("https://k.test").signAndSend("dHg=", "user-1")
    );

    expect(refusal.kind).toBe("rejected");
    expect(refusal.message).toBe(
      "The Kora paymaster refused the transaction: Invalid transaction"
    );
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
