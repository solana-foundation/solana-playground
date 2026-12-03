import { RiArrowDownLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";

export interface BaseBackPillProps {
  /** "Back to step 3", or "Back to the start" before Start */
  label: string;
  onClick: () => void;
}

/**
 * Floats above the feed's foot while the live card is wholly off screen.
 * Opaque in both themes: the raised button's fill is solid, so the feed never
 * shows through it.
 */
const BaseBackPill = ({ label, onClick }: BaseBackPillProps) => (
  <Button
    variant="raised"
    size="xs"
    onClick={onClick}
    startIcon={<RiArrowDownLine aria-hidden="true" />}
    className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 animate-menu-in rounded-full shadow-elevation-3"
  >
    {label}
  </Button>
);

export default BaseBackPill;
