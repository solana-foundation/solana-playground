import { isStorageLost } from "@/shared/lib/indexeddb-retry";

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
 * The `Error` a logged value becomes. `null`, `undefined` and an object that
 * is not an `Error` carry no message and no stack: `toError` turned them into
 * "Error: null" or "Error: [object Object]" with nothing to say who logged
 * them or what they were (Sentry SOLANA-PLAYGROUND-19, -1F, -1G, -Z, -2Q).
 * This message names the namespace that logged one, or says that nothing
 * caught it, and describes the value (`describeNonError`). The logger method
 * then restarts the stack of an `Error` made here at its caller
 * (`stackBelow`).
 *
 * @param from the namespace that logged the value, or `unhandled` when the
 * global handler did
 * @returns for the value logged, its `Error`
 */
const toErrorFor =
  (from: Namespace | "unhandled") =>
  (value: unknown): Error => {
    const what = describeNonError(value);
    if (what === undefined) return toError(value);
    const message =
      from === "unhandled"
        ? `a promise rejected with ${what} and nothing caught it`
        : `${from} logged ${what} instead of an Error`;
    return new Error(message, { cause: value });
  };

/** Most keys an object's description lists */
const KEYS_SHOWN = 8;

/** Most characters of an object's own `message` a description keeps */
const MESSAGE_SHOWN = 200;

/**
 * `text` cut to whole words within `MESSAGE_SHOWN` characters, "..." marking
 * the cut. Never inside a word: a key cut short is no longer long enough for
 * the reporter's scrub to recognise and redact, so a word that does not fit
 * goes whole, and one longer than the limit leaves only "...".
 */
const shortened = (text: string) => {
  if (text.length <= MESSAGE_SHOWN) return text;
  const cut = text.lastIndexOf(" ", MESSAGE_SHOWN);
  return cut > 0 ? `${text.slice(0, cut)} ...` : "...";
};

/**
 * An object that is not an `Error`, as a message can name it: its own `code`
 * and `message` where it has them (a wallet's or an RPC's error object, which
 * say what failed), else its keys. Other values are never shown, since they
 * may be anything.
 */
const describeObject = (value: object, kind: string) => {
  const { code, message } = value as { code?: unknown; message?: unknown };
  const shownCode =
    typeof code === "string" || typeof code === "number"
      ? `code ${code}`
      : undefined;
  if (typeof message === "string" && message.trim()) {
    const text = shortened(message.replaceAll(/\s+/g, " ").trim());
    return `${kind} (${shownCode ? `${shownCode}: ` : ""}${text})`;
  }
  const keys = Object.keys(value);
  const more = keys.length > KEYS_SHOWN ? ", ..." : "";
  const listed = keys.length
    ? `keys: ${keys.slice(0, KEYS_SHOWN).join(", ")}${more}`
    : "no keys";
  return `${kind} (${shownCode ? `${shownCode}; ` : ""}${listed})`;
};

/**
 * "an object", or the built-in type its `[object X]` tag names ("an Event",
 * "a Response"). The tag comes from the engine or `Symbol.toStringTag`, so a
 * production build's minifier leaves it alone, unlike a class name.
 */
const kindOf = (tag: string) => {
  const type = /^\[object ([^\]]+)\]$/.exec(tag)?.[1];
  if (!type || type === "Object") return "an object";
  return `${/^[AEIO]/.test(type) ? "an" : "a"} ${type}`;
};

/**
 * How a message names a logged value: `null` and `undefined` by name, an
 * array by its length, a typed array by its size, and any other object that
 * is not an `Error` and whose `String` is only its `[object X]` tag by
 * `describeObject`. Anything else, a string or an object whose `toString`
 * (its own or inherited) says more than the tag, is `undefined`: `toError`
 * keeps it as it is. Reading the
 * object can throw (a getter, a revoked proxy), and a logger that throws
 * loses the report, so such an object is named as unreadable.
 */
const describeNonError = (value: unknown) => {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== "object") return undefined;
  try {
    if (value instanceof Error) return undefined;
    if (Array.isArray(value)) return `an array of ${value.length} items`;
    // Its `String` lists every byte, and a logged key is bytes
    if (ArrayBuffer.isView(value)) {
      return `${kindOf(Object.prototype.toString.call(value))} of ${
        value.byteLength
      } bytes`;
    }
    const tag = Object.prototype.toString.call(value);
    if (stringOf(value) !== tag) return undefined;
    return describeObject(value, kindOf(tag));
  } catch {
    // The value threw while it was read; `cause` still carries it
    return "an object that could not be read";
  }
};

/** `String(value)`, or its tag where the object has no `toString` (no prototype) */
const stringOf = (value: object) =>
  typeof (value as { toString?: unknown }).toString === "function"
    ? String(value)
    : Object.prototype.toString.call(value);

/**
 * Retakes `target`'s stack at the log call, starting at the logger's caller.
 * Sentry would otherwise attach frames taken inside the reporter, the same
 * for every caller, and Chrome's 10-frame limit cut the caller off
 * (SOLANA-PLAYGROUND-4M, -4N, -40). Where the engine has no
 * `captureStackTrace` the stack is left as it was: the logger's own frames on
 * top, the caller's below them.
 *
 * @param below the logger method called; it and every frame above it are left out
 * @returns `target`
 */
const stackBelow = <T extends object>(
  below: (...args: never[]) => void,
  target: T
): T => {
  (
    Error as {
      captureStackTrace?: (target: object, below?: unknown) => void;
    }
  ).captureStackTrace?.(target, below);
  return target;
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
  /**
   * @param below the logger method called, left out of the call site with
   * every frame above it, so the stack starts at its caller
   */
  const entry = ({
    level,
    options,
    fields,
    below,
  }: {
    level: Level;
    options: ErrorOptions | undefined;
    fields: Pick<LogEntry, "message" | "error">;
    below: (...args: never[]) => void;
  }): LogEntry => {
    // A files database gone under the page fails every request after it;
    // `shared/lib/storage-lost` reports it once, and no copy is reported again
    const report =
      isReported(level, options?.report === true) &&
      !isStorageLost(fields.error);
    const unhandled = options?.unhandled === true;
    return {
      ns: options?.ns ?? ns,
      level,
      ...fields,
      context: options?.context,
      report,
      unhandled,
      // A global handler's caller is the handler itself, which says nothing
      ...(report && !unhandled && { callSite: stackBelow(below, new Error()) }),
    };
  };

  // Each method names itself as `below`, so a stack taken here starts at its caller
  const log: Log = {
    panic: (error, options) => {
      const from = options?.unhandled ? "unhandled" : options?.ns ?? ns;
      const made = toErrorFor(from)(error);
      // An `Error` made of a logged non-Error starts at the caller too
      const fields = {
        error: made === error ? made : stackBelow(log.panic, made),
      };
      send(entry({ level: "panic", options, fields, below: log.panic }));
    },
    error: (error, options) => {
      const made = toErrorFor(options?.ns ?? ns)(error);
      const fields = {
        error: made === error ? made : stackBelow(log.error, made),
      };
      send(entry({ level: "error", options, fields, below: log.error }));
    },
    warn: (message, options) => {
      const fields =
        message instanceof Error ? { error: message } : { message };
      send(entry({ level: "warn", options, fields, below: log.warn }));
    },
    info: (message, options) =>
      send(
        entry({ level: "info", options, fields: { message }, below: log.info })
      ),
    debug: (message, options) =>
      send(
        entry({
          level: "debug",
          options,
          fields: { message },
          below: log.debug,
        })
      ),
  };
  return log;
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

    describe("the call site of a reported entry", () => {
      // Named, so the frame can be found in the stack
      function warnsFromHere() {
        Logger.warn("model request failed", { report: true });
      }
      function errsFromHere() {
        Logger.error(new Error("x"), { report: true });
      }
      function panicsFromHere() {
        Logger.panic(new Error("x"));
      }
      function logsAStringFromHere() {
        Logger.error("push rejected", { report: true });
      }
      function logsUndefinedFromHere() {
        Logger.error(undefined, { report: true });
      }
      const firstFrameOf = (stack: string | undefined) =>
        stack?.split("\n").find((line) => line.trim().startsWith("at "));

      it.each([
        { level: "warn", call: warnsFromHere },
        { level: "error", call: errsFromHere },
        { level: "panic", call: panicsFromHere },
      ])(
        "should start a $level's stack at the caller, not in the logger",
        ({ call }) => {
          call();

          expect(firstFrameOf(logged.entries[0].callSite?.stack)).toContain(
            call.name
          );
        }
      );

      it.each([
        { value: "a string", call: logsAStringFromHere },
        { value: "undefined", call: logsUndefinedFromHere },
      ])(
        "should start the stack of the Error it makes of $value at the caller",
        ({ call }) => {
          call();

          expect(firstFrameOf(logged.entries[0].error?.stack)).toContain(
            call.name
          );
        }
      );

      it("should leave a logged Error's own stack alone", () => {
        const thrown = new Error("x");
        const { stack } = thrown;
        Logger.error(thrown, { report: true });

        expect(logged.entries[0].error?.stack).toBe(stack);
      });

      it("should still take one, with the caller below the logger's frames, where the engine has no captureStackTrace", () => {
        const original = Error.captureStackTrace;
        Object.defineProperty(Error, "captureStackTrace", {
          value: undefined,
          configurable: true,
          writable: true,
        });
        try {
          warnsFromHere();
        } finally {
          Object.defineProperty(Error, "captureStackTrace", {
            value: original,
            configurable: true,
            writable: true,
          });
        }

        expect(logged.entries[0].callSite?.stack).toContain("warnsFromHere");
      });

      it("should take none for an entry that is not reported", () => {
        Logger.warn("clipboard unavailable");

        expect(logged.entries[0].callSite).toBeUndefined();
      });

      it("should take none for an unhandled one: its caller is the global handler", () => {
        Logger.panic(new Error("x"), { unhandled: true });

        expect(logged.entries[0].callSite).toBeUndefined();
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

    describe("an error that is an object, not an Error", () => {
      it("should name an unhandled rejection's object by its own code and message", () => {
        createLogger("logger:global").panic(
          { code: 4001, message: "User rejected the request." },
          { unhandled: true }
        );

        const { error } = logged.entries[0];
        expect(error?.message).toBe(
          "a promise rejected with an object (code 4001: User rejected the request.) and nothing caught it"
        );
        expect(error?.cause).toEqual({
          code: 4001,
          message: "User rejected the request.",
        });
      });

      it("should list the keys of an object with no message, never their values", () => {
        createLogger("wallet:connect").error({
          isTrusted: true,
          secret: "s3cr3t",
        });

        const { error } = logged.entries[0];
        expect(error?.message).toBe(
          "wallet:connect logged an object (keys: isTrusted, secret) instead of an Error"
        );
        expect(error?.message).not.toContain("s3cr3t");
      });

      it("should name a built-in object's type from its tag", () => {
        createLogger("logger:global").panic(new Event("error"), {
          unhandled: true,
        });

        expect(logged.entries[0].error?.message).toMatch(
          /^a promise rejected with an Event \(/
        );
      });

      it("should list at most eight keys", () => {
        const many = Object.fromEntries(
          Array.from({ length: 10 }, (_, i) => [`k${i}`, i])
        );
        createLogger("logger:global").panic(many, { unhandled: true });

        expect(logged.entries[0].error?.message).toBe(
          "a promise rejected with an object (keys: k0, k1, k2, k3, k4, k5, k6, k7, ...) and nothing caught it"
        );
      });

      it("should keep a code with no message beside the keys", () => {
        createLogger("logger:global").panic(
          { code: "ECONNRESET", data: 1 },
          { unhandled: true }
        );

        expect(logged.entries[0].error?.message).toBe(
          "a promise rejected with an object (code ECONNRESET; keys: code, data) and nothing caught it"
        );
      });

      it("should cut a long message to whole words within 200 characters, on one line", () => {
        const key = "K".repeat(88);
        createLogger("logger:global").panic(
          { message: `first\n${"x".repeat(150)} ${"y".repeat(40)} ${key}` },
          { unhandled: true }
        );

        const message = logged.entries[0].error?.message ?? "";
        expect(message).toContain(
          `(first ${"x".repeat(150)} ${"y".repeat(40)} ...)`
        );
        expect(message).not.toContain("K");
        expect(message).not.toContain("\n");
      });

      it("should drop a single word longer than 200 characters whole", () => {
        createLogger("logger:global").panic(
          { message: "K".repeat(300) },
          { unhandled: true }
        );

        expect(logged.entries[0].error?.message).toBe(
          "a promise rejected with an object (...) and nothing caught it"
        );
      });

      it.each([
        [
          "a getter that throws",
          Object.defineProperty({}, "message", {
            enumerable: true,
            get: () => {
              throw new Error("getter");
            },
          }),
        ],
        [
          "a revoked proxy",
          (() => {
            const { proxy, revoke } = Proxy.revocable({}, {});
            revoke();
            return proxy;
          })(),
        ],
      ])("should still log an object it cannot read: %s", (_, value) => {
        createLogger("logger:global").panic(value, { unhandled: true });

        expect(logged.entries[0].error?.message).toBe(
          "a promise rejected with an object that could not be read and nothing caught it"
        );
      });

      it("should keep an object's own toString", () => {
        createLogger("logger:global").panic(
          { toString: () => "custom failure" },
          { unhandled: true }
        );

        expect(logged.entries[0].error?.message).toBe("custom failure");
      });

      it("should name an object with no prototype by its keys", () => {
        const bare = Object.assign(Object.create(null) as object, { id: 1 });
        createLogger("logger:global").panic(bare, { unhandled: true });

        expect(logged.entries[0].error?.message).toBe(
          "a promise rejected with an object (keys: id) and nothing caught it"
        );
      });

      it("should name an array by its length", () => {
        createLogger("logger:global").panic([{}, {}], { unhandled: true });

        expect(logged.entries[0].error?.message).toBe(
          "a promise rejected with an array of 2 items and nothing caught it"
        );
      });

      it("should name a typed array by its size, never its bytes", () => {
        createLogger("wallet:connect").error(new Uint8Array([7, 8, 9]));

        expect(logged.entries[0].error?.message).toBe(
          "wallet:connect logged a Uint8Array of 3 bytes instead of an Error"
        );
      });

      it("should say an object has no keys", () => {
        createLogger("logger:global").panic({}, { unhandled: true });

        expect(logged.entries[0].error?.message).toBe(
          "a promise rejected with an object (no keys) and nothing caught it"
        );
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
