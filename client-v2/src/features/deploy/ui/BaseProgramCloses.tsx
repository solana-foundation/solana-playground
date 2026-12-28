import { TriangleAlert } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

export const CLOSES_TOOLTIP = "Closes after 7 days with no transactions.";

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
  <Tooltip>
    <TooltipTrigger asChild>
      <Badge
        asChild
        variant="outline"
        id="flow-program-closes"
        data-warning={isWarning || undefined}
        className={cn(
          isWarning && "border-warning/40 bg-warning/10 text-warning-ink"
        )}
      >
        <button type="button">
          {isWarning && <TriangleAlert role="img" aria-label="Closes soon" />}
          {`Closes ${date}`}
        </button>
      </Badge>
    </TooltipTrigger>
    <TooltipContent>{CLOSES_TOOLTIP}</TooltipContent>
  </Tooltip>
);

export default BaseProgramCloses;
