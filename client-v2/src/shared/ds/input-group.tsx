import { Button, type ButtonProps } from "@solana/ui/button";
import {
  FIELD_GROUP_FOCUS_RING,
  mergeClass,
  withClass,
} from "@solana/ui/class-name";
import { Input, type InputProps } from "@solana/ui/input";
import type * as React from "react";

/*
 * An Input with something before it: an icon (a search glass) or a logo (an
 * Avatar with no size), and an icon button after it if it needs one.
 *
 * `@solana/ui` 0.2.1 does not export an InputGroup. This one copies the
 * local `solana-ds` source's (`ds/components/input`, at `e306aec`): the group
 * draws the field, with Input's look at its size, and the input inside it has
 * no edge of its own. What starts the field has as much room before it as
 * above and below it, and sits a text gap from the input. Its classes are the
 * source's field box (`combobox/skins.ts`, `surfaces.ts` `FIELD_LEADING`), in
 * the DS's tokens. Three differences, until a release exports the real one:
 *
 * - The source's `Input` knows it is in a group and drops its own edge. 0.2.1's
 *   does not, so the input here is `InputGroupInput`, the DS `Input` with its
 *   edge, fill, height and ring taken off.
 * - The source reads the size of the `Field` round it; 0.2.1 does not export
 *   that, so `size` is set on the group (md without one).
 * - An icon button at the end is `InputGroupButton`, sized as the source's
 *   field buttons are (`--field-btn`: 8px shorter than the field).
 *
 *   <InputGroup>
 *     <RiSearchLine aria-hidden />
 *     <InputGroupInput placeholder="Search tokens" aria-label="Search" />
 *   </InputGroup>
 */

type InputGroupVariant = NonNullable<InputProps["variant"]>;
type InputGroupSize = NonNullable<InputProps["size"]>;

/** The field box's fill or edge, as Input's; hover skips invalid and focused fields */
const VARIANTS: Record<InputGroupVariant, string> = {
  outlined:
    "border-default not-has-[input[data-invalid]]:not-has-[input[data-disabled]]:not-has-[input:focus]:hover:border-default-hover",
  filled:
    "border-transparent bg-field not-has-[input[data-disabled]]:not-has-[input:focus]:hover:bg-field-hover",
};

/**
 * Input's height, radius, start inset and text at each size, and a 4px end
 * inset for an icon button. `--box-h` is the one-row height the leading
 * room is worked out from; `--field-btn` and `--field-btn-r` size the
 * button at the end.
 */
const SIZES: Record<InputGroupSize, string> = {
  sm: "[--box-h:var(--size-control-sm)] min-h-control-sm rounded-field-sm ps-control-sm pe-[calc(--spacing(1)-var(--border-width-control))] type-control-sm [--field-btn:calc(var(--size-control-sm)-8px)] [--field-btn-r:max(0px,calc(var(--radius-field-sm)-var(--spacing)))] has-[>input:last-child]:pe-control-sm",
  md: "[--box-h:var(--size-control-md)] min-h-control-md rounded-field ps-control-md pe-[calc(--spacing(1)-var(--border-width-control))] type-control-md [--field-btn:calc(var(--size-control-md)-8px)] [--field-btn-r:max(0px,calc(var(--radius-field)-var(--spacing)))] has-[>input:last-child]:pe-control-md",
  lg: "[--box-h:var(--size-control-lg)] min-h-control-lg rounded-field ps-control-lg pe-[calc(--spacing(1)-var(--border-width-control))] type-control-lg [--field-btn:calc(var(--size-control-lg)-8px)] [--field-btn-r:max(0px,calc(var(--radius-field)-var(--spacing)))] has-[>input:last-child]:pe-control-lg",
};

/** Even room before a leading logo (an icon-md Avatar) or icon (icon-sm) */
const LEADING = [
  "has-[>[data-avatar]:first-child]:ps-[calc((var(--box-h)-var(--size-icon-md))/2-var(--border-width-control))]",
  "has-[>svg:first-child]:ps-[calc((var(--box-h)-var(--size-icon-sm))/2-var(--border-width-control))]",
  "[&>[data-avatar]]:size-icon-md [&>svg]:size-icon-sm [&>svg]:shrink-0 [&>svg]:text-subtle",
].join(" ");

/** The input's states, which Base UI marks on the input, shown on the field round it */
const STATES = [
  "has-[input[data-invalid]]:border-danger",
  "has-[input[data-disabled]]:cursor-not-allowed has-[input[data-disabled]]:text-disabled",
  "data-[variant=filled]:has-[input[data-disabled]]:bg-field-disabled data-[variant=outlined]:has-[input[data-disabled]]:border-default-disabled",
].join(" ");

// Full width at no specificity, so a caller's width (`w-60`) wins:
// `mergeClass` resolves only type and colour classes
const BOX = `flex [:where(&)]:w-full min-w-0 cursor-text items-center gap-2xs border-(length:--border-width-control) text-strong transition-[background-color,border-color] ${FIELD_GROUP_FOCUS_RING} ${LEADING} ${STATES}`;

function InputGroup({
  variant = "filled",
  size = "md",
  className,
  ...props
}: React.ComponentProps<"div"> & {
  variant?: InputGroupVariant;
  size?: InputGroupSize;
}) {
  return (
    <div
      data-slot="input-group"
      role="group"
      data-variant={variant}
      data-control-size={size}
      className={mergeClass(
        `${BOX} ${VARIANTS[variant]} ${SIZES[size]}`,
        className
      )}
      {...props}
    />
  );
}

/**
 * The DS `Input`, bare: the group draws its field. Its fill is replaced by
 * the same variants it is set with; the layout and the ring, which
 * `withClass` does not resolve, are taken off with `!`.
 */
const BARE =
  "min-w-12 flex-1 self-stretch bg-transparent not-data-disabled:not-focus:hover:bg-transparent data-disabled:bg-transparent h-auto! rounded-none! border-0! px-0! focus:outline-none!";

function InputGroupInput({ className, ...props }: InputProps) {
  return (
    <Input
      data-slot="input-group-control"
      className={withClass(BARE, className)}
      {...props}
    />
  );
}

/** An icon button at the field's end: a clear, a reveal, a send */
function InputGroupButton({
  variant = "ghost",
  className,
  ...props
}: Omit<ButtonProps, "size">) {
  return (
    <Button
      data-slot="input-group-button"
      variant={variant}
      size="sm"
      className={withClass(
        "size-(--field-btn)! shrink-0 rounded-(--field-btn-r)!",
        className
      )}
      {...props}
    />
  );
}

export {
  InputGroup,
  InputGroupButton,
  InputGroupInput,
  type InputGroupSize,
  type InputGroupVariant,
};
