import { STOPPED } from "@/utils/stopped";

/** What a deploy that ended early (stopped, cancelled or failed) left of its buffer account */
export type StoppedBuffer =
  | { state: "none" }
  | { state: "closed" }
  /** Reads empty after a failed close: closed, or consumed by the deploy */
  | { state: "gone" }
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
 * The terminal command that closes a wallet's buffers. It names the read-buffer
 * RPC when buffer reads use one, because the selected RPC may not list fresh buffers.
 */
export const closeBuffersCommandFor = (readBufferUrl: string | undefined) =>
  readBufferUrl
    ? `solana program close --buffers -u ${shellQuote(readBufferUrl)}`
    : "solana program close --buffers";

/** What the terminal says of a buffer whose close failed after a failed load */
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
 * @param buffer the buffer account: never created, closed on the stop, or
 * kept because closing it failed, with the SOL it still holds
 * (`undefined` when they could not be read). A stop locks out the final
 * deploy, so after a stop a buffer that reads empty was closed.
 * @returns the line for `StoppedError`
 */
export const deployStoppedLine = (buffer: StoppedBuffer) =>
  [
    `${STOPPED} The program was not deployed.`,
    bufferLeftLine(buffer.state === "gone" ? { state: "closed" } : buffer),
  ]
    .filter(Boolean)
    .join(" ");

/**
 * What a deploy that ended early, stopped or failed, left of its buffer
 * account: nothing to say when it was never created. `gone` is said as it is:
 * the deploy may have consumed the buffer, or the close may have landed.
 */
export const bufferLeftLine = (buffer: StoppedBuffer) => {
  switch (buffer.state) {
    case "none":
      return "";
    case "closed":
      return "Its buffer account was closed and the SOL returned.";
    case "gone":
      return "Its buffer account no longer exists; check whether the program was deployed.";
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
