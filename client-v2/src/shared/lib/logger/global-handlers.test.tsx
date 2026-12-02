import { render, screen } from "@testing-library/react";

import { LoggerErrorBoundary } from "./error-boundary";
import { installGlobalHandlers, markExpected } from "./global-handlers";
import { initLogger, resetLogger } from "./logger";
import { memoryProvider } from "./providers/memory";

let logged: ReturnType<typeof memoryProvider>;

beforeEach(() => {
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
});
