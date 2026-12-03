/** A thrown value's message to show, or `fallback` when it is not an `Error` */
export const getErrorMessage = (fallback: string, error: unknown) =>
  error instanceof Error ? error.message : fallback;

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("shared/lib/errors", () => {
    it.each([
      [new Error("disk full"), "disk full"],
      ["disk full", "fallback"],
    ])("getErrorMessage for %s gives %s", (error, expected) => {
      expect(getErrorMessage("fallback", error)).toBe(expected);
    });
  });
}
