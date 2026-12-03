import { MODE_STORAGE_KEY } from "@solana/ui/mode-script";

import { createLogger } from "../../shared/lib/logger";
import { CODE_COLORS } from "../../themes/code-colors";

const log = createLogger("theme:mode");

/**
 * Put the theme's mode on `<html>`. The `dark` class switches every token in
 * `app/styles/playground-tokens.css`; `data-mode` does the same for the
 * design system's areas (docs/design-system.md), and is stored where its mode
 * script reads it before the next load's first paint
 * (`scripts/ds-mode-script.mjs`); `data-code-colors` says which colours the
 * editor, the terminal and the merge editor draw with; `colorScheme` matches the native UI
 * (scrollbars, form controls) to it. Where storage is blocked (a private
 * window, blocked site data) the mode still applies; only the next load's
 * first paint falls back to the theme's default mode.
 *
 * Runs before the theme-change event, so whatever reacts to the event
 * (Monaco, xterm) reads the new values.
 */
export const applyThemeMode = (
  mode: "dark" | "light",
  root: HTMLElement = document.documentElement
) => {
  root.classList.toggle("dark", mode === "dark");
  root.dataset.mode = mode;
  // Which colours the code surfaces take (`themes/code-colors.ts`)
  root.dataset.codeColors = CODE_COLORS;
  root.style.colorScheme = mode;
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch (error) {
    log.warn("could not store the mode for the next first paint", {
      context: { error },
    });
  }
};

if (import.meta.vitest) {
  const { describe, it, expect, afterEach, vi } = import.meta.vitest;

  describe("utils/theme/mode", () => {
    describe("applyThemeMode", () => {
      afterEach(() => {
        vi.restoreAllMocks();
        document.documentElement.className = "";
        delete document.documentElement.dataset.mode;
        delete document.documentElement.dataset.codeColors;
        localStorage.removeItem("ds-mode");
        document.documentElement.style.colorScheme = "";
      });

      it("puts the dark class and colour scheme on <html>", () => {
        applyThemeMode("dark");

        expect(document.documentElement.classList.contains("dark")).toBe(true);
        expect(document.documentElement.style.colorScheme).toBe("dark");
      });

      it("puts the mode where the design system reads it", () => {
        applyThemeMode("light");

        expect(document.documentElement.dataset.mode).toBe("light");
        expect(localStorage.getItem("ds-mode")).toBe("light");
      });

      it("still applies the mode where storage is blocked", () => {
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
          throw new DOMException("blocked", "SecurityError");
        });

        expect(() => applyThemeMode("dark")).not.toThrow();
        expect(document.documentElement.classList.contains("dark")).toBe(true);
        expect(document.documentElement.dataset.mode).toBe("dark");
        expect(document.documentElement.style.colorScheme).toBe("dark");
      });

      it("takes the dark class off for light", () => {
        applyThemeMode("dark");
        applyThemeMode("light");

        expect(document.documentElement.classList.contains("dark")).toBe(false);
        expect(document.documentElement.style.colorScheme).toBe("light");
      });

      it("leaves other classes on <html> alone", () => {
        document.documentElement.classList.add("keep-me");
        applyThemeMode("dark");
        applyThemeMode("light");

        expect(document.documentElement.classList.contains("keep-me")).toBe(
          true
        );
      });
    });
  });
}
