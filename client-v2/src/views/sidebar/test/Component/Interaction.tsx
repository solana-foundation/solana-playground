import { Collapsible } from "@solana/ui/collapsible";
import type { FC } from "react";

interface InteractionProps {
  name: string;
  /** What the card holds, quiet beside the name: "1 arg · 1 account" */
  meta?: string;
  /** Held open from outside; left out, the card folds on its own */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * One instruction, account or event: a card that folds open. The name is
 * the only heading; what opens under it sits below a hairline, so the card
 * reads as a head and a body, not as nested folds.
 */
const Interaction: FC<React.PropsWithChildren<InteractionProps>> = ({
  name,
  meta,
  open,
  onOpenChange,
  children,
}) => (
  <div className="rounded-card border border-default bg-elevated">
    <Collapsible.Root
      open={open}
      onOpenChange={onOpenChange ? (next) => onOpenChange(next) : undefined}
    >
      {/* The DS trigger draws its chevron after the label, at the row's end */}
      <Collapsible.Trigger className="min-h-12 w-full gap-xs rounded-card px-lg py-md text-strong">
        {/* A long name wraps inside the card instead of running past it */}
        <span className="min-w-0 flex-1 text-start type-mono-sm-strong [overflow-wrap:anywhere]">
          {name}
        </span>
        {meta && <span className="type-body-xs text-subtle">{meta}</span>}
      </Collapsible.Trigger>
      <Collapsible.Panel>
        <div className="border-t border-separator p-lg">{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  </div>
);

export default Interaction;
