// Test-only fake of the deployer; nothing outside tests imports this

import type { PublicKey } from "@solana/web3.js";

import type { KoraTransport } from "../transport";

/** One call the fake deployer received */
export type KoraRequest =
  | { method: "getPayer" }
  | { method: "signAndSend"; txBase64: string; userId: string };

type SendAnswer = (request: {
  txBase64: string;
  userId: string;
  /** 1 for the first `signAndSend` of the run */
  number: number;
}) => string | Promise<string>;

/**
 * A deployer that records every request and answers `payer` for the payer
 * and `fake-signature-<n>` for the nth send, until a test scripts the sends
 * with `answerSendsWith`; an answer that throws plays a refusal.
 */
export const fakeKoraFor = (payer: PublicKey) => {
  const requests: KoraRequest[] = [];
  let sends = 0;
  let answer: SendAnswer = ({ number }) => `fake-signature-${number}`;

  const transport: KoraTransport = {
    getPayer: async () => {
      requests.push({ method: "getPayer" });
      return payer;
    },
    signAndSend: async (txBase64, userId) => {
      requests.push({ method: "signAndSend", txBase64, userId });
      sends += 1;
      return answer({ txBase64, userId, number: sends });
    },
  };

  return {
    transport,
    requests,
    /** The user ids of the sends, in order */
    getSentUserIds: () =>
      requests.flatMap((r) => (r.method === "signAndSend" ? [r.userId] : [])),
    answerSendsWith: (next: SendAnswer) => {
      answer = next;
    },
  };
};
