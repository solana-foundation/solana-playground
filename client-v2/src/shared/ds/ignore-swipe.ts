/**
 * An `onOpenChange` that a swipe does not reach. On a phone the design
 * system's Dialog is a Base UI Drawer, which also closes on a swipe down, a
 * way out our dialogs never had: a stray one would drop a half-filled form or
 * an answer. Cancelled rather than only dropped, so Base UI puts the sheet
 * back at once instead of starting its exit first. The Dialog's types leave
 * the reason out, so it is read as text.
 */
export const ignoreSwipe =
  <Details extends { reason: string; cancel: () => void }>(
    onOpenChange: (open: boolean, details: Details) => void
  ) =>
  (open: boolean, details: Details) => {
    if (details.reason === "swipe") {
      details.cancel();
      return;
    }
    onOpenChange(open, details);
  };

if (import.meta.vitest) {
  const { describe, it, expect, vi } = import.meta.vitest;

  describe("shared/ds/ignore-swipe", () => {
    it("cancels a swipe and passes every other change on", () => {
      const onOpenChange = vi.fn();
      const change = ignoreSwipe(onOpenChange);

      const swipe = { reason: "swipe", cancel: vi.fn() };
      change(false, swipe);
      expect(swipe.cancel).toHaveBeenCalledOnce();
      expect(onOpenChange).not.toHaveBeenCalled();

      const escape = { reason: "escape-key", cancel: vi.fn() };
      change(false, escape);
      expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false, escape);
      expect(escape.cancel).not.toHaveBeenCalled();
    });
  });
}
