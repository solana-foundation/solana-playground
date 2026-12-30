import {
  getSolanaErrorFromJsonRpcError,
  isSolanaError,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND,
} from "@solana/kit";
import type { ConnectionConfig } from "@solana/web3.js";

import { createLogger } from "@/shared/lib/logger";

type RpcFetch = NonNullable<ConnectionConfig["fetch"]>;

const log = createLogger("cluster:refusal-cause");

/**
 * What a validator puts in `message` for a send refused for a blockhash it does not know: `PgTx.send` and the
 * tutorials' `isRetriedSend` look for it
 */
export const BLOCKHASH_NOT_FOUND = "Blockhash not found";

/** `body` parsed, or `undefined` when it is not JSON. The parser's message quotes the body, so it stays out of the log */
const parseJson = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    log.debug("A body of an RPC call is not JSON; passed on as is");
    return undefined;
  }
};

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

/** The `method` of a parsed JSON-RPC request */
const methodOf = (request: unknown): unknown =>
  isObject(request) && "method" in request ? request.method : undefined;

/** The `error` of a parsed JSON-RPC answer */
const errorOf = (answer: unknown): unknown =>
  isObject(answer) && "error" in answer ? answer.error : undefined;

const isSend = (body: unknown) =>
  typeof body === "string" && methodOf(parseJson(body)) === "sendTransaction";

/** The JSON-RPC error `body` holds, or `undefined` when it holds none */
export const rpcErrorOf = (body: string): unknown => errorOf(parseJson(body));

/** Whether `error`, a JSON-RPC error, refuses a send for a blockhash the RPC does not know */
const isBlockhashRefusal = (error: unknown): boolean => {
  try {
    const refusal = getSolanaErrorFromJsonRpcError(error);
    return (
      isSolanaError(
        refusal,
        SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE
      ) &&
      isSolanaError(
        refusal.cause,
        SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND
      )
    );
  } catch {
    // Kit throws on an error it cannot read, such as a preflight failure without `data`: web3.js reports that one itself
    log.debug("The error a send was answered with is not one Kit reads");
    return false;
  }
};

/** Whether `body`, the answer to a send, refuses it for a blockhash the RPC does not know */
export const isBlockhashUnknown = (body: string): boolean =>
  isBlockhashRefusal(rpcErrorOf(body));

/** `body` with the cause added to its error's message, or `undefined` when there is none to add */
const withCause = (body: string): string | undefined => {
  const answer = parseJson(body);
  const error = errorOf(answer);
  if (!isObject(answer) || !isObject(error) || !isBlockhashRefusal(error)) {
    return undefined;
  }
  if (!("message" in error) || typeof error.message !== "string") {
    return undefined;
  }
  if (error.message.includes(BLOCKHASH_NOT_FOUND)) return undefined;
  return JSON.stringify({
    ...answer,
    error: { ...error, message: `${error.message}: ${BLOCKHASH_NOT_FOUND}` },
  });
};

/**
 * `fetch` for a web3.js connection, on which a send refused for its blockhash says so. Some RPCs name that cause only
 * in `data.err`, which web3.js drops: its error carries the answer's `message` and `data.logs` alone.
 */
export const fetchNamingCauseWith =
  (fetch: RpcFetch): RpcFetch =>
  async (input, init) => {
    const response = await fetch(input, init);
    if (!isSend(init?.body)) return response;
    const named = withCause(await response.clone().text());
    if (named === undefined) return response;
    return new Response(named, {
      status: response.status,
      statusText: response.statusText,
    });
  };

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("entities/cluster/api/refusal-cause", () => {
    const RPC = "https://rpc.test";
    const refusal = (message: string, err: unknown) =>
      JSON.stringify({ error: { code: -32002, message, data: { err } } });
    /** The body a connection reads after `method` was answered with `body` */
    const read = async (method: string, body: string) => {
      const answered = await fetchNamingCauseWith(
        async () => new Response(body)
      )(RPC, { method: "POST", body: JSON.stringify({ method }) });
      return answered.text();
    };

    it("adds the cause named in data.err to the message of a refused send", async () => {
      expect(
        await read("sendTransaction", refusal("Failed", "BlockhashNotFound"))
      ).toBe(refusal("Failed: Blockhash not found", "BlockhashNotFound"));
    });

    it("keeps the answer's status", async () => {
      const answered = await fetchNamingCauseWith(
        async () =>
          new Response(refusal("Failed", "BlockhashNotFound"), { status: 400 })
      )(RPC, { method: "POST", body: '{"method":"sendTransaction"}' });

      expect(answered.status).toBe(400);
      expect(await answered.text()).toContain("Failed: Blockhash not found");
    });

    it.each([
      {
        label: "a message that already names the cause",
        method: "sendTransaction",
        body: refusal("Failed: Blockhash not found", "BlockhashNotFound"),
      },
      {
        label: "another cause",
        method: "sendTransaction",
        body: refusal("Failed", { InstructionError: [0, { Custom: 1 }] }),
      },
      {
        label: "a preflight failure without data",
        method: "sendTransaction",
        body: '{"error":{"code":-32002,"message":"Failed"}}',
      },
      {
        label: "an error that is not the cluster's, such as a rate limit",
        method: "sendTransaction",
        body: '{"error":{"code":429,"message":"Too many requests"}}',
      },
      {
        label: "a sent signature",
        method: "sendTransaction",
        body: '{"result":"5ig"}',
      },
      {
        label: "an answer that is not JSON",
        method: "sendTransaction",
        body: "<html>",
      },
      {
        label: "the answer to another method",
        method: "simulateTransaction",
        body: refusal("Failed", "BlockhashNotFound"),
      },
    ])("passes $label on as it came", async ({ method, body }) => {
      expect(await read(method, body)).toBe(body);
    });
  });
}
