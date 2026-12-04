/** A thrown string or object carries no message fit for a user, so it shows `fallback` */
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
