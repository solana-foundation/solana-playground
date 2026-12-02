// @vitest-environment node
import { address, lamports, signature } from "@solana/kit";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { createHash } from "crypto";
import { TransactionMetadata } from "litesvm";
import { describe, expect, it } from "vitest";

import { clusterOf } from "../src/commands/anchor/__fixtures__/cluster";
import { type HelloAnchor, helloAnchorFor } from "./fake-build-server";

const HELLO = createHash("sha256")
  .update("global:hello")
  .digest()
  .subarray(0, 8);

/** Borsh's `String`: a u32 length, then the UTF-8 bytes */
const borshString = (text: string) => {
  const bytes = Buffer.from(text, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(bytes.length);
  return Buffer.concat([length, bytes]);
};

describe("e2e/fake-build-server", () => {
  it.each<{ program: HelloAnchor; args: Buffer; logged: string }>([
    {
      program: "world",
      args: Buffer.alloc(0),
      logged: "Program log: Hello, World!",
    },
    {
      program: "name",
      args: borshString("Alex"),
      logged: "Program log: Hello, Alex!",
    },
  ])(
    "serves a $program program that runs under any program id",
    ({ program, args, logged }) => {
      const cluster = clusterOf();
      // Not the id it was built with, so a missed rewrite fails Anchor's id check
      const programId = Keypair.generate().publicKey;
      cluster.svm.addProgram(
        address(programId.toBase58()),
        helloAnchorFor(program)(programId.toBase58())
      );
      const payer = Keypair.generate();
      cluster.svm.airdrop(
        address(payer.publicKey.toBase58()),
        lamports(BigInt(LAMPORTS_PER_SOL))
      );
      const tx = new Transaction({
        feePayer: payer.publicKey,
        recentBlockhash: cluster.svm.latestBlockhash(),
      }).add(
        new TransactionInstruction({
          programId,
          keys: [],
          data: Buffer.concat([HELLO, args]),
        })
      );
      tx.sign(payer);
      const response = JSON.parse(
        cluster.respond(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "sendTransaction",
            params: [tx.serialize().toString("base64"), { encoding: "base64" }],
          })
        )
      );
      expect(response.error).toBeUndefined();
      const landed = cluster.svm.getTransaction(signature(response.result));
      expect(landed).toBeInstanceOf(TransactionMetadata);
      expect((landed as TransactionMetadata).logs()).toContain(logged);
    }
  );
});
