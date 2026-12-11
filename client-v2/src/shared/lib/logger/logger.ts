import { isStorageLost } from "@/shared/lib/indexeddb-retry";
import { isPlainRefusal } from "@/shared/lib/plain-refusal";

import { consoleProvider, reportProviderFailure } from "./providers/console";
import type { Level } from "./severity";
import { isReported } from "./severity";
import type { LogEntry, LogOptions, LogProvider, Namespace } from "./types";

// Read on every call: module-level loggers exist before `initLogger` runs
let providers: LogProvider[] = [consoleProvider()];

/** Bounds the reports kept before `initLogger`, so a never-initialised app cannot grow it */
const BUFFER_LIMIT = 50;

let initialised = false;
// Reports made before the first `initLogger`, such as during module import
const pending: LogEntry[] = [];
// Reports past `BUFFER_LIMIT`, counted so the first `initLogger` can say how many
let dropped: { count: number; firstNs: Namespace } | undefined;

/** Keeps a thrown non-Error value as `cause`, so it is not lost */
export const toError = (value: unknown): Error =>
  value instanceof Error ? value : new Error(String(value), { cause: value });

/**
 * The `Error` a logged value becomes. `null` and `undefined` carry no message
 * and no stack, and `toError` turned them into "Error: null" with nothing to
 * say who logged them (Sentry SOLANA-PLAYGROUND-19, -1F, -1G); this message
 * names the namespace that logged one, or says that nothing caught it, and
 * the stack is taken here, at the log call.
 *
 * @param from the namespace that logged the value, or `unhandled` when the
 * global handler did
 * @returns for the value logged, its `Error`
 */
const toErrorFor =
  (from: Namespace | "unhandled") =>
  (value: unknown): Error => {
    if (value !== null && value !== undefined) return toError(value);
    const message =
      from === "unhandled"
        ? `a promise rejected with ${String(value)} and nothing caught it`
        : `${from} logged ${String(value)} instead of an Error`;
    return new Error(message, { cause: value });
  };

const deliver = (entry: LogEntry, to: LogProvider[]) => {
  for (const provider of to) {
    try {
      provider.log(entry);
    } catch (error) {
      reportProviderFailure(error);
    }
  }
};

const send = (entry: LogEntry) => {
  deliver(entry, providers);
  if (!initialised && entry.report) keepPending(entry);
};

const keepPending = (entry: LogEntry) => {
  if (pending.length < BUFFER_LIMIT) {
    pending.push(entry);
  } else if (dropped) {
    dropped.count += 1;
  } else {
    dropped = { count: 1, firstNs: entry.ns };
    // Printed now as well, for an app that never reaches `initLogger`; not
    // reported, so it is not buffered behind the reports it is about
    send({
      ns: "logger:buffer",
      level: "warn",
      message: "reports dropped: the logger is not initialised",
      context: { kept: BUFFER_LIMIT, firstDropped: entry.ns },
      report: false,
      unhandled: false,
    });
  }
};

/** One reported entry counting the reports `keepPending` dropped, sent once by the first `initLogger` */
const droppedSummary = ({
  count,
  firstNs,
}: {
  count: number;
  firstNs: Namespace;
}): LogEntry => ({
  ns: "logger:buffer",
  level: "warn",
  message: "reports dropped before the logger started",
  context: { kept: BUFFER_LIMIT, dropped: count, firstDropped: firstNs },
  report: true,
  unhandled: false,
});

/**
 * Replaces the providers every logger sends to, including loggers created
 * earlier. The first call also delivers, in order, the reports made before
 * it to every provider not marked `replay: false`. Reports dropped past the
 * buffer then go out as one reported summary to every provider, `replay:
 * false` included. Later calls replay nothing, so pass the final provider set
 * on the first call.
 */
export const initLogger = (options: { providers: LogProvider[] }) => {
  providers = options.providers;
  if (initialised) return;
  initialised = true;
  const replayTo = providers.filter((provider) => provider.replay !== false);
  for (const entry of pending.splice(0)) deliver(entry, replayTo);
  if (dropped) deliver(droppedSummary(dropped), providers);
};

/** Test seam: back to the console-only default, before `initLogger` */
export const resetLogger = () => {
  providers = [consoleProvider()];
  initialised = false;
  pending.length = 0;
  dropped = undefined;
};

type ErrorOptions = LogOptions & { unhandled?: boolean };

export interface Log {
  panic(error: unknown, options?: Omit<ErrorOptions, "report">): void;
  error(error: unknown, options?: LogOptions): void;
  /** An `Error` keeps its message and stack, as `error` does */
  warn(message: string | Error, options?: LogOptions): void;
  info(message: string, options?: Omit<LogOptions, "report">): void;
  debug(message: string, options?: Omit<LogOptions, "report">): void;
}

/**
 * A logger whose entries carry `ns` unless a call passes its own.
 *
 * @example
 * ```ts
 * const log = createLogger("persistence:sync");
 * log.error(error, { report: true, context: { projectId } });
 * ```
 */
export const createLogger = (ns: Namespace): Log => {
  const entry = (
    level: Level,
    options: ErrorOptions | undefined,
    fields: Pick<LogEntry, "message" | "error">
  ): LogEntry => ({
    ns: options?.ns ?? ns,
    level,
    ...fields,
    context: options?.context,
    // A files database gone under the page fails every request after it;
    // `shared/lib/storage-lost` reports it once, and no copy is reported again.
    // A plain refusal (`isPlainRefusal`) is an error whose producer says it is
    // the user's to act on, shown and never a failure, so a caller's
    // `report: true` does not reach error tracking: a catch that reports every
    // rejection, such as a catalog card's Open, cannot send one (HOO-3117).
    // An unhandled one is still reported: nothing caught it, so nothing
    // showed the user why
    report:
      isReported(level, options?.report === true) &&
      !isStorageLost(fields.error) &&
      !(isPlainRefusal(fields.error) && options?.unhandled !== true),
    unhandled: options?.unhandled === true,
  });

  return {
    panic: (error, options) => {
      const from = options?.unhandled ? "unhandled" : options?.ns ?? ns;
      send(entry("panic", options, { error: toErrorFor(from)(error) }));
    },
    error: (error, options) => {
      const from = options?.ns ?? ns;
      send(entry("error", options, { error: toErrorFor(from)(error) }));
    },
    warn: (message, options) =>
      send(
        entry(
          "warn",
          options,
          message instanceof Error ? { error: message } : { message }
        )
      ),
    info: (message, options) => send(entry("info", options, { message })),
    debug: (message, options) => send(entry("debug", options, { message })),
  };
};

/** For one-off and legacy calls; a slice that logs often binds its own with `createLogger` */
export const Logger = createLogger("app:common");

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeAll, beforeEach, afterEach } =
    import.meta.vitest;
  describe("shared/lib/logger/logger", () => {
    let memoryProvider: typeof import("./providers/memory").memoryProvider;
    beforeAll(async () => {
      ({ memoryProvider } = await import("./providers/memory"));
    });
    // Created at import, before any `initLogger` in this file runs
    const early = createLogger("persistence:sync");

    let logged: ReturnType<typeof memoryProvider>;

    beforeEach(() => {
      logged = memoryProvider();
      initLogger({ providers: [logged] });
    });

    afterEach(() => resetLogger());

    describe("a files database gone under the page", () => {
      const gone = () =>
        Object.assign(new Error("solana-playground is gone"), {
          name: "DatabaseReplacedError",
        });

      it.each([
        ["error", () => Logger.error(gone(), { report: true })],
        ["warn", () => Logger.warn(gone(), { report: true })],
        ["panic", () => Logger.panic(gone())],
      ])("should log a %s but never report it", (_, call) => {
        call();

        expect(logged.entries).toEqual([
          expect.objectContaining({ report: false }),
        ]);
      });

      it("should still report another error", () => {
        Logger.error(new Error("x"), { report: true });

        expect(logged.entries[0].report).toBe(true);
      });
    });

    describe("a plain refusal", () => {
      // The explorer's limit refusal, as `ExplorerLimitError` carries it
      const refusal = () =>
        Object.assign(
          new Error(
            "src/processor.rs is 165 KB. A file can be at most 128 KB."
          ),
          { name: "ExplorerLimitError", isPlain: true }
        );

      it.each([
        ["error", () => Logger.error(refusal(), { report: true })],
        ["warn", () => Logger.warn(refusal(), { report: true })],
        ["panic", () => Logger.panic(refusal())],
      ])("should log a %s but never report it", (_, call) => {
        call();

        expect(logged.entries).toEqual([
          expect.objectContaining({ report: false }),
        ]);
      });

      // Nothing caught it, so nothing showed the user the refusal
      it("should still report one nobody handled", () => {
        Logger.panic(refusal(), { unhandled: true });

        expect(logged.entries[0].report).toBe(true);
      });

      it("should still report an error that is not marked plain", () => {
        Logger.error(Object.assign(new Error("x"), { isPlain: false }), {
          report: true,
        });

        expect(logged.entries[0].report).toBe(true);
      });
    });

    describe("namespace", () => {
      it.each([
        [
          "the default",
          () => Logger.warn("clipboard unavailable"),
          "app:common",
        ],
        [
          "a per-call option",
          () => Logger.error(new Error("x"), { ns: "wallet:connect" }),
          "wallet:connect",
        ],
        [
          "a bound logger",
          () => createLogger("auth:popup").error(new Error("x")),
          "auth:popup",
        ],
        [
          "a per-call option over a bound logger",
          () => createLogger("auth:popup").warn("x", { ns: "auth:session" }),
          "auth:session",
        ],
      ])("should record %s", (_, act, ns) => {
        act();

        expect(logged.entries.map((entry) => entry.ns)).toEqual([ns]);
      });
    });

    it("should send entries from a logger created before initLogger to the later providers", () => {
      early.error(new Error("push rejected"));

      expect(logged.entries).toHaveLength(1);
    });

    describe("an error that is null or undefined", () => {
      // eslint-disable-next-line unicorn/no-null -- the value logged instead of an Error
      it.each([null, undefined])(
        "should name the namespace that logged %s",
        (value) => {
          createLogger("editor:editor").error(value);

          const [{ error }] = logged.entries;
          expect(error?.message).toBe(
            `editor:editor logged ${String(value)} instead of an Error`
          );
          expect(error?.cause).toBe(value);
          expect(error?.stack).toContain(error?.message);
        }
      );

      it("should name the namespace a call passes", () => {
        Logger.error(undefined, { ns: "wallet:connect" });

        expect(logged.entries[0].error?.message).toBe(
          "wallet:connect logged undefined instead of an Error"
        );
      });

      it("should say that nothing caught an unhandled rejection with null", () => {
        // eslint-disable-next-line unicorn/no-null -- the rejection value the logger must name
        createLogger("logger:global").panic(null, { unhandled: true });

        expect(logged.entries[0].error?.message).toBe(
          "a promise rejected with null and nothing caught it"
        );
      });
    });

    describe("before initLogger", () => {
      beforeEach(() => {
        resetLogger();
        vi.spyOn(console, "error").mockImplementation(() => {});
        vi.spyOn(console, "warn").mockImplementation(() => {});
      });
      afterEach(() => vi.restoreAllMocks());

      it("should deliver a reported entry once, after the first initLogger", () => {
        early.error(new Error("bad tutorial definition"), { report: true });

        initLogger({ providers: [logged] });
        initLogger({ providers: [logged] });

        expect(logged.entries).toMatchObject([
          { ns: "persistence:sync", report: true },
        ]);
      });

      it("should replay the kept reports in the order they were made", () => {
        early.error(new Error("first"), { report: true });
        early.error(new Error("second"), { report: true });

        initLogger({ providers: [logged] });

        expect(logged.entries.map((entry) => entry.error?.message)).toEqual([
          "first",
          "second",
        ]);
      });

      it("should not replay a report made after the first initLogger", () => {
        initLogger({ providers: [memoryProvider()] });
        early.error(new Error("x"), { report: true });

        initLogger({ providers: [logged] });

        expect(logged.entries).toEqual([]);
      });

      it("should drop the kept reports on resetLogger", () => {
        early.error(new Error("x"), { report: true });

        resetLogger();
        initLogger({ providers: [logged] });

        expect(logged.entries).toEqual([]);
      });

      it("should not replay an entry that was not reported", () => {
        early.warn("not reported");

        initLogger({ providers: [logged] });

        expect(logged.entries).toEqual([]);
      });

      it("should not replay to a provider that already printed the entry", () => {
        const printed = vi.spyOn(console, "error");
        early.error(new Error("x"), { report: true });
        printed.mockClear();

        initLogger({ providers: [consoleProvider(), logged] });

        expect(printed).not.toHaveBeenCalled();
        expect(logged.entries).toHaveLength(1);
      });

      it("should keep BUFFER_LIMIT reports and send one reported summary counting the rest", () => {
        for (let i = 0; i < BUFFER_LIMIT + 10; i++) {
          early.error(new Error(`e${i}`), { report: true });
        }

        initLogger({ providers: [logged] });
        initLogger({ providers: [logged] });

        expect(logged.entries).toHaveLength(BUFFER_LIMIT + 1);
        expect(logged.entries.at(-1)).toEqual({
          ns: "logger:buffer",
          level: "warn",
          message: "reports dropped before the logger started",
          context: {
            kept: BUFFER_LIMIT,
            dropped: 10,
            firstDropped: "persistence:sync",
          },
          report: true,
          unhandled: false,
        });
      });

      it("should send the summary to every provider, the console included", () => {
        const warned = vi.spyOn(console, "warn");
        for (let i = 0; i <= BUFFER_LIMIT; i++) {
          early.error(new Error(`e${i}`), { report: true });
        }

        initLogger({ providers: [consoleProvider(), logged] });

        expect(warned).toHaveBeenCalledWith(
          "[logger:buffer]",
          "reports dropped before the logger started",
          { kept: BUFFER_LIMIT, dropped: 1, firstDropped: "persistence:sync" }
        );
        expect(logged.entries.at(-1)).toMatchObject({
          ns: "logger:buffer",
          report: true,
        });
      });

      it("should warn on the console at the first drop, before initLogger", () => {
        const warned = vi.spyOn(console, "warn");
        for (let i = 0; i <= BUFFER_LIMIT + 1; i++) {
          early.error(new Error(`e${i}`), { report: true });
        }

        expect(warned).toHaveBeenCalledTimes(1);
        expect(warned).toHaveBeenCalledWith(
          "[logger:buffer]",
          "reports dropped: the logger is not initialised",
          { kept: BUFFER_LIMIT, firstDropped: "persistence:sync" }
        );
      });

      it("should name the first dropped report's namespace and count only reported drops", () => {
        for (let i = 0; i < BUFFER_LIMIT; i++) {
          early.error(new Error(`e${i}`), { report: true });
        }
        early.warn("not reported");
        createLogger("wallet:connect").error(new Error("a"), { report: true });
        early.info("not reported either");
        createLogger("auth:popup").error(new Error("b"), { report: true });

        initLogger({ providers: [logged] });

        expect(logged.entries.at(-1)?.context).toEqual({
          kept: BUFFER_LIMIT,
          dropped: 2,
          firstDropped: "wallet:connect",
        });
      });

      it("should send no summary when the buffer is exactly full", () => {
        for (let i = 0; i < BUFFER_LIMIT; i++) {
          early.error(new Error(`e${i}`), { report: true });
        }

        initLogger({ providers: [logged] });

        expect(logged.entries).toHaveLength(BUFFER_LIMIT);
        expect(
          logged.entries.some((entry) => entry.ns === "logger:buffer")
        ).toBe(false);
      });

      it("should forget the drop count on resetLogger", () => {
        for (let i = 0; i <= BUFFER_LIMIT; i++) {
          early.error(new Error(`e${i}`), { report: true });
        }

        resetLogger();
        initLogger({ providers: [logged] });

        expect(logged.entries).toEqual([]);
      });
    });

    it("should keep the message and stack of an Error passed to warn", () => {
      const error = new Error("name taken");

      Logger.warn(error);

      expect(logged.entries[0]).toMatchObject({
        level: "warn",
        error: { message: "name taken", stack: error.stack },
      });
    });

    it("should keep a thrown non-Error value as the cause", () => {
      Logger.error("timeout");

      const { error } = logged.entries[0];
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toBe("timeout");
      expect(error?.cause).toBe("timeout");
    });

    // The rule itself is covered by the in-source tests of `severity.ts`; this proves the logger applies it
    it("should mark an entry reported by its level's rule, not only by the option", () => {
      Logger.panic(new Error("x"));

      expect(logged.entries[0].report).toBe(true);
    });

    it("should keep delivering to other providers when one throws", () => {
      const printed = vi.spyOn(console, "error").mockImplementation(() => {});
      const broken = {
        log: () => {
          throw new Error("broken");
        },
      };
      initLogger({ providers: [broken, logged] });

      Logger.warn("still delivered");

      expect(logged.entries).toHaveLength(1);
      expect(printed).toHaveBeenCalledWith(
        "[logger:provider] a log provider threw",
        expect.any(Error)
      );
    });
  });
}
