import { RiCheckLine } from "@remixicon/react";
import { mergeClass } from "@solana/ui/class-name";
import { Tabs } from "@solana/ui/tabs";
import type * as React from "react";

import { StatusDot } from "./status-dot";

/*
 * The development loop as one switch: Write, Build, Deploy, Interact. The
 * DS's pill tabs: the current stage takes the pill, which slides
 * to it. Each stage says how it stands: done, running, failed with a count,
 * or the target the lesson is heading for. Base UI's Tabs underneath, so the
 * arrow keys move along it and a stage opens only on a press. The parts keep
 * the old kit's names and `data-slot`s (`@/shared/ui/stepper`).
 *
 * The DS's pill tabs as they come (the designer, 3 Dec): the `sm` size's
 * height, corners and padding, with no track of our own round them. The
 * parts are dressed only with what they do not set themselves: `mergeClass`
 * settles type and colour, and a second height or display class on a part
 * would be decided by the sheet's order. So the stages share the list's width
 * as flex items, not grid columns.
 */

function Stepper({
  className,
  ...props
}: React.ComponentProps<typeof Tabs.Root>) {
  return (
    <Tabs.Root
      data-slot="stepper"
      variant="pill"
      size="sm"
      className={className}
      {...props}
    />
  );
}

function StepperList({
  className,
  compact = false,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Tabs.List>, "className"> & {
  className?: string;
  compact?: boolean;
}) {
  return (
    <Tabs.List
      data-slot="stepper-list"
      data-compact={compact}
      aria-label="Development loop"
      className={mergeClass("group/stepper-list items-center", className)}
      {...props}
    >
      {children}
      {/* The pill draws a copy of the current tab in the text colour on the
          primary; its marks take that colour too, so they read on the fill */}
      <Tabs.Indicator
        data-slot="stepper-indicator"
        className="[&_[data-slot=status-dot]]:bg-content-on-primary [&_[data-slot=stepper-errors]]:text-on-primary [&_[data-slot=stepper-target]]:bg-content-on-primary [&_svg]:text-on-primary"
      />
    </Tabs.List>
  );
}

type StepperStatus = "idle" | "done" | "running" | "failed";

function StepperItem({
  className,
  status = "idle",
  errors,
  target = false,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Tabs.Tab>, "className"> & {
  className?: string;
  status?: StepperStatus;
  /** how many errors a failed stage has */
  errors?: number;
  /** the stage a lesson is heading for */
  target?: boolean;
}) {
  const label = typeof children === "string" ? children : undefined;
  const said = [
    label,
    status !== "idle" && status,
    status === "failed" && errors !== undefined && errors > 0
      ? `${errors} errors`
      : undefined,
    target && "target",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <Tabs.Tab
      data-slot="stepper-item"
      data-status={status}
      data-target={target || undefined}
      aria-label={said || undefined}
      className={mergeClass("min-w-0 flex-1 basis-0 justify-center", className)}
      {...props}
    >
      {status === "done" && (
        <RiCheckLine aria-hidden className="size-icon-xs text-success" />
      )}
      {status === "running" && <StatusDot variant="running" />}
      {status === "failed" && <StatusDot variant="error" />}
      <span
        data-slot="stepper-label"
        className="cap-trim group-data-[compact=true]/stepper-list:hidden"
      >
        {children}
      </span>
      {label && (
        <span
          aria-hidden="true"
          className="cap-trim hidden group-data-[compact=true]/stepper-list:inline"
        >
          {label.slice(0, 1)}
        </span>
      )}
      {status === "failed" && errors !== undefined && errors > 0 && (
        <span
          data-slot="stepper-errors"
          className="cap-trim text-danger group-data-[compact=true]/stepper-list:hidden"
        >
          {errors} {errors === 1 ? "error" : "errors"}
        </span>
      )}
      {target && <StatusDot data-slot="stepper-target" variant="target" />}
    </Tabs.Tab>
  );
}

export { Stepper, StepperItem, StepperList };
export type { StepperStatus };
