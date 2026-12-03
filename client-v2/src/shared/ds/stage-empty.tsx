import { mergeClass } from "@solana/ui/class-name";
import { Progress } from "@solana/ui/progress";
import type * as React from "react";

/*
 * What a stage says before there is anything on it: what it is for, what it
 * needs, and the one thing to do, centred in the stage. It is `Empty` at a
 * stage's scale, with a progress line and an eyebrow: the stage's title is
 * its page's heading. It sits on the
 * stage's own ground. On a phone the actions pin to the foot, the first
 * action last, under the thumb, and as wide as the screen. A stage that shows
 * results rather than an empty state passes `my-0 items-start text-start`.
 * The parts keep the old kit's names (`@/shared/ui/stage-empty`).
 */

function StageEmpty({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="stage-empty"
      className={mergeClass(
        "mx-auto my-auto flex w-full max-w-[36rem] flex-col items-center gap-lg px-2xl py-3xl text-center",
        className
      )}
      {...props}
    />
  );
}

function StageEmptyMedia({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="stage-empty-media"
      className={mergeClass(
        "grid size-11 place-items-center rounded-card bg-emphasized text-subtle [&_svg]:size-icon-md",
        className
      )}
      {...props}
    />
  );
}

/**
 * Where the stage acts, above its title: the network a deploy goes to. A
 * quiet line, so the title stays the one heading; a `StatusDot` or a `Badge`
 * may lead it. It sits closer to the title than the stage's gap, to read as
 * part of it.
 */
function StageEmptyEyebrow({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="stage-empty-eyebrow"
      className={mergeClass(
        "-mb-xs inline-flex items-center gap-2xs type-body-xs-strong text-subtle",
        className
      )}
      {...props}
    />
  );
}

function StageEmptyTitle({
  className,
  children,
  ...props
}: React.ComponentProps<"h2">) {
  return (
    <h2
      data-slot="stage-empty-title"
      className={mergeClass("type-heading-xl text-strong", className)}
      {...props}
    >
      {children}
    </h2>
  );
}

/** The facts that set it up, in the mono face: a program, a network, a size */
function StageEmptyMeta({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="stage-empty-meta"
      className={mergeClass("type-mono-xs text-subtle", className)}
      {...props}
    />
  );
}

/**
 * A run with no end to count to, under the title and its meta: the DS's
 * indeterminate `Progress`, thin. For the eye only: the title says it runs.
 */
function StageEmptyProgress({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="stage-empty-progress"
      aria-hidden="true"
      className={mergeClass("w-60 max-w-full", className)}
      {...props}
    >
      {/* eslint-disable-next-line unicorn/no-null -- Base UI's Progress
          is indeterminate at `null`, not `undefined` */}
      <Progress.Root value={null}>
        <Progress.Track size="xs">
          <Progress.Indicator />
        </Progress.Track>
      </Progress.Root>
    </div>
  );
}

/** Balanced, as a centred line of two should be */
function StageEmptyDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="stage-empty-description"
      className={mergeClass(
        "max-w-[28rem] type-body-sm text-balance text-subtle",
        className
      )}
      {...props}
    />
  );
}

/** One thing to know first, in an `Alert` or a line of its own */
function StageEmptyNotice({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="stage-empty-notice"
      className={mergeClass("w-full", className)}
      {...props}
    />
  );
}

/**
 * The stage's actions, DS `Button`s at `lg`, `gap-2xs` apart. On a phone they
 * stack at the foot over the stage's ground, the first last. On a phone the
 * stage's ground is the frame's own (`--background`), not the DS page's: a
 * `bg-page` foot drew a box of another grey round the buttons.
 */
function StageEmptyActions({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="stage-empty-actions"
      className={mergeClass(
        "flex flex-wrap items-center justify-center gap-2xs pt-md max-md:sticky max-md:bottom-0 max-md:w-full max-md:flex-col-reverse max-md:items-stretch max-md:bg-(--background) max-md:pt-lg max-md:pb-lg",
        className
      )}
      {...props}
    />
  );
}

function StageEmptyFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="stage-empty-footer"
      className={mergeClass("pt-lg type-body-xs text-subtle", className)}
      {...props}
    />
  );
}

export {
  StageEmpty,
  StageEmptyActions,
  StageEmptyDescription,
  StageEmptyEyebrow,
  StageEmptyFooter,
  StageEmptyMedia,
  StageEmptyMeta,
  StageEmptyNotice,
  StageEmptyProgress,
  StageEmptyTitle,
};
