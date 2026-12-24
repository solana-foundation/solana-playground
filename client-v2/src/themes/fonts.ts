import type { Font } from "../utils";

/** All available fonts */
export const FONTS: Font[] = [
  {
    // The design system's code font (`theme.config.ts`, `mono`), under the
    // name `themes/geist-mono.css` gives it, which is what Settings shows
    family: "Geist Mono",
    size: {
      xsmall: "0.7rem",
      small: "0.75rem",
      medium: "0.8125rem",
      large: "0.875rem",
      xlarge: "1rem",
    },
    isDefault: true,
  },
  {
    family: "JetBrains Mono",
    size: {
      xsmall: "0.7rem",
      small: "0.75rem",
      medium: "0.8125rem",
      large: "0.875rem",
      xlarge: "1rem",
    },
  },
  {
    family: "Hack",
    size: {
      xsmall: "0.7rem",
      small: "0.75rem",
      medium: "0.8125rem",
      large: "0.875rem",
      xlarge: "1rem",
    },
  },
];
