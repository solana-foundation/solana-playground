import { createLogger } from "@/shared/lib/logger";

import type { Disposable } from "../../../../../../utils";

/**
 * Where the Rust analyzer's start is, for the status indicator. Set by
 * `trackStartWith`, and to `failed` by the analyzer's `onDown` when it panics
 * after starting; "taking longer" is the reader's call, from `since`.
 */
export type AnalyzerState =
  /** No Rust file has started it yet */
  | { kind: "idle" }
  /** The worker and the default crates are loading, since `Date.now()` */
  | { kind: "starting"; since: number }
  | { kind: "ready" }
  /** The start threw, or the analyzer panicked after it started */
  | { kind: "failed" }
  /** The page is not cross-origin isolated, so it never starts here */
  | { kind: "off" };

type Listener = (state: AnalyzerState) => void;

let current: AnalyzerState = { kind: "idle" };
const listeners = new Set<Listener>();

export const PgAnalyzerStatus = {
  get: (): AnalyzerState => current,

  set(state: AnalyzerState) {
    current = state;
    for (const cb of listeners) cb(state);
  },

  /** Calls `cb` with the state now, then on every change */
  onDidChange(cb: Listener): Disposable {
    listeners.add(cb);
    cb(current);
    return { dispose: () => listeners.delete(cb) };
  },
};

const log = createLogger("rust-analyzer:start");

/**
 * Runs the analyzer's start under the state the indicator reads: `off` where
 * the page cannot run it, `starting` while `start` runs, then `ready`, or
 * `failed` with the error reported once, resolving with nothing to dispose
 *
 * @param start what starts the analyzer
 * @returns a function taking `window.crossOriginIsolated`, which the worker needs
 */
export const trackStartWith =
  (start: () => Promise<Disposable>) =>
  async (isolated: boolean): Promise<Disposable> => {
    if (!isolated) {
      PgAnalyzerStatus.set({ kind: "off" });
      return { dispose: () => {} };
    }
    PgAnalyzerStatus.set({ kind: "starting", since: Date.now() });
    let started: Disposable;
    try {
      started = await start();
    } catch (e) {
      // Reported here and not rethrown: `Monaco`'s language init would wrap
      // it in a new error from a listener nobody awaits, which the global
      // handler reports a second time, as a fatal (SOLANA-PLAYGROUND-32)
      log.error(e instanceof Error ? e : new Error(String(e)), {
        report: true,
        context: { what: "start the Rust analyzer" },
      });
      PgAnalyzerStatus.set({ kind: "failed" });
      return { dispose: () => {} };
    }
    // Outside the `try`: a subscriber that throws is not a failed start
    PgAnalyzerStatus.set({ kind: "ready" });
    return started;
  };

if (import.meta.vitest) {
  const { describe, it, expect, vi, afterEach, beforeAll } = import.meta.vitest;

  describe("components/Editor/Monaco/languages/rust/rust-analyzer/status", () => {
    let logger: typeof import("@/shared/lib/logger");
    beforeAll(async () => {
      logger = await import("@/shared/lib/logger");
    });
    afterEach(() => {
      PgAnalyzerStatus.set({ kind: "idle" });
      logger.resetLogger();
    });

    it("starts idle", () => {
      expect(PgAnalyzerStatus.get()).toEqual({ kind: "idle" });
    });

    it("tells a subscriber the state now, then each change", () => {
      const cb = vi.fn();
      const { dispose } = PgAnalyzerStatus.onDidChange(cb);
      PgAnalyzerStatus.set({ kind: "starting", since: 5 });
      PgAnalyzerStatus.set({ kind: "ready" });
      dispose();
      expect(cb.mock.calls).toEqual([
        [{ kind: "idle" }],
        [{ kind: "starting", since: 5 }],
        [{ kind: "ready" }],
      ]);
    });

    it("is off, and never starts, where the page is not isolated", async () => {
      const start = vi.fn();
      await trackStartWith(start)(false);
      expect(start).not.toHaveBeenCalled();
      expect(PgAnalyzerStatus.get()).toEqual({ kind: "off" });
    });

    it("is starting while the start runs, then ready", async () => {
      const seen: AnalyzerState["kind"][] = [];
      const { dispose } = PgAnalyzerStatus.onDidChange((s) =>
        seen.push(s.kind)
      );
      const started = { dispose: vi.fn() };
      expect(await trackStartWith(async () => started)(true)).toBe(started);
      dispose();
      expect(seen).toEqual(["idle", "starting", "ready"]);
    });

    it("is failed when the start throws, reports it once, and resolves instead of rethrowing", async () => {
      const logged = logger.memoryProvider();
      logger.initLogger({ providers: [logged] });
      const boom = new Error("worker");
      const started = await trackStartWith(() => Promise.reject(boom))(true);
      expect(() => started.dispose()).not.toThrow();
      expect(PgAnalyzerStatus.get()).toEqual({ kind: "failed" });
      expect(logged.entries.filter((entry) => entry.level === "error")).toEqual(
        [
          expect.objectContaining({
            ns: "rust-analyzer:start",
            error: boom,
            report: true,
          }),
        ]
      );
    });

    it("stops telling a disposed subscriber", () => {
      const cb = vi.fn();
      PgAnalyzerStatus.onDidChange(cb).dispose();
      PgAnalyzerStatus.set({ kind: "failed" });
      expect(cb).toHaveBeenCalledTimes(1);
      expect(PgAnalyzerStatus.get()).toEqual({ kind: "failed" });
    });
  });
}
