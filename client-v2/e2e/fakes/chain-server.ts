// The test chain for a plain browser, which has no `page.route`: `yarn chain-server` serves it on 127.0.0.1
import { createServer, type IncomingMessage, type ServerResponse } from "http";
import { Server as WebSocketServer } from "ws";

import { GENESIS_HASHES } from "../../src/entities/cluster/model/genesis-hashes";
import { testChain } from "./chain";

/** Localnet's port, so the Playground's Localnet endpoint reaches the chain as well as a custom RPC does */
const DEFAULT_PORT = 8899;
const HOST = "127.0.0.1";

const port = Number(process.env.CHAIN_SERVER_PORT ?? DEFAULT_PORT);
const network = (process.env.CHAIN_SERVER_NETWORK ??
  "devnet") as keyof typeof GENESIS_HASHES;
if (!(network in GENESIS_HASHES)) {
  throw new Error(
    `CHAIN_SERVER_NETWORK must be one of ${Object.keys(GENESIS_HASHES).join(
      ", "
    )}, got "${network}"`
  );
}

const chain = testChain();
chain.genesisHash = GENESIS_HASHES[network];

/** The app's origin differs from the chain's, and its JSON body needs a preflight */
const allow = (request: IncomingMessage, response: ServerResponse) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  response.setHeader(
    "Access-Control-Allow-Headers",
    request.headers["access-control-request-headers"] ?? "content-type"
  );
};

const serveRpc = (request: IncomingMessage, response: ServerResponse) => {
  allow(request, response);
  if (request.method === "OPTIONS") {
    response.writeHead(204).end();
    return;
  }
  if (request.method !== "POST") {
    chain.reportUnhandled(`RPC ${request.method} with no JSON-RPC body`);
    response.writeHead(405).end();
    return;
  }
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    chain
      .respond(Buffer.concat(chunks).toString("utf8"))
      .then((reply) =>
        response
          .writeHead(200, { "Content-Type": "application/json" })
          .end(reply)
      )
      .catch((error: unknown) => {
        chain.reportUnhandled(`RPC respond threw: ${String(error)}`);
        response.writeHead(500).end();
      });
  });
};

/** web3.js opens subscriptions on the port after the RPC's, Kit on the RPC's own, so both ports take both */
const listenOn = (at: number) => {
  const server = createServer(serveRpc);
  new WebSocketServer({ server }).on("connection", (ws) => {
    const socket = chain.connect((frame) => ws.send(frame));
    ws.on("message", (frame) => socket.receive(String(frame)));
    ws.on("close", () => socket.close());
  });
  server.listen(at, HOST, () => {
    process.stdout.write(`test chain (${network}) on http://${HOST}:${at}\n`);
  });
};

listenOn(port);
listenOn(port + 1);

// What the app asked for that the chain does not model, said as it happens
let reported = 0;
setInterval(() => {
  for (const line of chain.unhandled.slice(reported)) {
    process.stderr.write(`unhandled: ${line}\n`);
  }
  reported = chain.unhandled.length;
}, 1000);
