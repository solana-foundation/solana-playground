// Runner-agnostic, and apart from `chain.ts` so a backend imports it without a cycle through `testChain`
import type { Address, Lamports, MaybeEncodedAccount } from "@solana/kit";

/** One JSON-RPC request, as the app sends it */
export interface RpcRequest {
  id: unknown;
  method: string;
  params?: unknown[];
}

/** A JSON-RPC response without its envelope */
export type RpcAnswer =
  | { result: unknown }
  | { error: { code: number; message: string } };

/** The JSON-RPC code for a method the server does not serve */
export const METHOD_NOT_FOUND = -32601;

/** One WebSocket client: what it sends goes to `receive`; `close` drops its subscriptions */
export interface ChainSocket {
  receive(frame: string): void;
  close(): void;
}

/**
 * What a chain backend must do: hold the state, answer one request at a time, and serve WebSocket sessions. All of it
 * is async or message-based, so a backend reached over the network can implement it.
 */
export interface ChainBackend {
  /** The answer to one request; a method the backend does not model answers {@link METHOD_NOT_FOUND} */
  respond(request: RpcRequest): Promise<RpcAnswer>;
  /** Opens a WebSocket session whose frames go out through `send`; a subscription it does not model answers {@link METHOD_NOT_FOUND} */
  connect(send: (frame: string) => void): ChainSocket;
  airdrop(to: Address, amount: Lamports): Promise<void>;
  deploy(program: Address, authority: Address | undefined): Promise<void>;
  account(at: Address): Promise<MaybeEncodedAccount>;
  balance(at: Address): Promise<Lamports>;
  programs(): Promise<string[]>;
}
