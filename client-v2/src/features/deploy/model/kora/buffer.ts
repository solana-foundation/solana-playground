import type { Connection, Keypair, PublicKey } from "@solana/web3.js";

import { createLogger, toError } from "@/shared/lib/logger";

import { READ_LIMIT_MS, withinFor } from "./bounded";
import { KoraUnconfirmedError } from "./confirm";
import { getCloseBufferInstruction } from "./instructions";
import type { senderWith } from "./send";

const log = createLogger("deploy:kora-buffer");

export const CLOSED_BUFFER_LINE = "Closed the unfinished buffer.";

/**
 * What a run knows of its buffer, and so of who has to close it.
 *
 * - `none`: no create was sent.
 * - `mayExist`: a create left for the deployer; one whose answer is lost may
 *   still land.
 * - `handedOff`: the final transaction left, and closes the buffer when it
 *   lands. Past this a stop cannot undo the deploy.
 * - `consumed`: the final transaction landed.
 *
 * `lastValidBlockHeight` is the last height the transaction that left is good for.
 */
export type BufferState =
  | { kind: "none" }
  | { kind: "mayExist"; lastValidBlockHeight: number }
  | { kind: "handedOff"; lastValidBlockHeight: number }
  | { kind: "consumed" };

/** Whether the final transaction may still land and take the buffer, though the run ended with `error` */
export const mayBeConsumedBy = (error: unknown) => (buffer: BufferState) =>
  buffer.kind === "handedOff" && error instanceof KoraUnconfirmedError;

/** Whether a run that ended with `error` has to close its buffer */
export const shouldCloseAfter = (error: unknown) => (buffer: BufferState) =>
  (buffer.kind === "mayExist" || buffer.kind === "handedOff") &&
  !mayBeConsumedBy(error)(buffer);

/** Close `buffer` through the paymaster, whose SOL it holds; a failure is reported, not thrown */
export const closeBufferWith =
  (deps: {
    connection: Pick<Connection, "getAccountInfo">;
    payer: PublicKey;
    onLine(line: string): void;
    sendConfirmedWith: ReturnType<
      ReturnType<typeof senderWith>
    >["sendConfirmedWith"];
  }) =>
  async (buffer: Keypair) => {
    const { connection, payer, onLine, sendConfirmedWith } = deps;
    try {
      // A create that never landed leaves nothing to close
      const held = await withinFor(READ_LIMIT_MS)(
        connection.getAccountInfo(buffer.publicKey, "confirmed")
      );
      if (!held) return;
      // The run's stop must not cut the close short
      await sendConfirmedWith(new AbortController().signal)(() => undefined)({
        instructions: [
          getCloseBufferInstruction({ buffer: buffer.publicKey, payer }),
        ],
        keypairs: [buffer],
        isOwnerSigned: false,
      });
      onLine(CLOSED_BUFFER_LINE);
    } catch (e) {
      // The paymaster's SOL stays in the buffer: the team must hear of it
      log.error("could not close the unfinished buffer", {
        report: true,
        context: {
          buffer: buffer.publicKey.toBase58(),
          error: toError(e).message,
        },
      });
    }
  };
