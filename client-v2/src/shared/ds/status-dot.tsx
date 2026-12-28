import { mergeClass } from "@solana/ui/class-name";
import type * as React from "react";

/**
 * The product's one vocabulary for state: a dot, in the DS's feedback
 * colours. The content shades, not the `-strong` fills: those are made to
 * carry white text, and on a dark surface a dot in them reads dull (the lime
 * one looked olive). The states keep the old kit's names, so a `Record` of states
 * moves over unchanged. Running pulses, with the opacity pulse the DS's
 * spinner and indeterminate progress fall back to, which reduced motion
 * keeps; everything else sits still.
 */
const VARIANTS = {
  idle: "bg-content-subtle",
  success: "bg-content-success",
  warning: "bg-content-warning",
  error: "bg-content-danger",
  info: "bg-content-info",
  running:
    "bg-brand animate-[ds-progress-pulse_var(--timing-skeleton)_var(--easing-ease)_infinite]",
  target: "bg-brand",
} as const;

/**
 * Half an icon step, as a `Badge`'s dot is: 6px beside `xs` text, 8px for
 * `lg`. `sm` is a 4px point for a dense row.
 */
const SIZES = {
  sm: "size-1",
  md: "size-[calc(var(--size-icon-xs)/2)]",
  lg: "size-[calc(var(--size-icon-sm)/2)]",
} as const;

type StatusDotVariant = keyof typeof VARIANTS;
type StatusDotSize = keyof typeof SIZES;

/**
 * A state as a dot. It renders no words, so callers add them where it
 * matters: it is hidden from screen readers.
 */
function StatusDot({
  className,
  variant = "idle",
  size = "md",
  ...props
}: React.ComponentProps<"span"> & {
  variant?: StatusDotVariant;
  size?: StatusDotSize;
}) {
  return (
    <span
      data-slot="status-dot"
      data-variant={variant}
      data-size={size}
      aria-hidden="true"
      className={mergeClass(
        `inline-block shrink-0 rounded-full ${VARIANTS[variant]} ${SIZES[size]}`,
        className
      )}
      {...props}
    />
  );
}

export { StatusDot, type StatusDotSize, type StatusDotVariant };
