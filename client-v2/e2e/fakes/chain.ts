// Runner-agnostic: no Playwright and no `import.meta`, so the Playwright adapter, the local server and vitest all load it
import type { Address, Lamports, MaybeEncodedAccount } from "@solana/kit";

import { liteSvmChain } from "./chain-litesvm";

/**
 * A cluster for the specs and the agent browser. Adapters and specs see only this interface, so a backend reached
 * over the network can replace LiteSVM; the helpers are async for that reason. What the chain does not model is
 * answered as an error and listed in `unhandled`, which the specs assert empty.
 */

/** One WebSocket client: what it sends goes to `receive`; `close` drops its subscriptions */
export interface ChainSocket {
  receive(frame: string): void;
  close(): void;
}

export interface TestChain {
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
  /** The wire bytes of every `sendTransaction` request, accepted or not */
  readonly sent: readonly Uint8Array[];
  /** Pays `amount` to `to` without the `faucet` switch, to seed a wallet before the app starts */
  airdrop(to: Address, amount: Lamports): Promise<void>;
  /** Deploys `program` with loader v3 and the upgrade authority `authority`, or none; its program data holds no code */
  deploy(program: Address, authority: Address | undefined): Promise<void>;
  /** Answers the `sendTransaction` request at `index`, 0-based, with an RPC error, without running it */
  dropSendAt(index: number): void;
  account(at: Address): Promise<MaybeEncodedAccount>;
  /** 0 for an account the chain never saw */
  balance(at: Address): Promise<Lamports>;
  /** The programs deployed since the chain started, by program id */
  programs(): Promise<string[]>;
  /** The response body to a JSON-RPC request body, single or batch */
  respond(body: string): Promise<string>;
  /** Opens a WebSocket session whose frames go out through `send` */
  connect(send: (frame: string) => void): ChainSocket;
}

/** A fresh chain on the default backend, LiteSVM, on devnet until its `genesisHash` says otherwise */
export const testChain = (): TestChain => liteSvmChain();
