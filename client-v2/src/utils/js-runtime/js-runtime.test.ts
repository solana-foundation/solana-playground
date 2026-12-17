import { afterEach, describe, expect, it, vi } from "vitest";

import { isRunBusy, RunBusyError } from "./busy";
import { PgJsRuntime } from "./js-runtime";
import {
  connectWith,
  RuntimeLoadTimeoutError,
  RuntimeStartError,
  SLOW_LOAD_NOTICE,
} from "./sandbox-frame";

const log = vi.hoisted(() => ({
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
}));
vi.mock("@/shared/lib/logger", () => ({ createLogger: () => log }));

// A refusal comes before the run touches any of these; their modules reach
// the wasm packages, which do not load under vitest
vi.mock("../common", () => ({ PgCommon: {} }));
vi.mock("../connection", () => ({
  PgConnection: { current: { rpcEndpoint: "https://rpc.test" } },
}));
vi.mock("../program-info", () => ({
  PgProgramInfo: {
    callableIdl: () => undefined,
    readIdl: () => undefined,
    noCallableIdlMessage: () => "",
  },
}));
vi.mock("../terminal", () => ({
  PgTerminal: { println: vi.fn(), info: (text: string) => text },
}));
vi.mock("../wallet", () => ({
  PgWallet: { untilCurrent: async () => undefined },
}));
vi.mock("../wallet/sign-bridge", () => ({ signRequestWith: vi.fn() }));
vi.mock("./prepare-code", () => ({ prepareCode: (code: string) => code }));
vi.mock("./sandbox-frame", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sandbox-frame")>();
  return {
    connectWith: vi.fn(),
    isSlowNetwork: actual.isSlowNetwork,
    RELOADED_ERROR: actual.RELOADED_ERROR,
    RuntimeLoadTimeoutError: actual.RuntimeLoadTimeoutError,
    RuntimeStartError: actual.RuntimeStartError,
    SANDBOX_LIMITS: actual.SANDBOX_LIMITS,
    SANDBOX_URL: actual.SANDBOX_URL,
    SLOW_LOAD_NOTICE: actual.SLOW_LOAD_NOTICE,
    watchReloadsOf: actual.watchReloadsOf,
  };
});

describe("PgJsRuntime busy refusal", () => {
  const runtime = PgJsRuntime as unknown as {
    _running: "client" | "tests" | undefined;
  };
  const run = (isTest: boolean) =>
    PgJsRuntime.execute({ fileName: "a.ts", code: "", isTest });

  afterEach(() => {
    runtime._running = undefined;
  });

  it.each([
    ["a client script", false, "client", "Client is already running!"],
    ["tests", true, "client", "Please wait for client to finish."],
    ["a client script", false, "tests", "Please wait for tests to finish."],
    ["tests", true, "tests", "Tests are already running!"],
  ] as const)(
    "refuses %s with a RunBusyError while the %s run",
    // eslint-disable-next-line max-params -- it.each passes one parameter per cell of the row
    async (_, isTest, running, message) => {
      runtime._running = running;
      const refused = run(isTest);
      await expect(refused).rejects.toBeInstanceOf(RunBusyError);
      await expect(refused).rejects.toThrow(message);
      await expect(refused).rejects.toSatisfy(isRunBusy);
    }
  );
});

describe("PgJsRuntime sandbox that does not connect", () => {
  /** Makes the next run's connection fail with `error` */
  const failConnectingWith = (error: Error) =>
    vi.mocked(connectWith).mockReturnValue(() => () => Promise.reject(error));
  const run = () =>
    PgJsRuntime.execute({ fileName: "a.ts", code: "", isTest: false });

  afterEach(() => {
    vi.clearAllMocks();
    document.body.replaceChildren();
  });

  it("reports a slow network as a warning, never an error", async () => {
    const error = new RuntimeLoadTimeoutError("did not load");
    failConnectingWith(error);

    await expect(run()).rejects.toBe(error);

    expect(log.warn).toHaveBeenCalledWith(error, { report: true });
    expect(log.error).not.toHaveBeenCalled();
  });

  it("reports a runtime that arrived and did not start as an error", async () => {
    const error = new RuntimeStartError("did not start");
    failConnectingWith(error);

    await expect(run()).rejects.toBe(error);

    expect(log.error).toHaveBeenCalledWith(error, { report: true });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("tells the user in the terminal when the runtime is slow to load", async () => {
    let limits: { onSlow?: () => void } = {};
    vi.mocked(connectWith).mockReturnValue((given) => {
      limits = given;
      return () => Promise.reject(new RuntimeLoadTimeoutError("x"));
    });
    const { PgTerminal } = await import("../terminal");

    await expect(run()).rejects.toThrow();
    limits.onSlow?.();

    expect(PgTerminal.println).toHaveBeenCalledWith(SLOW_LOAD_NOTICE);
  });
});
