import { mergeClass } from "@solana/ui/class-name";
import type * as React from "react";

/*
 * What a list, a panel or a search says when it has nothing to show: an
 * icon, a title, a line of what to do, and an action (a DS `Button`). The
 * parts keep the old kit's names (`@/shared/ui/empty`), so an area moves by
 * its import. A dashed edge is the caller's: `border border-dashed
 * border-default` on `Empty`.
 */

function Empty({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty"
      className={mergeClass(
        "flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-lg rounded-card p-2xl text-center text-balance",
        className
      )}
      {...props}
    />
  );
}

function EmptyHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-header"
      className={mergeClass(
        "flex max-w-[24rem] flex-col items-center gap-xs",
        className
      )}
      {...props}
    />
  );
}

const MEDIA = {
  /** The caller's art as it is: an illustration, a logo */
  default: "",
  /** An icon in a grey well */
  icon: "size-control-md rounded-control bg-emphasized text-strong [&_svg]:size-icon-sm",
} as const;

function EmptyMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & { variant?: keyof typeof MEDIA }) {
  return (
    <div
      data-slot="empty-icon"
      data-variant={variant}
      className={mergeClass(
        `mb-xs flex shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0 ${MEDIA[variant]}`,
        className
      )}
      {...props}
    />
  );
}

/** A heading's style on a `div`: the caller picks the level, if any */
function EmptyTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-title"
      className={mergeClass("type-heading-md text-strong", className)}
      {...props}
    />
  );
}

function EmptyDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-description"
      className={mergeClass(
        "type-body-sm text-subtle [&>a]:text-link [&>a]:underline [&>a]:underline-offset-4",
        className
      )}
      {...props}
    />
  );
}

/** Where the actions go, under the header */
function EmptyContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="empty-content"
      className={mergeClass(
        "flex w-full max-w-[24rem] min-w-0 flex-col items-center gap-sm text-balance",
        className
      )}
      {...props}
    />
  );
}

export {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
};
