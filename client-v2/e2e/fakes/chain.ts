// Runner-agnostic: no Playwright and no `import.meta`, so the Playwright adapter, the local server and vitest all load it
import {
  address,
  getBase58Decoder,
  getBase64Decoder,
  lamports,
  signature as toSignature,
} from "@solana/kit";
import { VersionedMessage, VersionedTransaction } from "@solana/web3.js";
import { LOADER_V3_PROGRAM_ADDRESS } from "@solana-program/program-metadata";
import { createHash } from "crypto";
import { TransactionMetadata } from "litesvm";

import { clusterOf } from "../../src/commands/anchor/__fixtures__/cluster";
import { GENESIS_HASHES } from "../../src/entities/cluster/model/genesis-hashes";

/**
 * A cluster for the specs and the agent browser: LiteSVM runs every transaction through {@link clusterOf}, and this
 * module answers the rest of the JSON-RPC and WebSocket methods the app calls. What it does not model is answered as
 * an error and listed in `unhandled`, which the specs assert empty.
 */

type Cluster = ReturnType<typeof clusterOf>;

interface RpcCall {
  id: unknown;
  method: string;
  params?: unknown[];
}

type Answer =
  | { result: unknown }
  | { error: { code: number; message: string } };

interface Landed {
  slot: number;
  blockTime: number;
  fee: number;
  logs: string[];
  computeUnits: number;
  accountKeys: string[];
  header: {
    numRequiredSignatures: number;
    numReadonlySignedAccounts: number;
    numReadonlyUnsignedAccounts: number;
  };
  instructions: { programIdIndex: number; accounts: number[]; data: string }[];
  recentBlockhash: string;
  preBalances: number[];
  postBalances: number[];
}

/** One WebSocket client: what it sends goes to `receive`; `close` drops its subscriptions */
export interface ChainSocket {
  receive(frame: string): void;
  close(): void;
}

export interface FakeChain {
  /** What `getGenesisHash` answers, which tells the app the network; read on every call */
  genesisHash: string;
  /** Whether `requestAirdrop` pays ("ok") or answers the faucet's limit; read on every call */
  faucet: "ok" | "refuse";
  /** Whether `getTransaction` answers a landed transaction ("ok") or not yet ("lag"), as a slow index does */
  index: "ok" | "lag";
  /** Every JSON-RPC method the app called, in order */
  readonly calls: string[];
  /** What the app asked for that the chain does not model, in order */
  readonly unhandled: string[];
  /** The LiteSVM cluster underneath, for a spec that seeds or inspects it */
  readonly cluster: Cluster;
  /** The balance of `address` in SOL, 0 for an account the chain never saw */
  balance(address: string): number;
  /** The programs deployed since the chain started, by program id */
  programs(): string[];
  /** The response body to a JSON-RPC request body, single or batch */
  respond(body: string): string;
  /** Opens a WebSocket session whose frames go out through `send` */
  connect(send: (frame: string) => void): ChainSocket;
}

const LAMPORTS_PER_SOL = 1_000_000_000;
const LAMPORTS_PER_SIGNATURE = 5000;
/** A slot every 400 ms, as on the cluster */
const SLOT_MS = 400;
const FIRST_SLOT = 1000;
const FAUCET_LIMIT = "Internal error: airdrop request limit reached for today";

// eslint-disable-next-line unicorn/no-null -- the JSON-RPC wire's empty value
const WIRE_NULL = null;

const base58 = (bytes: Uint8Array) => getBase58Decoder().decode(bytes);

/** A fresh chain, on devnet until its `genesisHash` says otherwise */
export const fakeChain = (): FakeChain => {
  const cluster = clusterOf();
  const { svm } = cluster;
  // web3.js waits for a new blockhash before it signs a second transaction that would share a signature, and LiteSVM
  // accepts only its one latest, so the blockhash moves with the slot and LiteSVM checks none
  svm.withBlockhashCheck(false);
  const blockhashAt = (at: number) =>
    base58(createHash("sha256").update(`blockhash:${at}`).digest());
  const calls: string[] = [];
  const unhandled: string[] = [];
  const landed = new Map<string, Landed>();
  /** Signatures by the address they touched, newest last */
  const touched = new Map<string, { signature: string; slot: number }[]>();
  /** Notifies a `signatureSubscribe` that came before its transaction landed */
  const waiting = new Map<string, (() => void)[]>();
  /** `accountSubscribe` watchers, by subscription id */
  const watchers = new Map<number, { address: string; notify: () => void }>();
  /** Subscription ids, unique across every socket */
  let nextSubscription = 1;
  let airdrops = 0;
  const started = Date.now();
  let slot = FIRST_SLOT;
  /** The slot now: it follows the clock, and moves on every read, since the app takes a slot that stands still for a stalled cluster */
  const readSlot = () => {
    const byClock = FIRST_SLOT + Math.floor((Date.now() - started) / SLOT_MS);
    slot = Math.max(slot + 1, byClock);
    return slot;
  };
  const context = () => ({ slot });
  const blockTime = () => Math.floor(Date.now() / 1000);
  const programsAtStart = new Set(
    svm.getProgramAccounts(LOADER_V3_PROGRAM_ADDRESS).map((a) => a.address)
  );

  const lamportsOf = (key: string) =>
    Number(svm.getBalance(address(key)) ?? 0n);

  const encodeAccount = (key: string) => {
    const account = svm.getAccount(address(key));
    if (!account.exists) return WIRE_NULL;
    return {
      data: [getBase64Decoder().decode(account.data), "base64"],
      executable: account.executable,
      lamports: Number(account.lamports),
      owner: account.programAddress,
      rentEpoch: 0,
      space: account.data.length,
    };
  };

  const changed = (keys: string[]) => {
    for (const watcher of watchers.values()) {
      if (keys.includes(watcher.address)) watcher.notify();
    }
  };

  /** Records a landed signature, then tells its waiting subscribers and its accounts' watchers */
  const land = (signature: string, record: Landed) => {
    landed.set(signature, record);
    for (const key of record.accountKeys) {
      const list = touched.get(key) ?? [];
      list.push({ signature, slot: record.slot });
      touched.set(key, list);
    }
    for (const notify of waiting.get(signature) ?? []) notify();
    waiting.delete(signature);
    changed(record.accountKeys);
  };

  /** Pays from a faucet of its own, not LiteSVM's, whose two equal airdrops in one blockhash share a signature */
  const requestAirdrop = (to: string, amount: number): Answer => {
    if (fake.faucet === "refuse") {
      return { error: { code: -32603, message: FAUCET_LIMIT } };
    }
    const before = lamportsOf(to);
    const account = svm.getAccount(address(to));
    svm.setAccount({
      address: address(to),
      data: account.exists ? account.data : new Uint8Array(),
      executable: account.exists ? account.executable : false,
      lamports: lamports(BigInt(before + amount)),
      programAddress: account.exists
        ? account.programAddress
        : address("11111111111111111111111111111111"),
      space: account.exists ? account.space : 0n,
    });
    airdrops += 1;
    const signature = base58(
      createHash("sha512").update(`airdrop:${to}:${airdrops}`).digest()
    );
    land(signature, {
      slot,
      blockTime: blockTime(),
      fee: 0,
      logs: [],
      computeUnits: 0,
      accountKeys: [to],
      header: {
        numRequiredSignatures: 0,
        numReadonlySignedAccounts: 0,
        numReadonlyUnsignedAccounts: 0,
      },
      instructions: [],
      recentBlockhash: svm.latestBlockhash(),
      preBalances: [before],
      postBalances: [before + amount],
    });
    return { result: signature };
  };

  /** Runs the transaction through the cluster, which refuses one LiteSVM fails, and records one that lands */
  const sendTransaction = (call: RpcCall): Answer => {
    const tx = VersionedTransaction.deserialize(
      Buffer.from(String(call.params?.[0]), "base64")
    );
    const { message } = tx;
    const keys = message.staticAccountKeys.map((key) => key.toBase58());
    const preBalances = keys.map(lamportsOf);
    // The loader refuses a second change to a program in the slot of the first, so LiteSVM's clock follows this one
    const landedAt = readSlot();
    svm.warpToSlot(BigInt(landedAt));
    const answered = JSON.parse(cluster.respond(JSON.stringify(call)));
    if (answered.error) return { error: answered.error };
    const signature = String(answered.result);
    const meta = svm.getTransaction(toSignature(signature));
    const isLanded = meta instanceof TransactionMetadata;
    land(signature, {
      slot: landedAt,
      blockTime: blockTime(),
      fee: LAMPORTS_PER_SIGNATURE * message.header.numRequiredSignatures,
      logs: isLanded ? meta.logs() : [],
      computeUnits: isLanded ? Number(meta.computeUnitsConsumed()) : 0,
      accountKeys: keys,
      header: message.header,
      instructions: message.compiledInstructions.map((ix) => ({
        programIdIndex: ix.programIdIndex,
        accounts: ix.accountKeyIndexes,
        data: base58(ix.data),
      })),
      recentBlockhash: message.recentBlockhash,
      preBalances,
      postBalances: keys.map(lamportsOf),
    });
    return { result: signature };
  };

  const getTransaction = (signature: string): Answer => {
    const tx = landed.get(signature);
    if (!tx || fake.index === "lag") return { result: WIRE_NULL };
    return {
      result: {
        slot: tx.slot,
        blockTime: tx.blockTime,
        version: "legacy",
        meta: {
          err: WIRE_NULL,
          fee: tx.fee,
          preBalances: tx.preBalances,
          postBalances: tx.postBalances,
          innerInstructions: [],
          logMessages: tx.logs,
          preTokenBalances: [],
          postTokenBalances: [],
          loadedAddresses: { writable: [], readonly: [] },
          computeUnitsConsumed: tx.computeUnits,
        },
        transaction: {
          signatures: [signature],
          message: {
            accountKeys: tx.accountKeys,
            header: tx.header,
            instructions: tx.instructions,
            recentBlockhash: tx.recentBlockhash,
          },
        },
      },
    };
  };

  /** This module's answer to `call`, or `undefined` for the cluster to answer */
  const answerOwn = (call: RpcCall): Answer | undefined => {
    const params = call.params ?? [];
    switch (call.method) {
      case "getLatestBlockhash": {
        const { result } = JSON.parse(cluster.respond(JSON.stringify(call)));
        return {
          result: {
            context: context(),
            value: {
              blockhash: blockhashAt(readSlot()),
              lastValidBlockHeight: result.value.lastValidBlockHeight,
            },
          },
        };
      }
      case "getSlot":
        return { result: readSlot() };
      case "getBlockTime":
        return { result: blockTime() };
      case "getBalance":
        return {
          result: { context: context(), value: lamportsOf(String(params[0])) },
        };
      case "getAccountInfo":
        return {
          result: {
            context: context(),
            value: encodeAccount(String(params[0])),
          },
        };
      case "getMultipleAccounts":
        return {
          result: {
            context: context(),
            value: (params[0] as string[]).map(encodeAccount),
          },
        };
      case "getRecentPrioritizationFees":
        return { result: [{ slot, prioritizationFee: 0 }] };
      case "getFeeForMessage": {
        const message = VersionedMessage.deserialize(
          Buffer.from(String(params[0]), "base64")
        );
        return {
          result: {
            context: context(),
            value:
              LAMPORTS_PER_SIGNATURE * message.header.numRequiredSignatures,
          },
        };
      }
      case "requestAirdrop":
        return requestAirdrop(String(params[0]), Number(params[1]));
      case "sendTransaction":
        return sendTransaction(call);
      case "getSignatureStatuses":
        return {
          result: {
            context: context(),
            value: (params[0] as string[]).map((signature) => {
              const tx = landed.get(signature);
              return tx
                ? {
                    slot: tx.slot,
                    confirmations: WIRE_NULL,
                    err: WIRE_NULL,
                    confirmationStatus: "finalized",
                  }
                : WIRE_NULL;
            }),
          },
        };
      case "getSignaturesForAddress": {
        const limit = (params[1] as { limit?: number } | undefined)?.limit;
        return {
          result: (touched.get(String(params[0])) ?? [])
            .slice()
            .reverse()
            .slice(0, limit ?? 1000)
            .map((t) => ({
              signature: t.signature,
              slot: t.slot,
              err: WIRE_NULL,
              memo: WIRE_NULL,
              blockTime: landed.get(t.signature)?.blockTime ?? blockTime(),
              confirmationStatus: "finalized",
            })),
        };
      }
      case "getTransaction":
        return getTransaction(String(params[0]));
      case "getVersion":
        return { result: { "solana-core": "2.1.0", "feature-set": 1 } };
      case "getGenesisHash":
        return { result: fake.genesisHash };
      case "getHealth":
        return { result: "ok" };
      case "getEpochInfo": {
        const now = readSlot();
        return {
          result: {
            absoluteSlot: now,
            blockHeight: now,
            epoch: 1,
            slotIndex: now,
            slotsInEpoch: 432000,
            transactionCount: 0,
          },
        };
      }
      default:
        return undefined;
    }
  };

  const answer = (call: RpcCall) => {
    calls.push(call.method);
    try {
      const own = answerOwn(call);
      if (own) {
        return "error" in own
          ? { jsonrpc: "2.0", id: call.id, error: own.error }
          : { jsonrpc: "2.0", id: call.id, result: own.result };
      }
      return JSON.parse(cluster.respond(JSON.stringify(call)));
    } catch (error) {
      unhandled.push(`RPC ${call.method}: ${String(error)}`);
      return {
        jsonrpc: "2.0",
        id: call.id,
        error: { code: -32601, message: String(error) },
      };
    }
  };

  const respond = (body: string) => {
    let parsed: RpcCall | RpcCall[];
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
    return JSON.stringify(
      Array.isArray(parsed) ? parsed.map(answer) : answer(parsed)
    );
  };

  const connect = (send: (frame: string) => void): ChainSocket => {
    let isOpen = true;
    const mine = new Set<number>();
    const reply = (message: { jsonrpc: "2.0"; [field: string]: unknown }) => {
      if (isOpen) send(JSON.stringify(message));
    };
    const subscribe = (id: unknown) => {
      const subscription = nextSubscription++;
      mine.add(subscription);
      reply({ jsonrpc: "2.0", result: subscription, id });
      return subscription;
    };
    const onMessage = (frame: string) => {
      const message = JSON.parse(frame) as Partial<RpcCall>;
      // web3's keep-alive, a notification that wants no answer
      if (message.id === undefined && message.method === "ping") return;
      if (message.id === undefined || !message.method) {
        unhandled.push(`websocket message ${frame.slice(0, 80)}`);
        return;
      }
      const params = message.params ?? [];
      if (message.method.endsWith("Unsubscribe")) {
        const id = params[0] as number;
        if (mine.delete(id)) watchers.delete(id);
        reply({ jsonrpc: "2.0", result: true, id: message.id });
        return;
      }
      if (message.method === "accountSubscribe") {
        const subscription = subscribe(message.id);
        const watched = String(params[0]);
        watchers.set(subscription, {
          address: watched,
          notify: () =>
            reply({
              jsonrpc: "2.0",
              method: "accountNotification",
              params: {
                subscription,
                result: { context: context(), value: encodeAccount(watched) },
              },
            }),
        });
        return;
      }
      if (message.method !== "signatureSubscribe") {
        unhandled.push(`websocket ${message.method}`);
        reply({
          jsonrpc: "2.0",
          error: { code: -32601, message: "Method not found" },
          id: message.id,
        });
        return;
      }
      const subscription = subscribe(message.id);
      const signature = String(params[0]);
      const notify = () =>
        reply({
          jsonrpc: "2.0",
          method: "signatureNotification",
          params: {
            subscription,
            result: {
              context: { slot: landed.get(signature)?.slot ?? slot },
              value: { err: WIRE_NULL },
            },
          },
        });
      if (landed.has(signature)) notify();
      else
        waiting.set(signature, (waiting.get(signature) ?? []).concat(notify));
    };
    return {
      receive: (frame) => {
        try {
          onMessage(frame);
        } catch (error) {
          unhandled.push(`websocket message threw: ${String(error)}`);
        }
      },
      close: () => {
        isOpen = false;
        for (const id of mine) watchers.delete(id);
      },
    };
  };

  const fake: FakeChain = {
    genesisHash: GENESIS_HASHES.devnet,
    faucet: "ok",
    index: "ok",
    calls,
    unhandled,
    cluster,
    balance: (key) => lamportsOf(key) / LAMPORTS_PER_SOL,
    programs: () =>
      svm
        .getProgramAccounts(LOADER_V3_PROGRAM_ADDRESS)
        .filter((a) => a.executable && !programsAtStart.has(a.address))
        .map((a) => a.address),
    respond,
    connect,
  };
  return fake;
};
