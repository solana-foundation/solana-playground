/**
 * Where persistence failures go instead of being swallowed.
 *
 * Everything in this slice catches: a lost write must not take the panel down,
 * and an unreachable server must not stop the app working offline. The cost is
 * that a real fault and an empty conversation used to look identical -- both
 * produced an empty thread and complete silence.
 *
 * So failures are recorded here and reported through the logger at `error`,
 * which reaches the console and error tracking in production too: this fires
 * when data the user created failed to be stored, retrieved or synced. Four
 * kinds of failure are recorded and warned of, never reported:
 *
 * - a request that did not come back (`transportCause`): its connection
 *   dropped, or it ran out of our time limit. Also counted
 *   (`sync_request_dropped`, by `cause`): the next push, pull or reconcile
 *   asks again, and each one reached Sentry as noise (SOLANA-PLAYGROUND-E,
 *   SOLANA-PLAYGROUND-53).
 * - the browser's storage not opening in time (`isOpenTimeout`): a slow
 *   device or a stalled WebKit, not a defect (SOLANA-PLAYGROUND-2T); the store
 *   keeps that open for its next request (`limitOpenWith`).
 * - a sync route's 401 (`reportRefused`): most often the session ended, which
 *   the account row says (SOLANA-PLAYGROUND-4G, SOLANA-PLAYGROUND-51). Not the
 *   thread reads an account deletion waits on: those are reported.
 * - another account's project left alone (`reportExpected`): the right answer
 *   on a shared browser (SOLANA-PLAYGROUND-4J, SOLANA-PLAYGROUND-3Z).
 *
 * An `AbortError` is still reported: here it is as likely an aborted IndexedDB
 * write as a request the browser let go. A sync request whose time limit fired
 * is read as a timeout before it gets here (`timeoutErrorOf`), on engines that
 * drop the signal's reason.
 *
 * While diagnosing, the whole list is one command away in the browser console:
 *
 *   __pgSyncDiagnostics.failures()
 */
import { isNetworkFailure } from "@/shared/lib/ai";
import { isOpenTimeout } from "@/shared/lib/indexeddb-retry";
import { isMissing } from "@/shared/lib/is-missing";
import { createLogger } from "@/shared/lib/logger";

import type { DroppedCauseParam, DroppedOpParam } from "./telemetry";
import { DROPPED_OPS, persistenceTelemetry } from "./telemetry";

/** The first word of an operation, as `sync_request_dropped` counts it */
const opOf = (what: string): DroppedOpParam => {
  const word = what.split(" ", 1)[0];
  return DROPPED_OPS.find((op) => op === word) ?? "other";
};

const log = createLogger("persistence:diagnostics");

/**
 * The name of a thrown value, read by name rather than by class: a
 * `DOMException` is not an `Error` everywhere (jsdom's is not)
 */
const nameOf = (error: unknown) =>
  typeof error === "object" && error !== null && "name" in error
    ? String(error.name)
    : undefined;

export interface Failure {
  what: string;
  error: unknown;
  at: string;
}

/** Enough to see a pattern, bounded so a failing loop cannot grow forever */
const MAX = 20;

const failures: Failure[] = [];

/**
 * Why a request did not come back, when it is something asking again may fix:
 * the connection dropped, or it ran out of our time limit. `undefined` for
 * anything else. Also decides whether an upload is tried again (`unsent` in
 * `project-sync`), so the retry and the count cannot disagree.
 */
export const transportCause = (
  error: unknown
): DroppedCauseParam | undefined => {
  if (isNetworkFailure(error)) return "connection";
  if (nameOf(error) === "TimeoutError") return "timeout";
  return undefined;
};

const record = (what: string, error: unknown) => {
  failures.push({ what, error, at: new Date().toISOString() });
  if (failures.length > MAX) failures.shift();
};

/**
 * Record an outcome sync chose on purpose, and warn of it. It is listed with
 * the failures, since the user's work is not being saved, but nothing broke,
 * so error tracking does not hear of it.
 */
export const reportExpected = (what: string) => {
  record(what, undefined);
  log.warn(what, { context: { what } });
};

export const report = (what: string, error: unknown) => {
  record(what, error);
  const context = { what: `${what} failed` };
  // A slow or dropped connection: the next push, pull or reconcile asks
  // again, and the editor retries its own upload on a timer. Each reached
  // Sentry as noise (SOLANA-PLAYGROUND-E, SOLANA-PLAYGROUND-53). Counted by
  // cause, so a route of ours that stalls for everyone still shows, as a rise
  // in timeouts. A timeout is named by what timed out: the bare DOMException
  // says only "signal timed out" (SOLANA-PLAYGROUND-3K).
  const cause = transportCause(error);
  if (cause) {
    log.warn(
      cause === "timeout"
        ? `${what} timed out`
        : `${what} failed: the connection dropped`,
      { context }
    );
    persistenceTelemetry.track("sync_request_dropped", {
      op: opOf(what),
      cause,
    });
    return;
  }
  if (isOpenTimeout(error)) {
    log.warn(`${what} failed: the browser's storage did not open in time`, {
      context,
    });
    return;
  }
  // A failure with no error object, such as an HTTP answer, is named by what
  // failed: logged bare, it reached Sentry as "Error: null"
  const reported =
    error === null || error === undefined ? new Error(what) : error;
  log.error(reported, { report: true, context });
};

/**
 * `report` for a sync route's non-2xx answer; `said` is the server's own words,
 * when it sent any.
 *
 * A 401 is recorded and warned of only. `PgSession.fetchAuthed` has the session
 * read again outside a sign-out or a deletion: if that finds nobody, the account
 * row says so and sync stops, and if it keeps finding the user, that is
 * reported there. The server also answers 401 when its own session lookup
 * fails, and reports that itself (`readSession` in `auth.mjs`).
 */
export const reportRefused = (
  what: string,
  { status, said }: { status: number; said?: string }
) => {
  const refusal = `${what}: HTTP ${status}${said ? ` (${said})` : ""}`;
  if (status !== 401) {
    // eslint-disable-next-line unicorn/no-null -- `report` records `null` for a failure with no exception
    report(refusal, null);
    return;
  }
  // eslint-disable-next-line unicorn/no-null -- as above
  record(refusal, null);
  log.warn(`${refusal}, so the session may have ended`, {
    context: { what: `${what} failed`, status },
  });
};

/** Shared with entities that read the same filesystem (`useTutorialProgress`) */
export { isMissing };

export const getFailures = (): readonly Failure[] => [...failures];

export const getLastFailure = (): Failure | null =>
  failures.length ? failures[failures.length - 1] : null;

export const clearFailures = () => {
  failures.length = 0;
};

// Development only, like the assistant store's own hook: `craco build` sets
// NODE_ENV to production, so this is dropped from the shipped bundle.
if (process.env.NODE_ENV !== "production") {
  (window as unknown as { __pgSyncDiagnostics?: unknown }).__pgSyncDiagnostics =
    { failures: getFailures, last: getLastFailure, clear: clearFailures };
}

if (import.meta.vitest) {
  const { describe, it, expect, beforeAll, beforeEach, afterEach } = import.meta
    .vitest;
  describe("features/persistence/model/diagnostics", () => {
    let initLogger: typeof import("@/shared/lib/logger").initLogger;
    let memoryProvider: typeof import("@/shared/lib/logger").memoryProvider;
    let resetLogger: typeof import("@/shared/lib/logger").resetLogger;
    beforeAll(async () => {
      ({ initLogger, memoryProvider, resetLogger } = await import(
        "@/shared/lib/logger"
      ));
    });
    let logged: ReturnType<typeof memoryProvider>;
    let telemetry: typeof import("@/shared/lib/telemetry");
    let events: ReturnType<typeof telemetry.memoryProvider>;
    beforeAll(async () => {
      telemetry = await import("@/shared/lib/telemetry");
    });
    let openTimedOut: typeof import("@/shared/lib/indexeddb-retry").openTimedOut;
    beforeAll(async () => {
      ({ openTimedOut } = await import("@/shared/lib/indexeddb-retry"));
    });

    beforeEach(() => {
      clearFailures();
      logged = memoryProvider();
      initLogger({ providers: [logged] });
      events = telemetry.memoryProvider();
      telemetry.initTelemetry({ providers: [events] });
    });

    afterEach(() => {
      resetLogger();
      telemetry.resetTelemetry();
    });

    it("records a failure and hands back the newest one", () => {
      const error = new Error("disk full");
      report("write thread", error);

      expect(getLastFailure()).toMatchObject({ what: "write thread", error });
      expect(getFailures()).toHaveLength(1);
    });

    it("should report a failure to error tracking under its namespace", () => {
      const error = new Error("disk full");
      report("write thread", error);

      expect(logged.entries).toEqual([
        expect.objectContaining({
          ns: "persistence:diagnostics",
          level: "error",
          error,
          report: true,
          context: { what: "write thread failed" },
        }),
      ]);
    });

    // `report(what, null)` is a failure with no error object, such as an HTTP
    // answer (Sentry SOLANA-PLAYGROUND-15, -16 and -1D got "Error: null")
    // eslint-disable-next-line unicorn/no-null -- what `report`'s callers pass for no error object
    it.each([null, undefined])(
      "should report a failure that came with %s as an Error named by what failed",
      (value) => {
        report("fetch project p1: HTTP 404", value);

        const [{ error }] = logged.entries;
        expect(error).toBeInstanceOf(Error);
        expect(error?.message).toBe("fetch project p1: HTTP 404");
        expect(getLastFailure()).toMatchObject({
          what: "fetch project p1: HTTP 404",
          error: value,
        });
      }
    );

    it.each([
      // Safari's and Chrome's dropped connection (Sentry SOLANA-PLAYGROUND-E)
      new TypeError("Load failed"),
      new TypeError("Failed to fetch"),
    ])("records, but does not report, a request that got %s", (error) => {
      report("pull thread", error);

      expect(getLastFailure()).toMatchObject({ what: "pull thread", error });
      expect(logged.entries).toEqual([
        expect.objectContaining({
          ns: "persistence:diagnostics",
          level: "warn",
          context: { what: "pull thread failed" },
        }),
      ]);
      expect(logged.entries.some((e) => e.report)).toBe(false);
      expect(events.events.map((e) => [e.name, e.params])).toEqual([
        ["sync_request_dropped", { op: "pull", cause: "connection" }],
      ]);
    });

    it.each([
      // A bug that is also a TypeError
      new TypeError("x.fetch is not a function"),
      // An aborted IndexedDB write, or a timeout where fetch drops the reason
      new DOMException("aborted", "AbortError"),
    ])("still reports %s", (error) => {
      report("write thread", error);

      expect(logged.entries).toEqual([
        expect.objectContaining({ level: "error", report: true }),
      ]);
      expect(events.events).toEqual([]);
    });

    // A slow connection, as a dropped one is: two people on a phone network
    // and a VPN reached Sentry as SOLANA-PLAYGROUND-53, and the next push sent
    // what this one did not. Counted apart from a drop, so a route of ours
    // that hangs for everyone still shows, as a rise in timeouts.
    it("records and counts, but does not report, a request that ran out of time", () => {
      const timeout = new DOMException("signal timed out", "TimeoutError");

      report("push t1", timeout);

      expect(logged.entries).toEqual([
        expect.objectContaining({
          ns: "persistence:diagnostics",
          level: "warn",
          context: { what: "push t1 failed" },
        }),
      ]);
      expect(logged.entries[0].message).toContain("push t1 timed out");
      expect(logged.entries.some((e) => e.report)).toBe(false);
      expect(getLastFailure()).toMatchObject({
        what: "push t1",
        error: timeout,
      });
      expect(events.events.map((e) => [e.name, e.params])).toEqual([
        ["sync_request_dropped", { op: "push", cause: "timeout" }],
      ]);
    });

    it("records, but does not report, a read whose storage did not open in time", async () => {
      const error = openTimedOut("Opening solana-playground timed out");

      report("read chat owner", error);

      expect(getLastFailure()).toMatchObject({
        what: "read chat owner",
        error,
      });
      expect(logged.entries).toEqual([
        expect.objectContaining({
          ns: "persistence:diagnostics",
          level: "warn",
          context: { what: "read chat owner failed" },
        }),
      ]);
      expect(logged.entries.some((e) => e.report)).toBe(false);
    });

    // A signed-out request: `PgSession.fetchAuthed` has the session re-read and
    // the account row says it ended (SOLANA-PLAYGROUND-4G, -51, -55)
    it("records, but does not report, a 401", () => {
      reportRefused("list projects", { status: 401 });

      expect(getLastFailure()?.what).toBe("list projects: HTTP 401");
      expect(logged.entries).toEqual([
        expect.objectContaining({
          ns: "persistence:diagnostics",
          level: "warn",
          context: { what: "list projects failed", status: 401 },
        }),
      ]);
      expect(logged.entries.some((e) => e.report)).toBe(false);
      expect(events.events).toEqual([]);
    });

    it.each([400, 403, 500])("still reports a %i", (status) => {
      reportRefused("list projects", { status, said: "no such column" });

      expect(logged.entries).toEqual([
        expect.objectContaining({ level: "error", report: true }),
      ]);
      expect(logged.entries[0].error?.message).toBe(
        `list projects: HTTP ${status} (no such column)`
      );
    });

    it("counts an operation it does not list as other", () => {
      report("threads of p1", new TypeError("Load failed"));

      expect(events.events.map((e) => e.params)).toEqual([
        { op: "other", cause: "connection" },
      ]);
    });

    it("keeps the list bounded so a failing loop cannot grow it forever", () => {
      for (let i = 0; i < 25; i++) report(`attempt ${i}`, null);

      expect(getFailures()).toHaveLength(20);
      expect(getFailures()[0].what).toBe("attempt 5");
    });

    it("tells a missing file apart from a real fault", () => {
      expect(isMissing({ code: "ENOENT" })).toBe(true);
      expect(isMissing(new Error("ENOENT: no such file"))).toBe(true);
      expect(isMissing(new Error("quota exceeded"))).toBe(false);
      expect(isMissing(undefined)).toBe(false);
    });
  });
}
