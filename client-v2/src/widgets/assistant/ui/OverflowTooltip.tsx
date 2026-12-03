import { Tooltip } from "@solana/ui/tooltip";
import type { ComponentProps, ReactElement, Ref } from "react";
import { useRef, useState } from "react";

const OVERFLOW = "[data-overflow]";

/** Whether the text marked `data-overflow`, `trigger` or inside it, is cut short */
const isCut = (trigger: HTMLElement | null) => {
  const text = trigger?.matches(OVERFLOW)
    ? trigger
    : trigger?.querySelector<HTMLElement>(OVERFLOW);
  return !!text && text.scrollWidth > text.clientWidth;
};

/**
 * Shows `label` whole in a tooltip over `children`, the trigger, but only
 * while its `data-overflow` text is cut: a name that fits has nothing more to
 * say. Measured as the tooltip asks to open, so a resize in between is no
 * stale answer.
 *
 * The rest of the props and `ref` go to the trigger, so another trigger may
 * render this one (the model menu's does, through its `render`) and keep its
 * own state attributes and handlers: the outer trigger's props are merged in.
 */
export function OverflowTooltip({
  label,
  children,
  ref,
  ...trigger
}: {
  label: string;
  children: ReactElement;
  ref?: Ref<HTMLElement>;
} & Omit<
  ComponentProps<typeof Tooltip.Trigger>,
  "render" | "children" | "ref"
>) {
  const [open, setOpen] = useState(false);
  const element = useRef<HTMLElement | null>(null);
  const setElement = (node: HTMLElement | null) => {
    element.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };
  return (
    <Tooltip.Root
      open={open}
      onOpenChange={(next) => setOpen(next && isCut(element.current))}
    >
      <Tooltip.Trigger {...trigger} ref={setElement} render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner>
          {/* A model id has no spaces to wrap at */}
          <Tooltip.Popup className="break-all">{label}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
