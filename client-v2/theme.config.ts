import type { ThemeConfig } from "@solana/ui-theme";

// Playground's Solana design system theme (`@solana/ui`). `yarn ds-theme`
// rebuilds `generated/` (next to this file) from it; commit both. Every option is
// in the DS docs ("Theme config"). Only the areas that opt in with `data-ds`
// use it (docs/design-system.md).

const theme = {
  name: "Solana Playground",
  configVersion: 1,
  // The app's own theme picks the mode (`applyThemeMode`); dark is its default
  modes: { available: ["light", "dark"], default: "dark" },

  color: {
    neutral: { tint: 0.08 },
    // The DS's brand purple, from the theme the design lead exported (2 Dec)
    brand: { color: "#7745FF" },
    // Primary buttons are neutral (near white in dark mode), not the brand
    // purple (the designer, 2 Dec); the brand colour stays for accents
    primary: "neutral",
    // Success in lime, not the default green (the design lead's, 2 Dec)
    feedback: { success: "lime" },
  },

  fonts: {
    text: "suisse-intl",
    display: "text",
    mono: "geist-mono",
  },

  icons: { style: "line" },
  // A step rounder than "soft" (the design lead's, 2 Dec): the DS's default
  radius: "soft",
  motion: "balanced",
  // Headings level 3: page titles 24px, sections 18, subsections 16; a step
  // under the design lead's exported theme (level 4), at their call (2 Dec)
  scale: { headings: 3 },
} satisfies ThemeConfig;

export default theme;
