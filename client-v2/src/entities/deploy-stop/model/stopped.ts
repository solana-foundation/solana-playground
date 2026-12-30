import { STOPPED } from "@/utils/stopped";

/** What a deploy that ended early (stopped, cancelled or failed) left of its buffer account */
export type StoppedBuffer =
  | { state: "none" }
  | { state: "closed" }
  /**
   * Created, but it reads as missing with no confirmed close or deploy behind
   * it: an RPC can answer so for a buffer that still holds its SOL
   */
  | {
      state: "unseen";
      address: string;
      /**
       * The program to check first, once its final transaction was tried: a
       * deploy that landed after all consumed the buffer
       */
      program: string | undefined;
      /** The RPC {@link closeBuffersCommandFor} names, when buffer reads use one */
      readBufferUrl: string | undefined;
    }
  /** A create that failed, on an account that could not be read */
  | {
      state: "unknown";
      address: string;
      /** The RPC {@link closeBuffersCommandFor} names, when buffer reads use one */
      readBufferUrl: string | undefined;
    }
  | {
      state: "kept";
      address: string;
      sol: number | undefined;
      /** The RPC {@link closeBuffersCommandFor} names, when buffer reads use one */
      readBufferUrl: string | undefined;
    };

/** `value` as one single-quoted shell word, so zsh does not glob a URL's `?` */
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * The RPC the user's commands have to name to see a fresh buffer: the
 * read-buffer connection's, `undefined` when it is the run's own
 */
export const readBufferUrlFor =
  (connection: { rpcEndpoint: string }) =>
  (bufferConnection: { rpcEndpoint: string }) =>
    bufferConnection === connection ? undefined : bufferConnection.rpcEndpoint;

/**
 * The terminal command that closes a wallet's buffers. It names the read-buffer
 * RPC when buffer reads use one, because the selected RPC may not list fresh buffers.
 */
export const closeBuffersCommandFor = (readBufferUrl: string | undefined) =>
  readBufferUrl
    ? `solana program close --buffers -u ${shellQuote(readBufferUrl)}`
    : "solana program close --buffers";

/** What the terminal says of a tutorial's buffer whose close failed */
export const unclosedBufferLineFor =
  (readBufferUrl: string | undefined) => (address: string) =>
    `Its buffer ${address} could not be closed. Run \`${closeBuffersCommandFor(
      readBufferUrl
    )}\` to reclaim its SOL.`;

/**
 * The words for an amount a kept buffer holds, to two decimals; under 0.005 SOL
 * reads "less than 0.01 SOL", and an unread balance "its SOL"
 */
const heldWords = (sol: number | undefined) => {
  if (sol === undefined) return "its SOL";
  const shown = sol.toFixed(2);
  return shown === "0.00" ? "less than 0.01 SOL" : `${shown} SOL`;
};

/**
 * What the terminal says after a stopped deploy (Spec 13's "Stopped. The
 * program was not deployed."), naming what the stop left behind.
 *
 * @param buffer what became of the buffer account
 * @returns the line for `StoppedError`
 */
export const deployStoppedLine = (buffer: StoppedBuffer) =>
  [`${STOPPED} The program was not deployed.`, bufferLeftLine(buffer)]
    .filter(Boolean)
    .join(" ");

/**
 * What a deploy that ended early, stopped or failed, left of its buffer
 * account: nothing to say when it was never created.
 */
export const bufferLeftLine = (buffer: StoppedBuffer) => {
  switch (buffer.state) {
    case "none":
      return "";
    case "closed":
      return "Its buffer account was closed and the SOL returned.";
    case "unseen":
      return [
        ...(buffer.program
          ? [`Check ${buffer.program} before deploying again.`]
          : []),
        `Its buffer ${buffer.address} may still hold SOL.`,
        `Run \`${closeBuffersCommandFor(
          buffer.readBufferUrl
        )}\` to get it back.`,
      ].join(" ");
    case "unknown":
      return [
        `Could not check whether its buffer ${buffer.address} was created.`,
        `If it holds SOL, run \`${closeBuffersCommandFor(
          buffer.readBufferUrl
        )}\` to get it back.`,
      ].join(" ");
    case "kept":
      return [
        `Its buffer ${buffer.address} still holds ${heldWords(buffer.sol)}.`,
        `Run \`${closeBuffersCommandFor(
          buffer.readBufferUrl
        )}\` to get it back.`,
      ].join(" ");
  }
};

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("entities/deploy-stop/model/stopped", () => {
    it.each([
      {
        readBufferUrl: "https://devnet.helius-rpc.com/?api-key=k",
        command:
          "solana program close --buffers -u 'https://devnet.helius-rpc.com/?api-key=k'",
      },
      {
        readBufferUrl: "https://rpc.test/?a='b",
        command: `solana program close --buffers -u 'https://rpc.test/?a='\\''b'`,
      },
      { readBufferUrl: undefined, command: "solana program close --buffers" },
    ])(
      "names the read-buffer RPC in the close command, quoted for the shell: $readBufferUrl",
      ({ readBufferUrl, command }) => {
        expect(closeBuffersCommandFor(readBufferUrl)).toBe(command);
      }
    );

    it("names the read-buffer RPC in a kept buffer's line", () => {
      expect(
        deployStoppedLine({
          state: "kept",
          address: "Buf1111",
          sol: 1,
          readBufferUrl: "https://rpc.test",
        })
      ).toContain("Run `solana program close --buffers -u 'https://rpc.test'`");
    });

    it("names the buffer a failed close left and how to reclaim it", () => {
      expect(unclosedBufferLineFor("https://rpc.test")("Buf1111")).toBe(
        "Its buffer Buf1111 could not be closed. Run " +
          "`solana program close --buffers -u 'https://rpc.test'` to reclaim its SOL."
      );
    });

    it("says nothing is left before the buffer exists", () => {
      expect(deployStoppedLine({ state: "none" })).toBe(
        "Stopped. The program was not deployed."
      );
    });

    it("says the buffer was closed and its SOL returned", () => {
      expect(deployStoppedLine({ state: "closed" })).toBe(
        "Stopped. The program was not deployed. Its buffer account was closed " +
          "and the SOL returned."
      );
    });

    it("names a buffer it could not close, the SOL it holds and how to reclaim it", () => {
      expect(
        deployStoppedLine({
          state: "kept",
          address: "Buf1111",
          sol: 1.42167696,
          readBufferUrl: undefined,
        })
      ).toBe(
        "Stopped. The program was not deployed. Its buffer Buf1111 " +
          "still holds 1.42 SOL. Run `solana program close --buffers` to get it back."
      );
    });

    it("says less than 0.01 SOL when the amount rounds to nothing", () => {
      expect(
        deployStoppedLine({
          state: "kept",
          address: "Buf1111",
          sol: 0.00089088,
          readBufferUrl: undefined,
        })
      ).toContain("still holds less than 0.01 SOL.");
    });

    it('keeps "its SOL" when the buffer\'s balance could not be read', () => {
      expect(
        deployStoppedLine({
          state: "kept",
          address: "Buf1111",
          sol: undefined,
          readBufferUrl: undefined,
        })
      ).toBe(
        "Stopped. The program was not deployed. Its buffer Buf1111 " +
          "still holds its SOL. Run `solana program close --buffers` to get it back."
      );
    });

    it("rounds a half cent up to 0.01 SOL", () => {
      expect(
        deployStoppedLine({
          state: "kept",
          address: "Buf1111",
          sol: 0.005,
          readBufferUrl: undefined,
        })
      ).toContain("still holds 0.01 SOL.");
    });
  });
}
