import type { PublicKey } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  initTelemetry,
  memoryProvider,
  resetTelemetry,
} from "@/shared/lib/telemetry";

import type { ClosingDateConnection } from "./closes";
import {
  fetchClosingDateWith,
  formatClosingDate,
  resetClosingWarnings,
  trackClosingWarnedFor,
} from "./closes";

/** A day in the reader's zone, at noon */
const at = (month: number, day: number) =>
  new Date(2026, month, day, 12).getTime();

/** A connection whose latest transaction landed at `time` */
const latestAt = (time: number) =>
  ({
    getSignaturesForAddress: vi.fn(async () => [
      { blockTime: Math.floor(time / 1000) },
    ]),
  } as unknown as ClosingDateConnection);

const PROGRAM = {} as PublicKey;

describe("client-v2-kora-deploy: The date moves", () => {
  it("reads the date again from the new latest transaction", async () => {
    const first = latestAt(at(11, 4));
    const closesFirst = await fetchClosingDateWith(first)(PROGRAM);
    expect(formatClosingDate(closesFirst ?? 0)).toBe("11 Dec");

    const second = latestAt(at(11, 6));
    const closesSecond = await fetchClosingDateWith(second)(PROGRAM);
    expect(formatClosingDate(closesSecond ?? 0)).toBe("13 Dec");
  });
});

describe("client-v2-deploy: Warning shown twice", () => {
  let sent: ReturnType<typeof memoryProvider>;
  beforeEach(() => {
    resetClosingWarnings();
    sent = memoryProvider();
    initTelemetry({ providers: [sent] });
  });
  afterEach(() => resetTelemetry());

  it("sends deploy_closing_warned once for a program shown twice", () => {
    trackClosingWarnedFor("ProgramA");
    trackClosingWarnedFor("ProgramA");

    expect(sent.events).toEqual([
      expect.objectContaining({ name: "deploy_closing_warned", params: {} }),
    ]);
  });

  it("sends it again for another program", () => {
    trackClosingWarnedFor("ProgramA");
    trackClosingWarnedFor("ProgramB");

    expect(sent.events).toHaveLength(2);
  });
});
