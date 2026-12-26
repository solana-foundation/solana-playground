import { mergeClass } from "@solana/ui/class-name";
import type * as React from "react";

/*
 * A badge a size under the design system's smallest (`Badge` `sm`, 20px with
 * 13px label text), for a tag that must sit quietly beside a mark, such as
 * Beta beside the navigation's lockup. The DS Badge lets a caller replace
 * only its type and colours, not its height or padding, so this is a part of
 * its own: the DS Badge's shape and neutral tone (subtle or strong, as its
 * `variant`), 14px tall (no size token: the design lead's call, 2px under
 * the small icon's 16) with 3px sides, and the caption style's face, weight,
 * tracking and capitals at 10px, under the caption's 12, which the DS has
 * no step for. TODO: the DS's own `xs` badge once a `@solana/ui` release has
 * one; this then becomes `<Badge size="xs">`.
 */
const SHAPE =
  "inline-flex h-3.5 shrink-0 items-center whitespace-nowrap rounded-badge px-0.75 align-middle";
/** The DS Badge's neutral tone, in its two variants */
const VARIANTS = {
  subtle: "bg-neutral-subtle text-neutral",
  strong: "bg-inverse text-inverse-strong",
} as const;
const TEXT =
  "[font-family:var(--type-caption-family)] [font-weight:var(--type-caption-weight)] [letter-spacing:var(--type-caption-tracking)] uppercase text-[10px] leading-[12px]";

function BadgeXs({
  variant = "subtle",
  className,
  children,
  ...props
}: React.ComponentProps<"span"> & { variant?: keyof typeof VARIANTS }) {
  return (
    <span
      data-slot="badge"
      data-size="xs"
      data-variant={variant}
      className={mergeClass(`${SHAPE} ${VARIANTS[variant]} ${TEXT}`, className)}
      {...props}
    >
      <span className="cap-trim">{children}</span>
    </span>
  );
}

export { BadgeXs };
