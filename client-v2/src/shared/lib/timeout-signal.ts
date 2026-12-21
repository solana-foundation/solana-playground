/**
 * A signal that aborts a request after `ms`.
 *
 * `fetch` itself never gives up: a request stuck on a dead connection hangs
 * for as long as the browser lets it. An aborted request rejects, which lands
 * in the caller's existing catch.
 *
 * @returns the signal, or `undefined` where the browser cannot make one --
 * the request then behaves as it did before
 */
export const timeoutSignal = (ms: number): AbortSignal | undefined =>
  typeof AbortSignal !== "undefined" &&
  typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(ms)
    : undefined;

/**
 * The error a request ended with, read against the limit it ran under.
 *
 * Some engines reject a `fetch` whose time ran out with a bare `AbortError`,
 * dropping the signal's `TimeoutError`. Nothing but its limit aborts a
 * `timeoutSignal`, so with that signal aborted the abort was the limit's.
 *
 * @returns a `TimeoutError` for such an abort, else `error` as it came
 */
export const timeoutErrorOf = (
  error: unknown,
  signal: AbortSignal | undefined
): unknown =>
  signal?.aborted && (error as { name?: unknown } | null)?.name === "AbortError"
    ? new DOMException("signal timed out", "TimeoutError")
    : error;

if (import.meta.vitest) {
  const { describe, it, expect, vi, afterEach } = import.meta.vitest;

  describe("shared/lib/timeout-signal", () => {
    const original = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
    const setTimeoutFn = (value: unknown) =>
      Object.defineProperty(AbortSignal, "timeout", {
        value,
        configurable: true,
        writable: true,
      });

    afterEach(() => {
      if (original) Object.defineProperty(AbortSignal, "timeout", original);
      else delete (AbortSignal as { timeout?: unknown }).timeout;
    });

    it("is undefined where the browser cannot make one", () => {
      setTimeoutFn(undefined);
      expect(timeoutSignal(15_000)).toBeUndefined();
    });

    it("reads an abort as a timeout once the limit's signal has fired", () => {
      const limit = new AbortController();
      limit.abort();
      const aborted = new DOMException("aborted", "AbortError");

      expect(timeoutErrorOf(aborted, limit.signal)).toEqual(
        expect.objectContaining({ name: "TimeoutError" })
      );
    });

    it("leaves an abort alone while the limit has not fired", () => {
      const aborted = new DOMException("aborted", "AbortError");

      expect(timeoutErrorOf(aborted, new AbortController().signal)).toBe(
        aborted
      );
      expect(timeoutErrorOf(aborted, undefined)).toBe(aborted);
    });

    it("leaves any other error alone", () => {
      const limit = new AbortController();
      limit.abort();
      const dropped = new TypeError("Failed to fetch");

      expect(timeoutErrorOf(dropped, limit.signal)).toBe(dropped);
    });

    it("asks the browser for a signal that times out", () => {
      const signal = new AbortController().signal;
      const timeout = vi.fn(() => signal);
      setTimeoutFn(timeout);

      expect(timeoutSignal(15_000)).toBe(signal);
      expect(timeout).toHaveBeenCalledWith(15_000);
    });
  });
}
