// @vitest-environment node -- web3's keys reject jsdom's Uint8Array
// A file of its own: the writer pulls in the legacy `@/utils` barrel, which this test replaces
import { afterEach, describe, expect, it, vi } from "vitest";

import { KoraRefusedError } from "./transport";
import { KORA_WRITE_CHUNK_SIZE, writeBufferWith } from "./writer";

vi.mock("@/utils", () => import("./__fixtures__/mock-utils"));

/** `UpgradeableLoaderState::size_of_buffer_metadata()` */
const METADATA_LEN = 37;

/** A buffer held in memory: `write` stores a chunk, `data` is what the read-back RPC sees */
const bufferOf = (length: number) => {
  const data = new Uint8Array(METADATA_LEN + length);
  const sent: number[] = [];
  return {
    data,
    sent,
    write: (chunk: { offset: number; bytes: Uint8Array }) => {
      data.set(chunk.bytes, METADATA_LEN + chunk.offset);
    },
  };
};

const noop = () => undefined;

const unreachable = () =>
  new KoraRefusedError("unreachable", {
    message: "no answer",
    cause: undefined,
  });

const rateLimited = () =>
  new KoraRefusedError("rate-limit", { message: "busy", cause: undefined });

afterEach(() => {
  vi.useRealTimers();
});

describe("features/deploy/model/kora/writer", () => {
  it("derives the chunk size from the packet limit and a two-signature write", () => {
    expect(KORA_WRITE_CHUNK_SIZE).toBe(1232 - 284);
  });

  it("writes every chunk, reads the buffer back and reports the progress", async () => {
    const bytes = Uint8Array.from({ length: 2500 }, (_, i) => i % 251);
    const buffer = bufferOf(bytes.length);
    const progress: Array<[number, number]> = [];

    await writeBufferWith({
      send: async (chunk) => {
        buffer.sent.push(chunk.offset);
        buffer.write(chunk);
        return `sig-${chunk.offset}`;
      },
      confirm: async () => undefined,
      fetchBufferData: async () => buffer.data,
      onProgress: (written, total) => progress.push([written, total]),
      signal: new AbortController().signal,
    })(bytes);

    expect(buffer.sent.toSorted((a, b) => a - b)).toEqual([0, 948, 1896]);
    expect(Buffer.from(buffer.data.subarray(METADATA_LEN))).toEqual(
      Buffer.from(bytes)
    );
    expect(progress[0]).toEqual([0, 3]);
    expect(progress.at(-1)).toEqual([3, 3]);
  });

  it("sends a missing chunk again after a failure", async () => {
    const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 7);
    const buffer = bufferOf(bytes.length);
    let sends = 0;

    await writeBufferWith({
      send: async (chunk) => {
        sends++;
        if (sends === 1) throw unreachable();
        buffer.write(chunk);
        return "sig";
      },
      confirm: async () => undefined,
      fetchBufferData: async () => buffer.data,
      onProgress: noop,
      signal: new AbortController().signal,
    })(bytes);

    expect(sends).toBeGreaterThan(2);
    expect(Buffer.from(buffer.data.subarray(METADATA_LEN))).toEqual(
      Buffer.from(bytes)
    );
  });

  it("sends a rate-limited chunk again instead of ending the deploy", async () => {
    const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 5);
    const buffer = bufferOf(bytes.length);
    let sends = 0;

    await writeBufferWith({
      send: async (chunk) => {
        sends++;
        if (sends === 1) {
          throw new KoraRefusedError("rate-limit", {
            message: "busy",
            cause: undefined,
          });
        }
        buffer.write(chunk);
        return "sig";
      },
      confirm: async () => undefined,
      fetchBufferData: async () => buffer.data,
      onProgress: noop,
      signal: new AbortController().signal,
    })(bytes);

    expect(sends).toBeGreaterThan(1);
    expect(Buffer.from(buffer.data.subarray(METADATA_LEN))).toEqual(
      Buffer.from(bytes)
    );
  });

  it("ends with the deployer's refusal when retrying cannot help", async () => {
    const refusal = new KoraRefusedError("usage-limit", {
      message: "limit",
      cause: undefined,
    });

    await expect(
      writeBufferWith({
        send: async () => {
          throw refusal;
        },
        confirm: async () => undefined,
        fetchBufferData: async () => bufferOf(10).data,
        onProgress: noop,
        signal: new AbortController().signal,
      })(new Uint8Array(10).fill(1))
    ).rejects.toBe(refusal);
  });

  it("gives up after rounds in a row that land nothing", async () => {
    const send = vi.fn(async () => "sig");

    await expect(
      writeBufferWith({
        send,
        confirm: async () => undefined,
        fetchBufferData: async () => bufferOf(10).data,
        onProgress: noop,
        signal: new AbortController().signal,
      })(new Uint8Array(10).fill(1))
    ).rejects.toThrow(/never landed: no chunk landed in 5 rounds/);
    expect(send).toHaveBeenCalledTimes(5);
  });

  it("sends nothing once stopped", async () => {
    const abort = new AbortController();
    abort.abort();
    const send = vi.fn(async () => "sig");

    await writeBufferWith({
      send,
      confirm: async () => undefined,
      fetchBufferData: async () => bufferOf(10).data,
      onProgress: noop,
      signal: abort.signal,
    })(new Uint8Array(10));

    expect(send).not.toHaveBeenCalled();
  });

  it("sends slower after a rate limit", async () => {
    vi.useFakeTimers();
    const bytes = new Uint8Array(KORA_WRITE_CHUNK_SIZE * 9).fill(1);
    const buffer = bufferOf(bytes.length);
    const sentAt: number[] = [];

    const run = writeBufferWith({
      send: async (chunk) => {
        sentAt.push(Date.now());
        if (sentAt.length === 1) throw rateLimited();
        buffer.write(chunk);
        return "sig";
      },
      confirm: async () => undefined,
      fetchBufferData: async () => buffer.data,
      onProgress: noop,
      signal: new AbortController().signal,
    })(bytes);
    await vi.advanceTimersByTimeAsync(60_000);
    await run;

    // Four writes a second at the start; half that after the refusal, once the turns already taken are over
    const gap = sentAt[8] - sentAt[7];
    expect(gap).toBeGreaterThanOrEqual(500);
  });

  it("ends with the deployer's own refusal when it answered none of the rounds", async () => {
    vi.useFakeTimers();
    const refusal = unreachable();
    const ended = writeBufferWith({
      send: async () => {
        throw refusal;
      },
      confirm: async () => undefined,
      fetchBufferData: async () => bufferOf(10).data,
      onProgress: noop,
      signal: new AbortController().signal,
    })(new Uint8Array(10).fill(1)).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(120_000);

    expect(await ended).toBe(refusal);
  });

  it("ends a round early when the deployer answers no write of a large program", async () => {
    vi.useFakeTimers();
    const send = vi.fn(async () => {
      throw unreachable();
    });
    const bytes = new Uint8Array(KORA_WRITE_CHUNK_SIZE * 200).fill(1);
    const ended = writeBufferWith({
      send,
      confirm: async () => undefined,
      fetchBufferData: async () => bufferOf(bytes.length).data,
      onProgress: noop,
      signal: new AbortController().signal,
    })(bytes).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(600_000);
    await ended;

    // Five rounds of eight failures, and the three more writes in flight as the eighth fails
    expect(send.mock.calls.length).toBeLessThanOrEqual(5 * (8 + 3));
  });

  it("gives up on a read-back RPC that never answers within one wait", async () => {
    vi.useFakeTimers();
    let ended: unknown;
    void writeBufferWith({
      send: async () => "sig",
      confirm: async () => undefined,
      fetchBufferData: () => new Promise(() => undefined),
      onProgress: noop,
      signal: new AbortController().signal,
    })(new Uint8Array(10).fill(1)).catch((e: unknown) => (ended = e));
    await vi.advanceTimersByTimeAsync(61_000);

    expect(ended).toBeInstanceOf(Error);
  });
});
