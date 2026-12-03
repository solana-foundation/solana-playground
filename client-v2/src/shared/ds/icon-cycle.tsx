import { mergeClass } from "@solana/ui/class-name";
import type * as React from "react";
import { useEffect, useState } from "react";

/*
 * Icons that take turns in one slot, as the DS's `TickerIcon` changes (the
 * local source's `ticker.tsx`, not in `@solana/ui` 0.2.1, and built on
 * `motion`, which this app does not ship), as the design lead set it (2 Dec):
 * a crossfade that moves up 2px, the one leaving fading and blurring out as
 * the next rises 2px into place and sharpens, together. The swap role's time
 * and blur. CSS transitions on each icon's state, so no animation library.
 * Under reduced motion it holds the first icon and never changes.
 */

/**
 * How long each icon stays before the next: long enough to read the mark,
 * short enough that the set is seen. The DS has no hold time for a cycle
 */
const HOLD_MS = 2400;

const STATE: Record<"shown" | "above" | "below", string> = {
  // Both move at once, on the swap role: the one leaving lifts 2px out
  // through the blur as it fades, the one arriving rises the same 2px from
  // below into place and sharpens, so the slot is never empty
  shown:
    "opacity-100 translate-y-0 [filter:none] [transition:opacity_var(--motion-swap-in),translate_var(--motion-swap-in),filter_var(--motion-swap-in)]",
  above:
    "opacity-0 -translate-y-0.5 [filter:blur(var(--motion-blur-swap))] [transition:opacity_var(--motion-swap-out),translate_var(--motion-swap-out),filter_var(--motion-swap-out)]",
  below: "opacity-0 translate-y-0.5 [filter:blur(var(--motion-blur-swap))]",
};

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function IconCycle({
  icons,
  className,
  ...props
}: Omit<React.ComponentProps<"span">, "children"> & {
  /** The icons in turn; one alone stands still */
  icons: readonly React.ReactNode[];
}) {
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    if (icons.length < 2 || prefersReducedMotion()) return;
    const next = setInterval(
      () => setCurrent((index) => (index + 1) % icons.length),
      HOLD_MS
    );
    return () => clearInterval(next);
  }, [icons.length]);
  const shown = current % Math.max(icons.length, 1);
  const previous = (shown - 1 + icons.length) % icons.length;

  return (
    <span
      data-slot="icon-cycle"
      aria-hidden="true"
      className={mergeClass(
        "inline-grid shrink-0 place-items-center",
        className
      )}
      {...props}
    >
      {icons.map((glyph, index) => {
        let state: keyof typeof STATE = "below";
        if (index === shown) state = "shown";
        else if (index === previous && icons.length > 1) state = "above";
        return (
          // Keyed by place: the set is fixed while it shows
          // eslint-disable-next-line react/no-array-index-key -- the icons have no ids of their own, and their order never changes
          <span
            key={index}
            data-state={state}
            className={`col-start-1 row-start-1 flex ${STATE[state]}`}
          >
            {glyph}
          </span>
        );
      })}
    </span>
  );
}

export { IconCycle };
