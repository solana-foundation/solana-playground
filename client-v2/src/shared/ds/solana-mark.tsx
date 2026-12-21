import { mergeClass } from "@solana/ui/class-name";
import type * as React from "react";
import { useId } from "react";

/*
 * Solana's mark, in its own gradient, for a place that names the network
 * (the status rows' Network, design lead, 2 Dec). Brand art like the AI marks
 * (`ai-marks.tsx`), so its colours are the file's, not tokens; the same file
 * as the Native framework's icon (`src/frameworks/native/icon.svg`). Sized
 * as an icon, `size-icon-sm` unless the caller sizes it: the view box pads
 * the 101 × 88 mark to a square with the margin a Remix icon keeps (20 of
 * 24), so it sits in the navigation icons' column at their weight.
 */

const SOLANA_PATH =
  "m100.48 69.382-16.673 17.42c-.363.378-.801.68-1.288.886a4 4 0 0 1-1.545.312H1.936a1.97 1.97 0 0 1-1.062-.309 1.9 1.9 0 0 1-.714-.825 1.84 1.84 0 0 1-.132-1.072c.064-.362.235-.698.492-.966l16.686-17.42a3.9 3.9 0 0 1 1.284-.885 4 4 0 0 1 1.54-.313h79.034c.378 0 .746.107 1.062.308.315.202.563.489.714.826.15.337.196.709.132 1.071a1.87 1.87 0 0 1-.492.967M83.807 34.303a3.9 3.9 0 0 0-1.288-.886 4 4 0 0 0-1.545-.312H1.936a1.97 1.97 0 0 0-1.062.309 1.9 1.9 0 0 0-.714.825c-.15.337-.196.71-.132 1.071.064.362.235.698.492.967l16.686 17.42c.362.377.799.678 1.284.884a4 4 0 0 0 1.54.314h79.034a1.97 1.97 0 0 0 1.062-.309c.315-.201.563-.488.714-.825a1.84 1.84 0 0 0-.36-2.038zM1.936 21.791h79.038a4 4 0 0 0 1.544-.313 3.9 3.9 0 0 0 1.289-.886l16.673-17.42a1.87 1.87 0 0 0 .492-.967 1.84 1.84 0 0 0-.132-1.07 1.9 1.9 0 0 0-.714-.826A1.97 1.97 0 0 0 99.064 0H20.03a4 4 0 0 0-1.54.314 3.9 3.9 0 0 0-1.284.884L.525 18.618a1.87 1.87 0 0 0-.492.966c-.065.362-.019.734.13 1.07.15.337.398.624.713.826s.683.31 1.06.31";

/** The gradient's stops, as the file has them */
const STOPS = [
  [0.08, "#9945ff"],
  [0.3, "#8752f3"],
  [0.5, "#5497d5"],
  [0.6, "#43b4ca"],
  [0.72, "#28e0b9"],
  [0.97, "#19fb9b"],
] as const;

function SolanaMark({ className, ...props }: React.ComponentProps<"svg">) {
  // One gradient id per mark, so two marks on a page never share one
  const gradient = `solana-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  return (
    <svg
      data-slot="solana-mark"
      viewBox="-10 -16.5 121 121"
      fill="none"
      aria-hidden="true"
      className={mergeClass("size-icon-sm shrink-0", className)}
      {...props}
    >
      <path fill={`url(#${gradient})`} d={SOLANA_PATH} />
      <defs>
        <linearGradient
          id={gradient}
          x1="8.526"
          x2="88.993"
          y1="90.097"
          y2="-3.016"
          gradientUnits="userSpaceOnUse"
        >
          {STOPS.map(([offset, color]) => (
            <stop key={offset} offset={offset} stopColor={color} />
          ))}
        </linearGradient>
      </defs>
    </svg>
  );
}

export { SolanaMark };
