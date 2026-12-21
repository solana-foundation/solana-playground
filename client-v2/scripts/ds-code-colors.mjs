// Writes `src/app/styles/code-colors-ds.css`: the design system's colours for
// the code surfaces (the Monaco editor, the xterm terminal and the merge
// editor), as hex custom properties, from `generated/tokens.json`.
//
// Monaco and xterm paint on a canvas and cannot read the design system's CSS
// variables, which exist only inside a `data-ds` area; these surfaces sit in
// areas that have not moved. So the colours are read from the generated
// tokens here, once, and written as plain hex under
// `:root[data-code-colors="ds"]` (`src/app/styles/code-colors.css` says what
// switches it on). Run `yarn ds-code-colors` after `yarn ds-theme`;
// `yarn ds-code-colors:check` fails while the file is stale.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKENS = path.join(ROOT, "generated/tokens.json");
const OUT = path.join(ROOT, "src/app/styles/code-colors-ds.css");

/** The colour families the syntax and the ANSI colours draw from */
const HUES = {
  red: "red",
  green: "green",
  yellow: "yellow",
  blue: "blue",
  magenta: "fuchsia",
  cyan: "cyan",
};

/**
 * What each custom property takes, per mode. A string names a semantic token
 * of the mode (`content/strong`); `over(token)` composites a translucent one
 * on the page, the way the screen does; a `{ hue, step }` object is a step of
 * a colour family.
 *
 * Text takes the design system's readable steps: `content/decorative/<hue>/subtle`
 * (700 in light, 300 in dark) reaches 4.5:1 on the page and on the well, and
 * `/strong` (800, 200) is the brighter ANSI variant. `src/themes/ds-code-colors.test.ts`
 * holds the ratios.
 */
const over = (token) => ({ over: token });
/** A step of a ramp, by mode: a word's fill is a step past its line's */
const step = (ramp, light, dark) => ({ ramp, light, dark });
const readable = (hue) => `content/decorative/${hue}/subtle`;
const strong = (hue) => `content/decorative/${hue}/strong`;

const SET = {
  // Ground, text, cursor, selection and lines
  "--code-bg": "base/page",
  "--code-textmate-bg": "base/page",
  "--code-fg": "content/strong",
  "--code-cursor": "content/brand/default",
  "--code-selection": "surface/brand/subtle",
  "--code-selection-inactive": over("surface/emphasized/selected"),
  "--code-line-highlight": over("surface/emphasized/hover"),
  "--code-gutter": "content/subtle",
  "--code-gutter-active": "content/strong",
  // The terminal sits on the page, as the editor does: one ground for the
  // work card (the designer, 3 Dec), not a sunken well
  "--code-terminal-bg": "base/page",
  "--code-terminal-fg": "content/strong",
  "--code-terminal-selection": "surface/brand/subtle",

  // Syntax
  "--code-syntax-keyword": step("brand", "700", "300"),
  "--code-syntax-type": readable("sky"),
  "--code-syntax-function": readable("emerald"),
  "--code-syntax-string": readable("amber"),
  "--code-syntax-number": readable("pink"),
  "--code-syntax-comment": "content/decorative/neutral",
  "--code-syntax-plain": "content/strong",

  // ANSI: black and white stay on the content ramp, the rest are families
  "--code-ansi-black": "content/decorative/neutral",
  "--code-ansi-white": "content/strong",
  "--code-ansi-bright-black": "content/decorative/neutral",
  "--code-ansi-bright-white": "content/strong",
  ...Object.fromEntries(
    Object.entries(HUES).flatMap(([name, hue]) => [
      [`--code-ansi-${name}`, readable(hue)],
      [`--code-ansi-bright-${name}`, strong(hue)],
    ])
  ),

  // Diff and merge: a line's fill, a word's fill, and the edge that carries
  // the meaning when colour alone does not
  "--code-diff-added-bg": "surface/feedback/success/muted",
  "--code-diff-added-mark": step("success", "200", "800"),
  "--code-diff-added-edge": "content/feedback/success",
  "--code-diff-removed-bg": "surface/feedback/danger/muted",
  "--code-diff-removed-mark": step("danger", "200", "800"),
  "--code-diff-removed-edge": "content/feedback/danger",
  "--code-diff-changed-bg": "surface/feedback/info/muted",
  "--code-diff-changed-mark": step("info", "200", "800"),
  "--code-diff-changed-edge": "content/feedback/info",
  "--code-diff-dismissed-bg": over("surface/emphasized/hover"),
  "--code-diff-dismissed-edge": "content/subtle",
};

/** Colour maths: OKLCH to sRGB, mapped into gamut by lowering chroma */

const parse = (css) => {
  const m = css.match(
    /^oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/
  );
  if (!m) throw new Error(`not an oklch colour: ${css}`);
  return { L: +m[1], C: +m[2], h: +m[3], a: m[4] === undefined ? 1 : +m[4] };
};

const linear = ({ L, C, h }) => {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
};

const EPS = 1e-6;
const inGamut = (rgb) => rgb.every((v) => v >= -EPS && v <= 1 + EPS);

const encode = (v) => {
  const c = Math.min(1, Math.max(0, v));
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
};

/** sRGB channels 0..1 of a colour, its chroma lowered until it fits */
const toSrgb = (color) => {
  let lo = 0;
  let hi = color.C;
  let rgb = linear(color);
  if (!inGamut(rgb)) {
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(linear({ ...color, C: mid }))) lo = mid;
      else hi = mid;
    }
    rgb = linear({ ...color, C: lo });
  }
  return rgb.map(encode);
};

const toHex = (srgb) =>
  `#${srgb
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`;

/** A translucent colour composited on an opaque ground, in sRGB like the screen */
const composite = (top, ground) => {
  const rgb = toSrgb(top);
  return rgb.map((v, i) => v * top.a + ground[i] * (1 - top.a));
};

export const codeColors = (tokens) =>
  Object.fromEntries(
    ["light", "dark"].map((mode) => {
      const semantic = tokens.color[mode];
      const colorOf = (name) => {
        const token = semantic[name];
        if (!token) throw new Error(`${mode} has no token ${name}`);
        return parse(token.css);
      };
      const page = toSrgb(colorOf("base/page"));
      const hexOf = (source) => {
        if (typeof source === "string") return toHex(toSrgb(colorOf(source)));
        if (source.ramp) {
          const css = tokens.color.primitives[source.ramp][source[mode]];
          return toHex(toSrgb(parse(css)));
        }
        return toHex(composite(colorOf(source.over), page));
      };
      return [
        mode,
        Object.fromEntries(
          Object.entries(SET).map(([name, source]) => [name, hexOf(source)])
        ),
      ];
    })
  );

const css = (tokens) => {
  const { light, dark } = codeColors(tokens);
  const block = (selector, set) =>
    `${selector} {\n${Object.entries(set)
      .map(([name, hex]) => `  ${name}: ${hex};`)
      .join("\n")}\n}\n`;
  return [
    `/* Generated by scripts/ds-code-colors.mjs from generated/tokens.json: do not edit.\n * The design system's colours for the code surfaces, behind the switch in\n * code-colors.css. Run \`yarn ds-code-colors\` after \`yarn ds-theme\`. */\n`,
    block(':root[data-code-colors="ds"]', light),
    block(':root[data-code-colors="ds"].dark', dark),
  ].join("\n");
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const tokens = JSON.parse(fs.readFileSync(TOKENS, "utf8"));
  const next = css(tokens);
  if (process.argv.includes("--check")) {
    const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, "utf8") : "";
    if (current !== next) {
      console.error(
        "src/app/styles/code-colors-ds.css is stale: run `yarn ds-code-colors`"
      );
      process.exit(1);
    }
  } else {
    fs.writeFileSync(OUT, next);
  }
}
