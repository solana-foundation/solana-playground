/**
 * Whole seconds left of a busy build refusal's wait, `elapsedMs` after it was
 * answered; 0 once a build may be tried again. Every surface that shows the
 * wait counts with it from the refusal's own time, so none restarts the wait
 * when it mounts again or the page reloads.
 *
 * @param retryAfterSeconds the wait the server asked for
 * @param elapsedMs how long ago it was answered
 */
export const busyWaitLeft = (retryAfterSeconds: number, elapsedMs: number) =>
  Math.max(0, retryAfterSeconds - Math.floor(elapsedMs / 1000));

/**
 * The head of a build refused as busy: the Flow view's Build stage and the
 * tutorial's result card say it alike, so no two surfaces disagree about one
 * refusal
 *
 * @param secondsLeft what is left of the wait
 */
export const busyBuildTitle = (secondsLeft: number) =>
  secondsLeft > 0
    ? `Builds are busy, retry in ${secondsLeft} s`
    : "Builds are busy, try again now";

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("shared/lib/busy-wait", () => {
    it("counts the wait down in whole seconds and stops at zero", () => {
      expect(busyWaitLeft(30, 0)).toBe(30);
      expect(busyWaitLeft(30, 1999)).toBe(29);
      expect(busyWaitLeft(30, 45_000)).toBe(0);
    });

    it("names the wait while one is left, and says now once it is over", () => {
      expect(busyBuildTitle(12)).toBe("Builds are busy, retry in 12 s");
      expect(busyBuildTitle(0)).toBe("Builds are busy, try again now");
    });
  });
}
