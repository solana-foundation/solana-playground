import { RiShareBoxLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Tooltip } from "@solana/ui/tooltip";

export interface BaseShareButtonProps {
  /** The open project's name, which the button's accessible name carries */
  name: string;
  /** Open the share dialog for that project */
  onShare: () => void;
}

/**
 * The design system's ghost icon button, coloured as the stage bar's icons
 * (BaseStageBar's `BAR_CONTROL`), so the row reads as one set. It draws inside
 * the editor head's `data-ds` scope.
 */
const BAR_CONTROL = "text-subtle hover:text-strong";

/**
 * The frame header's Share, drawn from what it is given: its name says which
 * project it shares, its tooltip reads "Share as a gist"
 */
const BaseShareButton = ({ name, onShare }: BaseShareButtonProps) => (
  <Tooltip.Root>
    <Tooltip.Trigger
      render={
        <Button
          id="flow-share"
          type="button"
          variant="ghost"
          size="xs"
          icon={<RiShareBoxLine aria-hidden />}
          className={BAR_CONTROL}
          aria-label={`Share ${name}`}
          onClick={onShare}
        />
      }
    />
    <Tooltip.Portal>
      <Tooltip.Positioner>
        <Tooltip.Popup>Share as a gist</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);

export default BaseShareButton;
