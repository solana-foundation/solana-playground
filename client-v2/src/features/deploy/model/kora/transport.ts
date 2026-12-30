import { PublicKey } from "@solana/web3.js";

import { createLogger } from "@/shared/lib/logger";

import { getKoraConfig } from "./config";

const log = createLogger("deploy:kora");

/** How long one request to the deployer may take; `kora-deploy` waits as long */
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * The deployer's two calls. The browser posts them to the Kora node, which is
 * public by the Solana Foundation's decision; the interface lets tests pass a
 * fake.
 */
export interface KoraTransport {
  /** The paymaster's address: the fee payer, and the authority of what a deploy creates */
  getPayer(): Promise<PublicKey>;
  /**
   * Hand the deployer a transaction with the payer's signature slot empty; it
   * signs, sends and answers the signature. `userId` names who the usage is
   * counted for.
   */
  signAndSend(txBase64: string, userId: string): Promise<string>;
}

/**
 * What the deployer's answer or silence meant. A `rate-limit` passes: the
 * writer slows down and sends again. The others end the deploy, except
 * `unreachable`, which the writer also sends again: the deployer did not
 * answer, or failed itself, and may have sent the transaction before.
 */
export type KoraRefusalKind =
  | "usage-limit"
  | "rate-limit"
  | "rejected"
  | "unreachable";

/**
 * A call the deployer refused or did not answer. `message` is the sentence a
 * deploy ends with; `cause` is the answer or failure it came from.
 */
export class KoraRefusedError extends Error {
  override name = "KoraRefusedError";

  constructor(
    readonly kind: KoraRefusalKind,
    sentence: { message: string; cause: unknown }
  ) {
    super(sentence.message, { cause: sentence.cause });
  }
}

export const USAGE_LIMIT_SENTENCE =
  "The Kora paymaster's limit for your account is reached. Try again later, or deploy with your own SOL.";

export const RATE_LIMIT_SENTENCE =
  "The Kora paymaster is busy. Try again in a minute, or deploy with your own SOL.";

export const UNREACHABLE_SENTENCE =
  "The Kora paymaster did not answer. Try again, or deploy with your own SOL.";

/** The sentence for a transaction the deployer rejected with `message` */
export const getRejectedSentence = (message: string) =>
  `The Kora paymaster refused the transaction: ${message}`;

/** The deployer's JSON-RPC codes for a rate limit and a usage limit (`KoraErrorCode` in kora's `crates/lib/src/error.rs`) */
const RATE_LIMIT_CODE = -32030;
const USAGE_LIMIT_CODE = -32031;

/**
 * The codes of the deployer's own failures: an internal error, and its RPC's.
 * It may have sent the transaction before it failed, so they mean what a lost
 * answer means.
 */
const FAILURE_CODES: readonly unknown[] = [-32090, -32093];

/** An RPC failure that carries the program's own error: sending again changes nothing */
const PROGRAM_ERROR = /error processing instruction|custom program error/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const getRateLimited = (cause: unknown) =>
  new KoraRefusedError("rate-limit", { message: RATE_LIMIT_SENTENCE, cause });

const getUnreachable = (cause: unknown) =>
  new KoraRefusedError("unreachable", {
    message: UNREACHABLE_SENTENCE,
    cause,
  });

/** The refusal for a JSON-RPC `error` member */
const getRefusalOfAnswer = (error: Record<string, unknown>) => {
  if (error.code === USAGE_LIMIT_CODE) {
    return new KoraRefusedError("usage-limit", {
      message: USAGE_LIMIT_SENTENCE,
      cause: error,
    });
  }
  if (error.code === RATE_LIMIT_CODE) return getRateLimited(error);
  const message = typeof error.message === "string" ? error.message : "";
  if (FAILURE_CODES.includes(error.code) && !PROGRAM_ERROR.test(message)) {
    return getUnreachable(error);
  }
  return new KoraRefusedError("rejected", {
    message: getRejectedSentence(message || "no reason given"),
    cause: error,
  });
};

/** The `result` of the JSON-RPC answer, or a {@link KoraRefusedError} */
const callWith =
  (url: string) =>
  async (body: { method: string; params: unknown }): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      log.info("the Kora deployer did not answer", {
        context: { method: body.method, error: String(e) },
      });
      throw getUnreachable(e);
    }

    let answer: unknown;
    try {
      answer = await response.json();
    } catch (e) {
      // A gateway's page, or an empty body: the node itself said nothing
      const status = response.status;
      log.warn("the Kora deployer answered no JSON", {
        context: { method: body.method, status, error: String(e) },
      });
      if (status === 429) throw getRateLimited({ status, error: e });
      throw getUnreachable({ status, error: e });
    }

    if (isRecord(answer) && isRecord(answer.error)) {
      // The sentence keeps only `message`; `data` can carry the simulation's
      // logs, which say why the loader refused
      log.info("the Kora deployer refused the call", {
        context: {
          method: body.method,
          code: answer.error.code,
          message: answer.error.message,
          data: answer.error.data,
        },
      });
      throw getRefusalOfAnswer(answer.error);
    }
    if (response.status === 429) {
      throw getRateLimited({ status: response.status, answer });
    }
    if (!response.ok || !isRecord(answer) || !("result" in answer)) {
      log.warn("the Kora deployer answered no result", {
        context: { method: body.method, status: response.status, answer },
      });
      throw getUnreachable({ status: response.status, answer });
    }
    return answer.result;
  };

/** The transport that posts JSON-RPC to the Kora node at `url` */
export const transportFor = (url: string): KoraTransport => {
  const call = callWith(url);
  return {
    getPayer: async () => {
      const result = await call({ method: "getPayerSigner", params: [] });
      const address = isRecord(result) ? result.signer_address : undefined;
      if (typeof address !== "string") throw getUnreachable(result);
      try {
        return new PublicKey(address);
      } catch (e) {
        throw getUnreachable(e);
      }
    },
    signAndSend: async (txBase64, userId) => {
      const result = await call({
        method: "signAndSendTransaction",
        params: { transaction: txBase64, user_id: userId },
      });
      const signature = isRecord(result) ? result.signature : undefined;
      if (typeof signature !== "string") throw getUnreachable(result);
      return signature;
    },
  };
};

/** The transport for the deployer this build names (`REACT_APP_KORA_URL`) */
export const getBuildTransport = () => transportFor(getKoraConfig().url);

/** The paymaster's address, read once per session: it does not change */
let cachedPayer: PublicKey | undefined;

/** The build's paymaster, read from its deployer once per session */
export const fetchPayer = async () => {
  cachedPayer ??= await getBuildTransport().getPayer();
  return cachedPayer;
};
