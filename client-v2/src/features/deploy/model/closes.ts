import type { Connection, PublicKey } from "@solana/web3.js";

import { deployTelemetry } from "./telemetry";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A Kora program closes after this long with no transaction (the deployer's reaper) */
const CLOSES_AFTER_MS = 7 * DAY_MS;

/** {@link CLOSES_AFTER_MS} in words, with no full stop: the stage adds the date after it */
export const CLOSES_RULE = `Closes after ${
  CLOSES_AFTER_MS / DAY_MS
} days with no transactions`;

/** The warning starts this long before the closing date */
const WARN_BEFORE_MS = 2 * DAY_MS;

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** What `fetchClosingDateWith` needs of a connection */
export type ClosingDateConnection = Pick<Connection, "getSignaturesForAddress">;

/**
 * When a Kora program closes, in epoch milliseconds: the `blockTime` of its
 * latest transaction plus 7 days, the reading the deployer's reaper makes.
 * `undefined` while the program has no transaction or the
 * cluster gave the latest none a time. Read at `confirmed`, so a deploy or a
 * call that just landed moves the date without waiting to be finalized.
 *
 * @throws the RPC's error
 */
export const fetchClosingDateWith =
  (connection: ClosingDateConnection) =>
  async (program: PublicKey): Promise<number | undefined> => {
    const [latest] = await connection.getSignaturesForAddress(
      program,
      { limit: 1 },
      "confirmed"
    );
    const blockTime = latest?.blockTime;
    if (typeof blockTime !== "number") return undefined;
    return blockTime * 1000 + CLOSES_AFTER_MS;
  };

/** Whether the program closes within the warning window of `now`, or already closed */
export const isClosingSoonWith = (now: number) => (closesAt: number) =>
  closesAt - now <= WARN_BEFORE_MS;

/** The closing date as "11 Dec", in the reader's time zone */
export const formatClosingDate = (closesAt: number): string => {
  const date = new Date(closesAt);
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
};

/** The programs this session warned about, by id; the id never leaves the page */
const warnedPrograms = new Set<string>();

/**
 * Send `deploy_closing_warned` once per program and session, for the Deploy
 * stage showing its closing warning (a second visit sends nothing).
 */
export const trackClosingWarnedFor = (programId: string) => {
  if (warnedPrograms.has(programId)) return;
  warnedPrograms.add(programId);
  deployTelemetry.track("deploy_closing_warned", {});
};

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeAll, beforeEach, afterEach } =
    import.meta.vitest;

  /** 4 December, noon in the reader's zone, as the scenarios' "latest transaction" */
  const at = (month: number, day: number) =>
    new Date(2026, month, day, 12).getTime();

  /** A connection whose latest transaction landed at `time`; no `time` means none */
  const latestAt = (time: number | undefined) => {
    const getSignaturesForAddress = vi.fn(async () =>
      time === undefined
        ? []
        : [{ blockTime: Math.floor(time / 1000) } as { blockTime: number }]
    );
    return {
      connection: {
        getSignaturesForAddress,
      } as unknown as ClosingDateConnection,
      getSignaturesForAddress,
    };
  };
  const PROGRAM = {} as PublicKey;

  describe("features/deploy/model/closes", () => {
    describe("fetchClosingDateWith", () => {
      it("asks for the latest signature only", async () => {
        const { connection, getSignaturesForAddress } = latestAt(at(11, 4));
        await fetchClosingDateWith(connection)(PROGRAM);
        expect(getSignaturesForAddress).toHaveBeenCalledWith(
          PROGRAM,
          { limit: 1 },
          "confirmed"
        );
      });

      it("adds 7 days to the transaction's time", async () => {
        const { connection } = latestAt(at(11, 4));
        expect(await fetchClosingDateWith(connection)(PROGRAM)).toBe(
          at(11, 4) + 7 * DAY_MS
        );
      });

      it("answers nothing for a program with no transaction", async () => {
        const { connection } = latestAt(undefined);
        expect(await fetchClosingDateWith(connection)(PROGRAM)).toBeUndefined();
      });

      it("answers nothing when the latest transaction has no time", async () => {
        const connection = {
          getSignaturesForAddress: async () => [{ blockTime: undefined }],
        } as unknown as ClosingDateConnection;
        expect(await fetchClosingDateWith(connection)(PROGRAM)).toBeUndefined();
      });
    });

    describe("isClosingSoonWith", () => {
      const isSoon = isClosingSoonWith(at(11, 4));

      it("warns from 2 days before the date", () => {
        expect(isSoon(at(11, 6))).toBe(true);
        expect(isSoon(at(11, 5))).toBe(true);
      });

      it("keeps quiet before that", () => {
        expect(isSoon(at(11, 7))).toBe(false);
      });

      it("warns for a date already past", () => {
        expect(isSoon(at(11, 3))).toBe(true);
      });
    });

    describe("trackClosingWarnedFor", () => {
      let telemetry: typeof import("@/shared/lib/telemetry");
      let sent: ReturnType<typeof telemetry.memoryProvider>;
      beforeAll(async () => {
        telemetry = await import("@/shared/lib/telemetry");
      });
      beforeEach(() => {
        sent = telemetry.memoryProvider();
        telemetry.initTelemetry({ providers: [sent] });
      });
      afterEach(() => telemetry.resetTelemetry());

      // The session's memory outlives a test, so each test takes ids of its own
      it("sends it again for another program, and once for each", () => {
        trackClosingWarnedFor("ProgramC");
        trackClosingWarnedFor("ProgramC");
        trackClosingWarnedFor("ProgramD");

        expect(sent.events).toHaveLength(2);
      });
    });

    describe("formatClosingDate", () => {
      it("writes the day and the short month", () => {
        expect(formatClosingDate(at(11, 11))).toBe("11 Dec");
        expect(formatClosingDate(at(8, 3))).toBe("3 Sep");
      });
    });
  });
}
