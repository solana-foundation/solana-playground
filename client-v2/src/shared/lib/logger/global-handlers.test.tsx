import { render, screen } from "@testing-library/react";

import { namedError } from "@/shared/lib/indexeddb-retry";

import { LoggerErrorBoundary } from "./error-boundary";
import { installGlobalHandlers, markExpected } from "./global-handlers";
import { initLogger, resetLogger } from "./logger";
import { memoryProvider } from "./providers/memory";

const recover = vi.hoisted(() => vi.fn(() => ({ outcome: "reload" as const })));
vi.mock("@/shared/lib/stale-release", async (importOriginal) => {
  const { isChunkLoadError, isStaleChunkError } = await importOriginal<
    typeof import("@/shared/lib/stale-release")
  >();
  return {
    isChunkLoadError,
    isStaleChunkError,
    recoverFromStaleRelease: recover,
  };
});

/** webpack's failure for a chunk the deploy removed */
const chunkError = () => {
  const error = new Error(
    "Loading chunk 812 failed.\n(error: /static/js/812.js)"
  );
  error.name = "ChunkLoadError";
  return error;
};

let logged: ReturnType<typeof memoryProvider>;

beforeEach(() => {
  recover.mockClear();
  logged = memoryProvider();
  initLogger({ providers: [logged] });
});

afterEach(() => {
  resetLogger();
});

describe("installGlobalHandlers", () => {
  let uninstall: () => void;

  beforeEach(() => {
    uninstall = installGlobalHandlers();
  });

  afterEach(() => uninstall());

  it("should panic on an unhandled rejection, marked unhandled", () => {
    const reason = new Error("nobody caught me");
    const event = new Event("unhandledrejection") as PromiseRejectionEvent;
    Object.defineProperty(event, "reason", { value: reason });

    globalThis.dispatchEvent(event);

    expect(logged.entries).toEqual([
      expect.objectContaining({
        ns: "logger:global",
        level: "panic",
        error: reason,
        unhandled: true,
      }),
    ]);
  });

  /** An unhandled rejection of `reason`, as the browser raises it */
  const reject = (reason: unknown) => {
    const event = new Event("unhandledrejection") as PromiseRejectionEvent;
    Object.defineProperty(event, "reason", { value: reason });
    globalThis.dispatchEvent(event);
  };

  it("should leave a warning naming only the error for an expected failure", () => {
    const reason = new Error("Command `nope` not found: Program log: secret");
    markExpected(reason);

    reject(reason);

    expect(logged.entries).toEqual([
      expect.objectContaining({
        ns: "logger:global",
        level: "warn",
        message: "Expected failure: Error",
        report: false,
      }),
    ]);
  });

  it.each([
    "DatabaseDeletedError",
    "DatabaseReplacedError",
    "DatabaseUnverifiedError",
  ])(
    "should log nothing for a %s: the files backend told the user and reported it",
    (name) => {
      reject(namedError(name, "solana-playground is gone"));
      globalThis.dispatchEvent(
        new ErrorEvent("error", {
          message: "x",
          error: namedError(name, "solana-playground is gone"),
        })
      );

      expect(logged.entries).toEqual([]);
    }
  );

  it.each([
    ["a TypeError", () => new TypeError("x is undefined")],
    ["a RangeError", () => new RangeError("bad length")],
    ["a wasm RuntimeError", () => new WebAssembly.RuntimeError("unreachable")],
  ])("should still panic for %s, marked or not", (_, make) => {
    const reason = make();
    markExpected(reason);

    reject(reason);

    expect(logged.entries).toEqual([
      expect.objectContaining({ level: "panic", report: true, error: reason }),
    ]);
  });

  it("should panic with the message of an error event that carries no error", () => {
    globalThis.dispatchEvent(
      new ErrorEvent("error", { message: "Script error." })
    );

    expect(logged.entries[0].error?.message).toBe("Script error.");
  });

  const NOTICE =
    "ResizeObserver loop completed with undelivered notifications.";

  it("should not log the browser's ResizeObserver loop notice", () => {
    globalThis.dispatchEvent(new ErrorEvent("error", { message: NOTICE }));

    expect(logged.entries).toEqual([]);
  });

  it("should not log the older Chromium wording of the notice", () => {
    globalThis.dispatchEvent(
      new ErrorEvent("error", { message: "ResizeObserver loop limit exceeded" })
    );

    expect(logged.entries).toEqual([]);
  });

  it("should not log the notice when the browser reports its error as null", () => {
    globalThis.dispatchEvent(
      new ErrorEvent("error", { message: NOTICE, error: null })
    );

    expect(logged.entries).toEqual([]);
  });

  [
    "ResizeObserver loop limit exceeded.",
    "ResizeObserver loop completed with undelivered notifications",
  ].forEach((message) => {
    it(`should log another ResizeObserver error: ${message}`, () => {
      globalThis.dispatchEvent(new ErrorEvent("error", { message }));

      expect(logged.entries).toEqual([
        expect.objectContaining({
          ns: "logger:global",
          level: "panic",
          unhandled: true,
        }),
      ]);
      expect(logged.entries[0].error?.message).toBe(message);
    });
  });

  it("should recover from a removed chunk's rejection without reporting it", () => {
    reject(chunkError());

    expect(recover).toHaveBeenCalledOnce();
    expect(logged.entries).toEqual([
      expect.objectContaining({
        ns: "logger:global",
        level: "warn",
        report: false,
        context: expect.objectContaining({ outcome: "reload" }),
      }),
    ]);
  });

  it("should recover from a removed chunk even when it was marked expected", () => {
    // The terminal marks every failed command, a removed chunk's included
    const error = chunkError();
    markExpected(error);

    reject(error);

    expect(recover).toHaveBeenCalledOnce();
    expect(logged.entries).toEqual([
      expect.objectContaining({
        message: "A chunk of an older release is gone",
      }),
    ]);
  });

  it("should recover from a removed CSS chunk's error event without reporting it", () => {
    globalThis.dispatchEvent(
      new ErrorEvent("error", {
        message: "Loading CSS chunk 1076 failed.",
        error: new Error(
          "Loading CSS chunk 1076 failed.\n(/static/css/1076.css)"
        ),
      })
    );

    expect(recover).toHaveBeenCalledOnce();
    expect(logged.entries).toEqual([
      expect.objectContaining({ level: "warn", report: false }),
    ]);
  });

  it("should log an error thrown with the notice's text", () => {
    const error = new Error(NOTICE);

    globalThis.dispatchEvent(
      new ErrorEvent("error", { message: NOTICE, error })
    );

    expect(logged.entries).toEqual([
      expect.objectContaining({ level: "panic", error }),
    ]);
  });
});

describe("LoggerErrorBoundary", () => {
  const Thrower = (): never => {
    throw new Error("render failed");
  };

  it("should panic with namespace app:render and show the fallback", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <LoggerErrorBoundary fallback={<p role="alert">fallback</p>}>
        <Thrower />
      </LoggerErrorBoundary>
    );

    expect(screen.getByRole("alert").textContent).toBe("fallback");
    expect(logged.entries).toEqual([
      expect.objectContaining({ ns: "app:render", level: "panic" }),
    ]);
  });

  it("should recover from a removed chunk and show the stale fallback", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const Lazy = (): never => {
      throw chunkError();
    };

    render(
      <LoggerErrorBoundary
        fallback={<p role="alert">fallback</p>}
        staleFallback={<p role="alert">new version</p>}
      >
        <Lazy />
      </LoggerErrorBoundary>
    );

    expect(screen.getByRole("alert").textContent).toBe("new version");
    expect(recover).toHaveBeenCalledOnce();
    expect(logged.entries).toEqual([
      expect.objectContaining({
        ns: "app:render",
        level: "warn",
        report: false,
      }),
    ]);
  });

  it("should show the fallback for a chunk that failed offline, without a panic", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    recover.mockReturnValueOnce({ outcome: "offline" } as never);
    const Lazy = (): never => {
      throw chunkError();
    };

    render(
      <LoggerErrorBoundary
        fallback={<p role="alert">fallback</p>}
        staleFallback={<p role="alert">new version</p>}
      >
        <Lazy />
      </LoggerErrorBoundary>
    );

    expect(screen.getByRole("alert").textContent).toBe("fallback");
    expect(logged.entries).toEqual([
      expect.objectContaining({ level: "warn", report: false }),
    ]);
  });
});
