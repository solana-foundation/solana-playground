import type { Page, Route } from "@playwright/test";

import { GENESIS_HASHES } from "../../src/entities/cluster/model/genesis-hashes";
import { DEVNET_RPC, DEVNET_WS } from "../fixtures";
import type { TestChain } from "./chain";

/** An endpoint a spec serves from a {@link TestChain}: what Settings stores for it, the URLs its requests go to, and its genesis hash */
export interface Network {
  endpoint: { option: string; url?: string };
  rpc: RegExp;
  ws: RegExp;
  genesisHash: string;
}

export const DEVNET: Network = {
  endpoint: { option: "devnet" },
  rpc: DEVNET_RPC,
  ws: DEVNET_WS,
  genesisHash: GENESIS_HASHES.devnet,
};

export const MAINNET: Network = {
  endpoint: { option: "mainnet" },
  rpc: /^https:\/\/api\.mainnet-beta\.solana\.com\/?$/,
  ws: /^wss:\/\/api\.mainnet-beta\.solana\.com\/?$/,
  genesisHash: GENESIS_HASHES.mainnet,
};

/** web3.js opens Localnet's subscriptions on the port after its RPC's */
export const LOCALNET: Network = {
  endpoint: { option: "localnet" },
  rpc: /^http:\/\/localhost:8899\/?$/,
  ws: /^ws:\/\/localhost:8900\/?$/,
  // A local validator's genesis hash is its own; any fixed hash stands for it
  genesisHash: GENESIS_HASHES.testnet,
};

/**
 * Serves `network`'s JSON-RPC and WebSocket on `page` from `chain`, which
 * keeps its state across reloads; sets the chain's genesis hash to the network's
 */
export const routeChainFor =
  (network: Network) => (chain: TestChain) => async (page: Page) => {
    chain.genesisHash = network.genesisHash;
    await page.route(network.rpc, async (route: Route) => {
      const body = route.request().postData();
      if (!body) {
        chain.reportUnhandled(
          `RPC ${route.request().method()} with no JSON-RPC body`
        );
        return route.fulfill({ status: 405, body: "" });
      }
      return route.fulfill({
        contentType: "application/json",
        body: await chain.respond(body),
      });
    });
    await page.routeWebSocket(network.ws, (ws) => {
      const socket = chain.connect((frame) => ws.send(frame));
      ws.onMessage((frame) => socket.receive(String(frame)));
      ws.onClose(() => socket.close());
    });
  };
