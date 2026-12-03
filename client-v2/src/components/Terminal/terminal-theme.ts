import type { ITheme } from "xterm";

import { isDsCodeColors } from "../../themes/code-colors";
import type { Theme } from "../../utils/theme";

type XtermStyles = Theme["components"]["terminal"]["xterm"];

/** The sixteen ANSI colours, by xterm's name and the `--code-ansi-*` token's ending */
const ANSI = {
  black: "black",
  red: "red",
  green: "green",
  yellow: "yellow",
  blue: "blue",
  magenta: "magenta",
  cyan: "cyan",
  white: "white",
  brightBlack: "bright-black",
  brightRed: "bright-red",
  brightGreen: "bright-green",
  brightYellow: "bright-yellow",
  brightBlue: "bright-blue",
  brightMagenta: "bright-magenta",
  brightCyan: "bright-cyan",
  brightWhite: "bright-white",
} as const;

type Resolve = (value: string) => string;

/**
 * xterm's colours from the theme. xterm paints on its own and cannot read
 * CSS variables, so every value goes through `resolve` (`resolveColor` in
 * the app) against the current `<html>`. The ground, the cursor, the
 * selection and the text are the `--code-*` colours (`code-colors.css`),
 * the old look's (the console well, `--success` for the cursor) or the
 * design system's, rather than the theme's `terminal.xterm` block, whose
 * `cursor.color` and `cursor.accentColor` are therefore inert.
 *
 * The old look sets only the bright ANSI colours, from the theme, and leaves
 * the normal eight to xterm.
 */
const oldLookTheme = (xterm: XtermStyles, resolve: Resolve): ITheme => ({
  background: resolve("var(--code-terminal-bg)"),
  foreground: resolve(xterm.textPrimary),
  brightBlack: resolve(xterm.textSecondary),
  black: resolve(xterm.textSecondary),
  brightMagenta: resolve(xterm.primary),
  brightCyan: resolve(xterm.secondary),
  brightGreen: resolve(xterm.success),
  brightRed: resolve(xterm.error),
  brightYellow: resolve(xterm.warning),
  brightBlue: resolve(xterm.info),
  selection: resolve(xterm.selectionBg),
  cursor: resolve("var(--success)"),
  cursorAccent: resolve("var(--code-terminal-bg)"),
});

/** The design system's look: all sixteen ANSI colours, and its text, selection and cursor */
const dsLookTheme = (xterm: XtermStyles, resolve: Resolve): ITheme => ({
  ...oldLookTheme(xterm, resolve),
  foreground: resolve("var(--code-terminal-fg)"),
  selection: resolve("var(--code-terminal-selection)"),
  cursor: resolve("var(--code-cursor)"),
  ...Object.fromEntries(
    Object.entries(ANSI).map(([name, token]) => [
      name,
      resolve(`var(--code-ansi-${token})`),
    ])
  ),
});

/** The theme for whichever colours `<html>` says the code surfaces take */
export const xtermTheme = (xterm: XtermStyles, resolve: Resolve): ITheme =>
  isDsCodeColors() ? dsLookTheme(xterm, resolve) : oldLookTheme(xterm, resolve);

if (import.meta.vitest) {
  const { describe, it, expect, vi, afterEach } = import.meta.vitest;

  describe("components/Terminal/terminal-theme", () => {
    const xterm = {
      textPrimary: "var(--text-primary)",
      textSecondary: "var(--text-secondary)",
      primary: "var(--primary)",
      secondary: "var(--track-brand)",
      success: "var(--success)",
      error: "var(--error)",
      warning: "var(--warning)",
      info: "var(--info)",
      selectionBg: "var(--surface-hover)",
      cursor: {
        color: "var(--text-primary)",
        accentColor: "var(--surface-base)",
        blink: true,
        kind: "block" as const,
      },
    };

    afterEach(() => {
      delete document.documentElement.dataset.codeColors;
    });

    describe("xtermTheme", () => {
      it("resolves every colour xterm draws with", () => {
        const resolve = vi.fn((v: string) => `resolved(${v})`);

        expect(xtermTheme(xterm, resolve)).toEqual({
          background: "resolved(var(--code-terminal-bg))",
          foreground: "resolved(var(--text-primary))",
          brightBlack: "resolved(var(--text-secondary))",
          black: "resolved(var(--text-secondary))",
          brightMagenta: "resolved(var(--primary))",
          brightCyan: "resolved(var(--track-brand))",
          brightGreen: "resolved(var(--success))",
          brightRed: "resolved(var(--error))",
          brightYellow: "resolved(var(--warning))",
          brightBlue: "resolved(var(--info))",
          selection: "resolved(var(--surface-hover))",
          cursor: "resolved(var(--success))",
          cursorAccent: "resolved(var(--code-terminal-bg))",
        });
      });

      it("takes the design system's sixteen ANSI colours, text, selection and cursor when they are on", () => {
        document.documentElement.dataset.codeColors = "ds";
        const resolve = (v: string) => `resolved(${v})`;

        const theme = xtermTheme(xterm, resolve);

        expect(theme.background).toBe("resolved(var(--code-terminal-bg))");
        expect(theme.foreground).toBe("resolved(var(--code-terminal-fg))");
        expect(theme.selection).toBe(
          "resolved(var(--code-terminal-selection))"
        );
        expect(theme.cursor).toBe("resolved(var(--code-cursor))");
        expect(theme.red).toBe("resolved(var(--code-ansi-red))");
        expect(theme.brightBlack).toBe(
          "resolved(var(--code-ansi-bright-black))"
        );
        expect(theme.brightWhite).toBe(
          "resolved(var(--code-ansi-bright-white))"
        );
        expect(theme.brightWhite).toBe(
          "resolved(var(--code-ansi-bright-white))"
        );
      });
    });
  });
}
