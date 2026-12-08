// Runner-agnostic: no Playwright and no `import.meta`, so the Playwright adapter, the local server and vitest all load it
import type { Address, Lamports, MaybeEncodedAccount } from "@solana/kit";

import { GENESIS_HASHES } from "../../src/entities/cluster/model/genesis-hashes";
import {
  type ChainBackend,
  type ChainSocket,
  METHOD_NOT_FOUND,
  type RpcAnswer,
  type RpcRequest,
} from "./chain-backend";
import { liteSvmBackend } from "./chain-litesvm";

/*
 * A cluster for the specs and the agent browser, in two parts. A `ChainBackend` (`chain-backend.ts`) holds the state
 * and answers one request at a time. `testChainOver` wraps any backend in a `TestChain`, which owns, in the test
 * process, the genesis hash, the `faucet` and `index` switches, the `calls`, `unhandled`, and `sent` logs, and the
 * dropped send. Specs and adapters see only `TestChain`; `testChain` picks the backend.
 */

export interface TestChain {
  /** What `getGenesisHash` answers, which tells the app the network; read on every call */
  genesisHash: string;
  /** Whether `requestAirdrop` reaches the backend ("ok") or answers the faucet's limit; read on every call */
  faucet: "ok" | "refuse";
  /** Whether `getTransaction` reaches the backend ("ok") or answers not yet ("lag"), as a slow index does */
  index: "ok" | "lag";
  /** Every method the app called over JSON-RPC, in order; WebSocket subscriptions are not listed */
  readonly calls: readonly string[];
  /** What the app asked for that the chain does not model, and every request that threw, in order */
  readonly unhandled: readonly string[];
  /** The wire bytes of every `sendTransaction` request, accepted, dropped, or undecodable */
  readonly sent: readonly Uint8Array[];
  /** Lists `what` in `unhandled`, for an adapter that refuses a request before it reaches the chain */
  reportUnhandled(what: string): void;
  /** Pays `amount` to `to` without the `faucet` switch, to seed a wallet; a repeat to the same address takes another amount */
  airdrop(to: Address, amount: Lamports): Promise<void>;
  /** Deploys `program` with loader v3 and the upgrade authority `authority`, or none; no spec runs its code */
  deploy(program: Address, authority: Address | undefined): Promise<void>;
  /** Answers the `sendTransaction` request at `index`, 0-based from the chain's start, with an RPC error, without running it */
  dropSendAt(index: number): void;
  account(at: Address): Promise<MaybeEncodedAccount>;
  /** 0 for an account the chain never saw */
  balance(at: Address): Promise<Lamports>;
  /** The programs deployed since the chain started, by program id */
  programs(): Promise<string[]>;
  /** The response body to a JSON-RPC request body, single or batch; never rejects */
  respond(body: string): Promise<string>;
  /** Opens a WebSocket session whose frames go out through `send` */
  connect(send: (frame: string) => void): ChainSocket;
}

const FAUCET_LIMIT = "Internal error: airdrop request limit reached for today";

// eslint-disable-next-line unicorn/no-null -- the JSON-RPC wire's empty value
const WIRE_NULL = null;

const stackOf = (error: unknown) =>
  error instanceof Error ? error.stack ?? String(error) : String(error);

const isRequest = (value: unknown): value is RpcRequest =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { method?: unknown }).method === "string";

const isMethodNotFound = (answer: unknown) =>
  (answer as { error?: { code?: unknown } } | undefined)?.error?.code ===
  METHOD_NOT_FOUND;

/** A {@link TestChain} over `backend`, on devnet until its `genesisHash` says otherwise */
export const testChainOver = (backend: ChainBackend): TestChain => {
  const calls: string[] = [];
  const unhandled: string[] = [];
  const sent: Uint8Array[] = [];
  let dropAt: number | undefined;

  /** What the wrapper answers itself, before the backend sees the request */
  const answerOwn = (request: RpcRequest): RpcAnswer | undefined => {
    switch (request.method) {
      case "getGenesisHash":
        return { result: chain.genesisHash };
      case "requestAirdrop":
        return chain.faucet === "refuse"
          ? { error: { code: -32603, message: FAUCET_LIMIT } }
          : undefined;
      case "getTransaction":
        return chain.index === "lag" ? { result: WIRE_NULL } : undefined;
      case "sendTransaction": {
        // Recorded before any decoding, so bytes the backend cannot read are still listed; base64, as web3.js and Kit send it
        const index =
          sent.push(Buffer.from(String(request.params?.[0]), "base64")) - 1;
        return index === dropAt
          ? { error: { code: -32005, message: "Node is behind" } }
          : undefined;
      }
      default:
        return undefined;
    }
  };

  const answer = async (request: unknown) => {
    if (!isRequest(request)) {
      unhandled.push(
        `RPC request with no method: ${JSON.stringify(request).slice(0, 80)}`
      );
      return {
        jsonrpc: "2.0",
        id: WIRE_NULL,
        error: { code: -32600, message: "Invalid Request" },
      };
    }
    calls.push(request.method);
    let reply: RpcAnswer;
    try {
      reply = answerOwn(request) ?? (await backend.respond(request));
    } catch (error) {
      unhandled.push(`RPC ${request.method} threw: ${stackOf(error)}`);
      reply = { error: { code: -32603, message: String(error) } };
    }
    if (isMethodNotFound(reply)) unhandled.push(`RPC ${request.method}`);
    return "error" in reply
      ? { jsonrpc: "2.0", id: request.id, error: reply.error }
      : { jsonrpc: "2.0", id: request.id, result: reply.result };
  };

  const respond = async (body: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      unhandled.push(`RPC body is not JSON: ${String(error)}`);
      return JSON.stringify({
        jsonrpc: "2.0",
        id: WIRE_NULL,
        error: { code: -32700, message: "Parse error" },
      });
    }
    if (!Array.isArray(parsed)) return JSON.stringify(await answer(parsed));
    const replies = [];
    // One at a time, so `calls` keeps the batch's order
    for (const request of parsed) replies.push(await answer(request));
    return JSON.stringify(replies);
  };

  const connect = (send: (frame: string) => void): ChainSocket => {
    /** The method of each request this session forwarded, by request id */
    const methods = new Map<unknown, string>();
    const socket = backend.connect((frame) => {
      try {
        const message = JSON.parse(frame) as { id?: unknown };
        if (isMethodNotFound(message)) {
          unhandled.push(`websocket ${methods.get(message.id) ?? frame}`);
        }
      } catch (error) {
        unhandled.push(
          `websocket frame from the backend is not JSON: ${String(error)}`
        );
      }
      send(frame);
    });
    return {
      receive: (frame) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(frame);
        } catch (error) {
          unhandled.push(`websocket message is not JSON: ${String(error)}`);
          return;
        }
        // JSON such as `null` or `1` parses but has no fields to read, and a throw here would stop the local server
        if (typeof parsed !== "object" || parsed === null) {
          unhandled.push(`websocket message ${frame.slice(0, 80)}`);
          return;
        }
        const message = parsed as Partial<RpcRequest>;
        // web3's keep-alive, a notification that wants no answer
        if (message.id === undefined && message.method === "ping") return;
        if (message.id === undefined || !message.method) {
          unhandled.push(`websocket message ${frame.slice(0, 80)}`);
          return;
        }
        methods.set(message.id, message.method);
        try {
          socket.receive(frame);
        } catch (error) {
          unhandled.push(
            `websocket ${message.method} threw: ${stackOf(error)}`
          );
        }
      },
      close: () => socket.close(),
    };
  };

  const chain: TestChain = {
    genesisHash: GENESIS_HASHES.devnet,
    faucet: "ok",
    index: "ok",
    calls,
    unhandled,
    sent,
    reportUnhandled: (what) => {
      unhandled.push(what);
    },
    airdrop: (to, amount) => backend.airdrop(to, amount),
    deploy: (program, authority) => backend.deploy(program, authority),
    dropSendAt: (index) => {
      dropAt = index;
    },
    account: (at) => backend.account(at),
    balance: (at) => backend.balance(at),
    programs: () => backend.programs(),
    respond,
    connect,
  };
  return chain;
};

/** A fresh chain on the default backend, LiteSVM, on devnet until its `genesisHash` says otherwise */
export const testChain = (): TestChain => testChainOver(liteSvmBackend());
