import { BadgeXs } from "@/shared/ds/badge-xs";
import { LogoLockup, LogoLockupMark } from "@/shared/ui/logo";

/**
 * The lockup at the head of the open navigation, with Beta beside it on the
 * line of "Playground". The lockup is an asset, drawn in the text's colour
 */
export const NavLogo = () => (
  <span className="flex items-end gap-xs">
    {/* 24px tall, under the 32px row it sits in: the lockup's own 28 crowded
        the head */}
    <LogoLockup aria-hidden="true" className="h-6" />
    {/* Under the DS's smallest badge, which crowded the 24px lockup */}
    <BadgeXs variant="strong" className="mb-px">
      Beta
    </BadgeXs>
  </span>
);

/** The lockup's mark alone, at the head of the rail: an svg, which the rail's item sizes as its icon */
export const NavRailLogo = () => <LogoLockupMark aria-hidden="true" />;
