import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The design system's colours for the code surfaces
 * (`app/styles/code-colors-ds.css`, written from `generated/tokens.json`).
 * `generated/contrast.md` holds the design system's targets: 7:1 for body
 * text, 4.5:1 for text people read, 3:1 for a mark that is not text. Code is
 * text people read on the editor's page and the terminal's well, so every
 * syntax and ANSI colour reaches 4.5:1 on both, in both modes. Which tokens
 * feed which colour is `scripts/ds-code-colors.mjs`.
 */
const CSS = fs.readFileSync(
  path.join(__dirname, "../app/styles/code-colors-ds.css"),
  "utf8"
);

const MODES = {
  light: ':root[data-code-colors="ds"] {',
  dark: ':root[data-code-colors="ds"].dark {',
};

/** One mode's `--code-*` colours, by name */
const colorsOf = (opening: string) => {
  const start = CSS.indexOf(opening) + opening.length;
  const body = CSS.slice(start, CSS.indexOf("}", start));
  return Object.fromEntries(
    Array.from(body.matchAll(/(--code-[\w-]+):\s*(#[0-9a-f]{6})/g), (m) => [
      m[1],
      m[2],
    ])
  );
};

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string) => {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
};

const HUES = ["red", "green", "yellow", "blue", "magenta", "cyan"];

/** What the editor draws on its page */
const EDITOR_TEXT = [
  "--code-syntax-keyword",
  "--code-syntax-type",
  "--code-syntax-function",
  "--code-syntax-string",
  "--code-syntax-number",
  "--code-syntax-comment",
  "--code-gutter",
];

/** What the terminal draws on its well, and the editor's page too: a pane can show a command's output */
const ANSI_TEXT = [
  "--code-ansi-black",
  "--code-ansi-white",
  "--code-ansi-bright-black",
  "--code-ansi-bright-white",
].concat(HUES.flatMap((h) => [`--code-ansi-${h}`, `--code-ansi-bright-${h}`]));

const TEXT = EDITOR_TEXT.concat(ANSI_TEXT);

describe.each(Object.entries(MODES))("%s code colours", (_mode, opening) => {
  const c = colorsOf(opening);

  it("defines all sixteen ANSI colours", () => {
    const ansi = Object.keys(c).filter((k) => k.startsWith("--code-ansi-"));
    expect(ansi).toHaveLength(16);
  });

  describe("on the editor's page", () => {
    it.each(TEXT)("gives %s 4.5:1", (token) => {
      expect(contrast(c[token], c["--code-bg"])).toBeGreaterThanOrEqual(4.5);
    });
  });

  describe("on the terminal's well", () => {
    it.each(ANSI_TEXT)("gives %s 4.5:1", (token) => {
      expect(
        contrast(c[token], c["--code-terminal-bg"])
      ).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("gives the text 7:1 on its ground", () => {
    expect(contrast(c["--code-fg"], c["--code-bg"])).toBeGreaterThanOrEqual(7);
    expect(
      contrast(c["--code-terminal-fg"], c["--code-terminal-bg"])
    ).toBeGreaterThanOrEqual(7);
    expect(
      contrast(c["--code-gutter-active"], c["--code-bg"])
    ).toBeGreaterThanOrEqual(7);
  });

  it("keeps plain text and keywords readable on the selection", () => {
    for (const token of ["--code-fg", "--code-syntax-keyword"]) {
      expect(contrast(c[token], c["--code-selection"])).toBeGreaterThanOrEqual(
        4.5
      );
      expect(
        contrast(c[token], c["--code-line-highlight"])
      ).toBeGreaterThanOrEqual(4.5);
    }
    expect(
      contrast(c["--code-terminal-fg"], c["--code-terminal-selection"])
    ).toBeGreaterThanOrEqual(7);
  });

  it("shows the cursor and each diff edge at 3:1", () => {
    expect(contrast(c["--code-cursor"], c["--code-bg"])).toBeGreaterThanOrEqual(
      3
    );
    for (const kind of ["added", "removed", "changed"]) {
      expect(
        contrast(c[`--code-diff-${kind}-edge`], c[`--code-diff-${kind}-bg`])
      ).toBeGreaterThanOrEqual(3);
    }
    expect(
      contrast(c["--code-diff-dismissed-edge"], c["--code-diff-dismissed-bg"])
    ).toBeGreaterThanOrEqual(3);
  });

  it("keeps code readable on every diff line, and plain text on its words", () => {
    for (const kind of ["added", "removed", "changed"]) {
      expect(
        contrast(c["--code-fg"], c[`--code-diff-${kind}-mark`])
      ).toBeGreaterThanOrEqual(7);
      // The gutter sits beside the lines, not on them
      const onTheLine = EDITOR_TEXT.filter((t) => t !== "--code-gutter");
      for (const token of ["--code-fg"].concat(onTheLine)) {
        expect(
          contrast(c[token], c[`--code-diff-${kind}-bg`])
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
