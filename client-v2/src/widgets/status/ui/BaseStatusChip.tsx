import { RiCloseLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Drawer } from "@solana/ui/drawer";
import { useEffect, useRef } from "react";

import { StatusDot } from "@/shared/ds/status-dot";

import type { ChipView, StatusIndicator } from "../model/indicators";
import { DOT, IndicatorDot, RetryButton, stateWords } from "./parts";

/** Centred on the name and the state; 28 px to the eye, a fingertip tall to the
 * touch (Spec 06, "Accessibility") */
const ROW_BUTTON =
  "relative after:absolute after:inset-x-0 after:-inset-y-2 after:content-['']";

export interface BaseStatusChipProps {
  chip: ChipView;
  /** Network, AI, Rust analyzer, in that order */
  indicators: readonly StatusIndicator[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A row's action was picked; the sheet closes first */
  onAction: (indicator: StatusIndicator) => void;
  /** A row's Try again; the sheet stays open to show what it found */
  onRetry: (indicator: StatusIndicator) => Promise<unknown>;
}

/**
 * The phone's status: one chip in the work page's bar with the worst of the
 * three, and a sheet from the bottom with a row for each (Spec 06, "On a
 * phone"), grouped as a settings list is: the name and its state, the one
 * action beside them, and why only while not ready. Every target is a
 * fingertip tall. When the bar runs out of room
 * the chip gives way before the project's name: it shrinks to its dot, and
 * its name still says it all.
 */
const BaseStatusChip = ({
  chip,
  indicators,
  open,
  onOpenChange,
  onAction,
  onRetry,
}: BaseStatusChipProps) => {
  // A Try again that is answered takes its button away, and the sheet has no
  // focus return as the row and the rail do: focus that the button held moves
  // to that row's name, so a keyboard user keeps their place
  const retried = useRef<StatusIndicator["id"]>(undefined);
  const sheet = useRef<HTMLDivElement>(null);
  const retry = (indicator: StatusIndicator) => {
    retried.current = indicator.id;
    return onRetry(indicator);
  };
  useEffect(() => {
    const id = retried.current;
    if (id === undefined) return;
    if (indicators.find((i) => i.id === id)?.panel?.retry) return;
    retried.current = undefined;
    // Only when the removed button held the focus: it then falls to the body,
    // or to the sheet the focus trap keeps it in. A user who moved on to
    // another control while the retry ran keeps their place
    const active = document.activeElement;
    if (active && active !== document.body && active !== sheet.current) return;
    sheet.current
      ?.querySelector<HTMLElement>(`[data-status="${id}"] [data-focus-return]`)
      ?.focus();
  }, [indicators]);

  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Trigger
        data-ds
        aria-label={chip.label}
        data-testid="status-chip"
        data-state-kind={chip.state}
        // The button is a fingertip tall (Spec 06, "Accessibility"); the pill
        // inside is the 32 px the eye sees
        className="group inline-flex h-11 min-w-8 shrink-[100] items-center outline-none"
      >
        {/* The words wrap onto a second line the fixed height clips, so a chip
            squeezed below its full width is the dot alone rather than cut words */}
        <span className="inline-flex h-8 min-w-0 flex-1 flex-wrap content-start items-center justify-center gap-x-2xs overflow-hidden rounded-full px-sm type-control-sm-strong text-strong transition-colors group-hover:bg-secondary-hover group-focus-visible:focus-ring">
          <span className="flex h-full items-center">
            <StatusDot variant={DOT[chip.state]} />
          </span>
          <span className="flex h-full items-center">{chip.words}</span>
        </span>
      </Drawer.Trigger>
      <Drawer.Portal>
        <Drawer.Backdrop />
        <Drawer.Viewport>
          <Drawer.Popup ref={sheet}>
            {/* The head of the navigation sheet: the phone bar's height and
                hairline, the sheet's name with the chip's words under it, and
                a 28 px close on the same line */}
            <div className="flex h-(--phone-bar) shrink-0 items-center gap-sm border-b border-separator px-lg">
              <div className="flex min-w-0 flex-1 flex-col">
                <Drawer.Title className="type-body-sm text-strong">
                  Status
                </Drawer.Title>
                <Drawer.Description className="type-body-xs text-subtle">
                  {chip.words}
                </Drawer.Description>
              </div>
              <Drawer.Close
                render={
                  <Button
                    variant="ghost"
                    size="xs"
                    icon={<RiCloseLine aria-hidden="true" />}
                    aria-label="Close"
                    // A fingertip's tap area round the 28 px button
                    className="relative shrink-0 before:absolute before:-inset-2"
                  />
                }
              />
            </div>
            <Drawer.Content className="gap-0 p-0!">
              {/* One group on the sheet itself, a row each, set apart by the
                muted hairline: the dot, the name and its state on one line
                (the navigation rows' type), why under them, and the actions in
                a row of their own so the state never wraps for them */}
              <ul className="flex flex-col divide-y divide-separator">
                {indicators.map((indicator) => (
                  <li
                    key={indicator.id}
                    data-status={indicator.id}
                    data-state-kind={indicator.state}
                    className="grid grid-cols-[auto_1fr_auto] items-center gap-x-sm gap-y-2xs px-lg py-md"
                  >
                    <IndicatorDot state={indicator.state} />
                    <span
                      data-focus-return
                      tabIndex={-1}
                      className="type-label-md text-strong outline-none"
                    >
                      {indicator.name}
                    </span>
                    <span className="type-label-md text-end text-subtle">
                      {stateWords(indicator)}
                    </span>
                    {indicator.state !== "ready" && indicator.detail && (
                      <p className="col-span-2 col-start-2 type-body-xs text-pretty text-subtle">
                        {indicator.detail}
                      </p>
                    )}
                    {(indicator.panel?.retry || indicator.action) && (
                      <div className="col-span-2 col-start-2 mt-2xs flex flex-wrap gap-2xs">
                        {indicator.panel?.retry && (
                          <RetryButton
                            indicator={indicator}
                            onRetry={retry}
                            variant="secondary"
                            className={ROW_BUTTON}
                          />
                        )}
                        {indicator.action && (
                          <Button
                            variant="secondary"
                            size="sm"
                            className={ROW_BUTTON}
                            // The row names what changes, so the button shows the
                            // verb alone and leaves the state its line; the name
                            // keeps it all
                            aria-label={indicator.action.text}
                            onClick={() => {
                              onOpenChange(false);
                              onAction(indicator);
                            }}
                          >
                            {indicator.action.text.split(" ")[0]}
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
};

export default BaseStatusChip;
