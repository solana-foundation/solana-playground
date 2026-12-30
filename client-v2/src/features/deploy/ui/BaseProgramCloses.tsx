import { RiAlertFill, RiAlertLine } from "@remixicon/react";
import { Badge } from "@solana/ui/badge";
import { icon } from "@solana/ui/icon";
import { Tooltip } from "@solana/ui/tooltip";

import { CLOSES_RULE } from "../model/closes";

const WarningIcon = icon(RiAlertLine, RiAlertFill);

export interface BaseProgramClosesProps {
  /** The closing date as shown ("11 Dec") */
  date: string;
  /** From 2 days before the date: the label reads as a warning */
  isWarning: boolean;
}

/**
 * "Closes {date}" beside the stepper: when the Kora program is closed for
 * lack of transactions. From 2 days before, amber with a warning icon. A button,
 * so the keyboard reaches the tooltip.
 */
const BaseProgramCloses = ({ date, isWarning }: BaseProgramClosesProps) => (
  <Tooltip.Root>
    <Tooltip.Trigger
      render={
        <Badge
          render={<button type="button" />}
          tone={isWarning ? "warning" : "neutral"}
          icon={
            isWarning ? (
              // One name: the icon draws a line and a filled glyph, and CSS shows one
              <span role="img" aria-label="Closes soon">
                <WarningIcon aria-hidden />
              </span>
            ) : undefined
          }
          id="flow-program-closes"
          data-warning={isWarning || undefined}
        />
      }
    >
      {`Closes ${date}`}
    </Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Positioner>
        <Tooltip.Popup>{`${CLOSES_RULE}.`}</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);

export default BaseProgramCloses;
