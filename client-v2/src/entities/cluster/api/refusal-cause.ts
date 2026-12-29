import type { ConnectionConfig } from "@solana/web3.js";

import { createLogger } from "@/shared/lib/logger";

type RpcFetch = NonNullable<ConnectionConfig["fetch"]>;

const log = createLogger("cluster:refusal-cause");

/** The `data.err` of a send refused for a blockhash the RPC does not know */
const CAUSE = "BlockhashNotFound";

/**
 * What a validator puts in `message` for {@link CAUSE}: `PgTx.send`, the sandbox's RPC relay and the tutorials'
 * `isRetriedSend` look for it
 */
export const BLOCKHASH_NOT_FOUND = "Blockhash not found";

const isSend = (body: unknown) =>
  typeof body === "string" && /"method"\s*:\s*"sendTransaction"/.test(body);

/** `body` with the cause added to its error's message, or `undefined` when there is none to add */
const withCause = (body: string): string | undefined => {
  let answer: {
    error?: { message?: unknown; data?: { err?: unknown } | null };
  } | null;
  try {
    answer = JSON.parse(body);
  } catch {
    // Not JSON: web3.js reports the answer itself. The parser's message quotes the body, so it stays out of the log
    log.debug("The answer to a send is not JSON; passed on as is");
    return undefined;
  }
  const error = answer?.error;
  if (error?.data?.err !== CAUSE || typeof error.message !== "string") {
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
