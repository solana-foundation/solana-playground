import { useSyncExternalStore } from "react";

/** The part of the layout viewport the user sees, in CSS pixels */
export interface VisualViewportBox {
  width: number;
  height: number;
  offsetLeft: number;
  offsetTop: number;
}

let lastBox: VisualViewportBox | undefined;

/** The visual viewport's box, the same object until it moves, as `useSyncExternalStore` requires */
const visualViewportOf = (): VisualViewportBox | undefined => {
  const viewport = window.visualViewport;
  if (!viewport) return undefined;
  const { width, height, offsetLeft, offsetTop } = viewport;
  if (
    lastBox?.width !== width ||
    lastBox.height !== height ||
    lastBox.offsetLeft !== offsetLeft ||
    lastBox.offsetTop !== offsetTop
  ) {
    lastBox = { width, height, offsetLeft, offsetTop };
  }
  return lastBox;
};

const noBox = () => undefined;

const ignoreChanges = () => () => {};

/** Calls `onChange` when the visual viewport resizes or scrolls */
const onVisualViewportChange = (onChange: () => void) => {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  viewport.addEventListener("resize", onChange);
  viewport.addEventListener("scroll", onChange);
  return () => {
    viewport.removeEventListener("resize", onChange);
    viewport.removeEventListener("scroll", onChange);
  };
};

/**
 * The visual viewport's box while `isTracking`, re-rendering as it moves;
 * `undefined` otherwise or where the browser has none. An on-screen keyboard
 * and a zoom change this box, not the layout viewport `dvh` measures.
 */
export const useVisualViewport = (
  isTracking: boolean
): VisualViewportBox | undefined =>
  useSyncExternalStore(
    isTracking ? onVisualViewportChange : ignoreChanges,
    isTracking ? visualViewportOf : noBox
  );

if (import.meta.vitest) {
  const { describe, it, expect, vi, afterEach, beforeAll } = import.meta.vitest;

  describe("shared/lib/hooks/use-visual-viewport", () => {
    let PHONE: typeof import("@/test-utils/fixtures/viewports").PHONE;
    beforeAll(async () => {
      ({ PHONE } = await import("@/test-utils/fixtures/viewports"));
    });

    const fakeViewport = () =>
      Object.assign(new EventTarget(), {
        width: PHONE.width,
        height: PHONE.height,
        offsetLeft: 0,
        offsetTop: 0,
      });

    afterEach(() => vi.unstubAllGlobals());

    it("hears resize and scroll until unsubscribed", () => {
      const viewport = fakeViewport();
      vi.stubGlobal("visualViewport", viewport);
      const onChange = vi.fn();
      const stop = onVisualViewportChange(onChange);

      Object.assign(viewport, { width: 300, height: 480 });
      viewport.dispatchEvent(new Event("resize"));
      Object.assign(viewport, { offsetLeft: 50, offsetTop: 120 });
      viewport.dispatchEvent(new Event("scroll"));
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(visualViewportOf()).toEqual({
        width: 300,
        height: 480,
        offsetLeft: 50,
        offsetTop: 120,
      });

      stop();
      viewport.dispatchEvent(new Event("resize"));
      expect(onChange).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["width", 300],
      ["height", 480],
      ["offsetLeft", 50],
      ["offsetTop", 120],
    ])("returns the same box until its %s moves", (key, value) => {
      const viewport = fakeViewport();
      vi.stubGlobal("visualViewport", viewport);
      const first = visualViewportOf();
      expect(visualViewportOf()).toBe(first);

      Object.assign(viewport, { [key]: value });
      expect(visualViewportOf()).not.toBe(first);
    });

    it("has no box and nothing to hear without a visual viewport", () => {
      vi.stubGlobal("visualViewport", undefined);
      expect(visualViewportOf()).toBeUndefined();
      expect(() => onVisualViewportChange(vi.fn())()).not.toThrow();
    });
  });
}
