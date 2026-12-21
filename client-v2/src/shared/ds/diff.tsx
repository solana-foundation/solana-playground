import { mergeClass } from "@solana/ui/class-name";
import type * as React from "react";

/*
 * A change to a file, line by line, in a card: a header (the file and how
 * many lines were added and removed), the lines, and a footer for what to do
 * with it. The parts keep the old kit's names and `data-slot`s
 * (`@/shared/ui/diff`), so an area moves by its import, and the specs that
 * find a card by its slots keep finding it. The sync banner and the conflict
 * resolver (A6) can take these as they are.
 */

function Diff({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="diff"
      className={mergeClass(
        "flex w-full min-w-0 flex-col overflow-hidden rounded-card border border-default bg-elevated",
        className
      )}
      {...props}
    />
  );
}

function DiffHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="diff-header"
      className={mergeClass(
        "flex items-center gap-xs border-b border-separator px-md py-xs",
        className
      )}
      {...props}
    />
  );
}

/** The file's path, in the code font; a question passes its own type */
function DiffTitle({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="diff-title"
      className={mergeClass(
        "min-w-0 truncate type-mono-sm text-subtle",
        className
      )}
      {...props}
    />
  );
}

/* Lines added and removed, as the header counts them: +2 −1 */
function DiffStat({
  className,
  added = 0,
  removed = 0,
  ...props
}: React.ComponentProps<"span"> & { added?: number; removed?: number }) {
  return (
    <span
      data-slot="diff-stat"
      className={mergeClass(
        "ms-auto flex gap-xs type-mono-sm tabular-nums",
        className
      )}
      {...props}
    >
      <span className="text-success">+{added}</span>
      <span className="text-danger">−{removed}</span>
    </span>
  );
}

function DiffContent({ className, ...props }: React.ComponentProps<"pre">) {
  return (
    <pre
      data-slot="diff-content"
      className={mergeClass("overflow-x-auto py-xs type-mono-code", className)}
      {...props}
    />
  );
}

const LINE = {
  context: "text-subtle before:content-['_']",
  added: "bg-success-muted text-success before:content-['+']",
  removed: "bg-danger-muted text-danger before:content-['−']",
} as const;

type DiffLineVariant = keyof typeof LINE;

function DiffLine({
  className,
  variant = "context",
  ...props
}: React.ComponentProps<"code"> & { variant?: DiffLineVariant }) {
  return (
    <code
      data-slot="diff-line"
      data-variant={variant}
      className={mergeClass(
        `block px-md type-mono-code before:me-xs before:inline-block before:w-2 before:select-none ${LINE[variant]}`,
        className
      )}
      {...props}
    />
  );
}

function DiffFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="diff-footer"
      className={mergeClass(
        "flex items-center gap-2xs border-t border-separator px-md py-xs",
        className
      )}
      {...props}
    />
  );
}

export {
  Diff,
  DiffContent,
  DiffFooter,
  DiffHeader,
  DiffLine,
  type DiffLineVariant,
  DiffStat,
  DiffTitle,
};
