import { markExpected } from "@/shared/lib/logger";

import type { WorkerCall, WorkerReply } from "./worker-answer";

/** What a call on the analyzer rejects with once it is down */
class AnalyzerDownError extends Error {}

/**
 * Whether a call failed because the analyzer is down: an editor provider
 * answers "nothing" then, since the analyzer itself is reported once
 */
const isAnalyzerDown = (e: unknown): e is AnalyzerDownError =>
  e instanceof AnalyzerDownError;

/**
 * Wraps an editor provider's methods so that a call in flight when the
 * analyzer goes down answers nothing: the panic is reported once, by the
 * `onDown` listener, which also unregisters the providers.
 *
 * Only a provider's own `provide*` and `resolve*` methods are wrapped, each
 * called on the provider and made async (Monaco takes a promise from every
 * one of them); any other member, such as `triggerCharacters` or an event,
 * is passed through as it is.
 *
 * @param provider a Monaco language provider, as a plain object
 * @returns the provider with its `provide*` and `resolve*` methods wrapped
 */
export const quietWhenDown = <T extends object>(provider: T): T =>
  Object.fromEntries(
    Object.entries(provider).map(([key, value]) => [
      key,
      typeof value === "function" && /^(provide|resolve)/.test(key)
        ? async (...args: unknown[]) => {
            try {
              return await value.apply(provider, args);
            } catch (e) {
              // Down: answered by the one report `onDown` makes, not per call
              if (isAnalyzerDown(e)) return undefined;
              throw e;
            }
          }
        : value,
    ])
  ) as T;

/**
 * The page's side of the worker: numbers each call, settles it from the
 * worker's reply, and once a reply says `down`, rejects every waiting and
 * later call with one `AnalyzerDownError` (marked expected, so an
 * unhandled one is a warning) and tells the `onDown` listeners once.
 *
 * @param post sends one call to the worker
 */
export const callsWith = (post: (call: WorkerCall) => void) => {
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (e: Error) => void }
  >();
  const downListeners = new Set<(e: Error) => void>();
  let nextId = 1;
  let down: AnalyzerDownError | undefined;

  const goDown = (message: string) => {
    down = new AnalyzerDownError(`Rust Analyzer stopped: ${message}`);
    markExpected(down);
    for (const { reject } of pending.values()) reject(down);
    pending.clear();
    for (const cb of downListeners) cb(down);
  };

  return {
    call(method: string, args: unknown[]): Promise<unknown> {
      if (down) return Promise.reject(down);
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        post({ id, method, args });
      });
    },

    receive(reply: WorkerReply) {
      if (reply.kind === "down") {
        // `goDown` rejects every waiting call, this one included
        if (!down) goDown(reply.message);
        return;
      }
      const waiting = pending.get(reply.id);
      pending.delete(reply.id);
      if (reply.kind === "result") waiting?.resolve(reply.result);
      else waiting?.reject(new Error(reply.message));
    },

    /** Calls `cb` once, with the error, when the analyzer goes down */
    onDown(cb: (e: Error) => void) {
      downListeners.add(cb);
    },
  };
};

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeAll, afterEach } = import.meta.vitest;

  describe("components/Editor/Monaco/languages/rust/rust-analyzer/worker-calls", () => {
    let logger: typeof import("@/shared/lib/logger");
    let memoryProvider: typeof import("@/shared/lib/logger").memoryProvider;
    beforeAll(async () => {
      logger = await import("@/shared/lib/logger");
      ({ memoryProvider } = logger);
    });
    afterEach(() => logger.resetLogger());

    /**
     * A worker that answers the way `answerWith` does: an `update` of
     * "panics" puts it down, any method but `update` is an error
     */
    const fakeWorker = () => {
      let down: string | undefined;
      const worker = {
        calls: 0,
        answer: ({ id, method, args }: WorkerCall): WorkerReply => {
          if (down !== undefined) return { id, kind: "down", message: down };
          if (method !== "update") {
            return {
              id,
              kind: "error",
              message: `Rust Analyzer has no method \`${method}\``,
            };
          }
          worker.calls += 1;
          if (args[1] === "panics") {
            down = "update: RuntimeError: unreachable";
            return { id, kind: "down", message: down };
          }
          return { id, kind: "result", result: { diagnostics: [] } };
        },
      };
      return worker;
    };

    /** `callsWith` posting to `worker`, which answers asynchronously like a real one */
    const wiredTo = (worker: ReturnType<typeof fakeWorker>) => {
      const calls = callsWith((call) =>
        queueMicrotask(() => calls.receive(worker.answer(call)))
      );
      return calls;
    };

    it("resolves a call with the worker's result", async () => {
      const calls = wiredTo(fakeWorker());
      await expect(
        calls.call("update", ["/src/lib.rs", "fn main() {}"])
      ).resolves.toEqual({ diagnostics: [] });
    });

    it("rejects a call to an unknown method with its message", async () => {
      const calls = wiredTo(fakeWorker());
      await expect(calls.call("nope", [])).rejects.toThrow(
        "Rust Analyzer has no method `nope`"
      );
    });

    it("rejects the panicking, waiting and later calls as down, and tells onDown once", async () => {
      const worker = fakeWorker();
      const calls = wiredTo(worker);
      const onDown = vi.fn();
      calls.onDown(onDown);

      const panicking = calls.call("update", ["/src/lib.rs", "panics"]);
      const waiting = calls.call("update", ["/src/lib.rs", "fn main() {}"]);
      await expect(panicking).rejects.toSatisfy(isAnalyzerDown);
      await expect(waiting).rejects.toSatisfy(isAnalyzerDown);
      await expect(
        calls.call("update", ["/src/lib.rs", "fn main() {}"])
      ).rejects.toThrow(
        "Rust Analyzer stopped: update: RuntimeError: unreachable"
      );

      expect(onDown).toHaveBeenCalledTimes(1);
      expect(worker.calls).toBe(1);
    });

    it("answers nothing from a provider whose call finds the analyzer down", async () => {
      const calls = wiredTo(fakeWorker());
      await expect(
        calls.call("update", ["/src/lib.rs", "panics"])
      ).rejects.toSatisfy(isAnalyzerDown);
      const provider = quietWhenDown({
        triggerCharacters: ["."],
        provideHover: () => calls.call("update", ["/src/lib.rs", "x"]),
      });
      expect(provider.triggerCharacters).toEqual(["."]);
      await expect(provider.provideHover()).resolves.toBeUndefined();
    });

    it("rethrows any other failure of a provider", async () => {
      const boom = new Error("boom");
      const provider = quietWhenDown({
        provideHover: () => Promise.reject(boom),
      });
      await expect(provider.provideHover()).rejects.toBe(boom);
    });

    it("calls a provider method on its provider and passes other members through", async () => {
      const onDidChange = () => ({ dispose: () => {} });
      const provider = quietWhenDown({
        label: "rust",
        onDidChange,
        provideHover(this: { label: string }) {
          return Promise.resolve(this.label);
        },
      });
      expect(provider.onDidChange).toBe(onDidChange);
      await expect(provider.provideHover()).resolves.toBe("rust");
    });

    it("rejects calls left after a panic with an error the global handler only warns about", async () => {
      const logged = memoryProvider();
      logger.initLogger({ providers: [logged] });
      const calls = wiredTo(fakeWorker());
      const down = await calls
        .call("update", ["/src/lib.rs", "panics"])
        .catch((e: unknown) => e);

      logger.reportUnhandled(down);

      expect(logged.entries).toEqual([
        expect.objectContaining({
          level: "warn",
          message: "Expected failure: Error",
          report: false,
        }),
      ]);
    });

    it("does not count a plain error as the analyzer being down", () => {
      expect(isAnalyzerDown(new Error("x"))).toBe(false);
    });
  });
}
