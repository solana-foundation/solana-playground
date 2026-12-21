import type { ComponentPropsWithoutRef } from "react";

import { cn } from "@/shared/lib/utils";

interface SkeletonProps extends ComponentPropsWithoutRef<"div"> {
  height?: string;
  width?: string;
}

/**
 * A grey block that pulses on the design system's skeleton pace (the pulse
 * stops under reduced motion)
 */
const Skeleton = ({
  height = "1rem",
  width = "100%",
  className,
  style,
  ...props
}: SkeletonProps) => (
  <div
    aria-hidden
    className={cn(
      "rounded-control-sm bg-emphasized motion-safe:animate-[ds-progress-pulse_var(--timing-skeleton)_var(--easing-ease)_infinite]",
      className
    )}
    style={{ height, width, ...style }}
    {...props}
  />
);

const ExplorerSkeleton = () => (
  <div data-ds className="mx-xs mt-2xl flex flex-col px-xs">
    <div className="flex justify-between">
      <Skeleton height="1.625rem" width="4.25rem" />
      <Skeleton height="1.625rem" width="12.25rem" />
    </div>

    <div className="mt-xs" />
    <Skeleton height="1.875rem" />

    <div className="mt-xs" />
    <Skeleton
      height="1.75rem"
      width="8.5rem"
      style={{ marginInlineStart: "auto" }}
    />

    <div className="mt-md" />
    <div className="flex gap-xs">
      <Skeleton height="1.75rem" width="3.75rem" />
      <Skeleton height="1.75rem" width="4.125rem" />
      <Skeleton height="1.75rem" width="4.875rem" />
    </div>

    <div className="mt-1" />
    <Skeleton height="3.25rem" />

    <div className="mt-sm" />
    <div className="flex gap-xs">
      <Skeleton height="1.75rem" width="3.125rem" />
      <Skeleton height="1.75rem" width="3.875rem" />
      <Skeleton height="1.75rem" width="3.625rem" />
    </div>

    <div className="mt-1" />
    <Skeleton height="3.25rem" />
  </div>
);

export default ExplorerSkeleton;
