import { RiQuestionFill, RiQuestionLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Popover } from "@solana/ui/popover";
import type * as React from "react";

const QuestionIcon = icon(RiQuestionLine, RiQuestionFill);

/**
 * A question mark beside a setting, and the answer on hover, focus or tap:
 * the design system's look for `@/shared/ui/help-tip`. A popover, not a
 * tooltip, since a tooltip never shows on a tap. Its type and name are its
 * own: props come first, so a caller cannot turn it into a submit or drop
 * its label.
 */
function HelpTip({
  className,
  label = "More about this",
  children,
}: {
  className?: string;
  label?: string;
  children: React.ReactNode;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger
        openOnHover
        delay={300}
        render={
          <Button
            type="button"
            data-slot="help-tip"
            variant="ghost"
            size="xs"
            icon={<QuestionIcon aria-hidden />}
            aria-label={label}
            className={className}
          />
        }
      />
      <Popover.Portal>
        <Popover.Positioner>
          <Popover.Popup className="max-w-64">
            <Popover.Description render={<div />}>
              {children}
            </Popover.Description>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export { HelpTip };
