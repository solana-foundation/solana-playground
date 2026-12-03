/**
 * Whose colours the code surfaces (the Monaco editor, the xterm terminal and
 * the merge editor) draw with.
 *
 * - `"legacy"`: the colours they have always had, from the app's own tokens
 *   (`app/styles/playground-tokens.css`).
 * - `"ds"`: the design system's colours, copied out of `generated/tokens.json`
 *   as hex by `scripts/ds-code-colors.mjs`, because the canvases cannot read
 *   the design system's CSS variables, which exist only inside a `data-ds`
 *   area (docs/design-system.md).
 *
 * The surfaces sit in the Write stage and the console, which have not moved
 * to the design system. Turn this on when those areas move; the editor
 * then matches the chrome round it. Until then it changes only the editor.
 */
export type CodeColors = "legacy" | "ds";

export const CODE_COLORS: CodeColors = "ds";

/** Whether the terminal draws the design system's ANSI colours, which the old look leaves to xterm */
export const isDsCodeColors = () =>
  document.documentElement.dataset.codeColors === "ds";
