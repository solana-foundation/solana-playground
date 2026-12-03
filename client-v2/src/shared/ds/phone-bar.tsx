import type { ReactNode } from "react";

import { cn } from "@/shared/lib/utils";

/**
 * The bar across the top of every phone page, the prototype's `PhoneBar`: the
 * frame's base colour with one muted hairline under it, the same height and
 * padding on every screen (the designer, 3 Dec). The pager's pages and the
 * tutorial's head share it.
 */
export const PhoneBar = ({
  children,
  className,
  ...attrs
}: {
  children: ReactNode;
  /** Added to the bar's own classes, for what a screen needs beyond them */
  className?: string;
} & Record<`data-${string}`, string>) => (
  <div
    data-ds
    data-testid="phone-bar"
    className={cn(
      "frosted relative z-2 flex h-phone-bar shrink-0 items-center gap-1 border-b border-separator pr-2 pl-1.5",
      className
    )}
    {...attrs}
  >
    {children}
  </div>
);

/**
 * A Chat or Code segment, the DS's outlined toggle at its `sm` height (32 px)
 * in the 60 px bar, so the bar has air above and below it; the invisible
 * `before` keeps the tap 48 px.
 */
export const PHONE_PANE_TAB =
  "before:absolute before:inset-x-0 before:-inset-y-2";
