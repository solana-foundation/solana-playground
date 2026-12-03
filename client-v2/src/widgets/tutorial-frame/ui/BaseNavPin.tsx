import {
  RiPushpinFill,
  RiPushpinLine,
  RiUnpinFill,
  RiUnpinLine,
} from "@remixicon/react";
import { icon } from "@solana/ui/icon";
import { Sidebar } from "@solana/ui/sidebar";

const PinIcon = icon(RiPushpinLine, RiPushpinFill);
const UnpinIcon = icon(RiUnpinLine, RiUnpinFill);

interface BaseNavPinProps {
  pinned: boolean;
  onPinnedChange: (pinned: boolean) => void;
}

/** What the pin does next, as its name and its tooltip */
export const pinLabel = (pinned: boolean) =>
  pinned ? "Fold while I learn" : "Keep open";

/**
 * The pin in the navigation's open head in a tutorial: docks the overlay
 * open beside the chat until the learner leaves, and folds it back. The
 * shell reads its click as a pick that closes the overlay after it, which
 * leaves a pinned navigation pinned (`foldNav`). An item of the navigation,
 * so its tooltip is the sidebar's own.
 */
const BaseNavPin = ({ pinned, onPinnedChange }: BaseNavPinProps) => (
  <Sidebar.Item
    render={<button type="button" />}
    // The head's own rule: what is not a trigger fills the row
    data-sidebar-trigger=""
    aria-pressed={pinned}
    aria-label={pinLabel(pinned)}
    onClick={() => onPinnedChange(!pinned)}
  >
    {pinned ? <UnpinIcon /> : <PinIcon />}
  </Sidebar.Item>
);

export default BaseNavPin;
