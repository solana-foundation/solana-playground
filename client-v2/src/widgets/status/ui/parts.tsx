import { Button } from "@solana/ui/button";
import { mergeClass } from "@solana/ui/class-name";
import { Popover } from "@solana/ui/popover";
import { Tooltip } from "@solana/ui/tooltip";
import type { ComponentProps, ReactElement } from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { StatusDot } from "@/shared/ds/status-dot";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type {
  IndicatorId,
  StatusIndicator,
  StatusState,
} from "../model/indicators";

/** What did not happen when Try again still finds it down: "Could not …" */
const RETRY_FAILURE: Record<IndicatorId, string> = {
  network: "reach the network",
  ai: "reach the hosted model",
  rust: "start the Rust analyzer",
};

/**
 * The one mapping from a state to its dot, for every place status shows.
 * Waiting is the warning colour, as the offline notice over the stage is, so
 * one state never shows two severities; only a failure is red.
 */
export const DOT: Record<
  StatusState,
  "success" | "running" | "warning" | "error" | "idle"
> = {
  ready: "success",
  working: "running",
  "not-ready": "warning",
  failed: "error",
  idle: "idle",
};

/**
 * A navigation row of the status, on the navigation items' lines (the design
 * lead's, 2 Dec): 32 px, the dot in the icons' 16 px column at 18 px and the
 * words at 42; the icon and name in the strong text, as Get set up's steps,
 * the state in grey (`BaseStatusRow`); a fill on hover; below md a fingertip
 * tall. Not the DS's `Sidebar.Item`: the column around it is not on the DS yet
 */
export const ROW_ITEM =
  "flex h-control-sm w-full min-w-0 items-center gap-xs overflow-hidden rounded-control-sm ps-sm pe-sm text-start type-body-xs text-strong outline-none transition-colors hover:bg-emphasized-hover hover:text-strong focus-visible:focus-ring-inset data-popup-open:bg-emphasized-hover max-md:h-9 max-md:gap-xs max-md:rounded-card max-md:px-2.5 max-md:type-label-md";

/**
 * A rail button, as the old rail's: a 32 px square with the icon in the
 * middle; a fingertip wide and tall on a touch screen (Spec 06,
 * "Accessibility"), the margin keeping the icon on the rail's centre line.
 */
export const RAIL_ITEM =
  "grid size-control-sm shrink-0 place-items-center rounded-control-sm text-subtle outline-none transition-colors hover:bg-emphasized-hover hover:text-strong focus-visible:focus-ring-inset data-popup-open:bg-emphasized-hover pointer-coarse:-ms-1.5 pointer-coarse:size-11";

/** Asks again; busy until it settles, and a rejection says "Could not reach …" */
export const RetryButton = ({
  indicator,
  onRetry,
  className,
  variant = "tertiary",
}: {
  indicator: StatusIndicator;
  onRetry: (indicator: StatusIndicator) => Promise<unknown>;
  className?: string;
  /** The look: outlined in the panels, `secondary` in the phone's sheet */
  variant?: "tertiary" | "secondary";
}) => (
  <AsyncButton
    variant={variant}
    size="sm"
    className={className}
    loadingText="Trying…"
    onClick={() => onRetry(indicator)}
    onError={reportButtonFailure(RETRY_FAILURE[indicator.id])}
  >
    Try again
  </AsyncButton>
);

/** What an indicator says when pressed: its words, why, and its actions */
export const StatusDetail = ({
  indicator,
  onAction,
  onRetry,
}: {
  indicator: StatusIndicator;
  onAction: (indicator: StatusIndicator) => void;
  /** Asks again; the button is busy until it settles, and a rejection says
   * "Could not reach …" */
  onRetry: (indicator: StatusIndicator) => Promise<unknown>;
}) => (
  <>
    {indicator.detail && (
      <p className="type-body-sm text-subtle">{indicator.detail}</p>
    )}
    {(indicator.panel?.retry || indicator.action) && (
      <div className="flex flex-wrap gap-2xs">
        {indicator.panel?.retry && (
          <RetryButton
            indicator={indicator}
            onRetry={onRetry}
            // A fingertip tall on a phone (Spec 06, "Accessibility")
            className="max-md:min-h-11"
          />
        )}
        {indicator.action && (
          <Button
            variant="tertiary"
            size="sm"
            className="max-md:min-h-11"
            onClick={() => onAction(indicator)}
          >
            {indicator.action.text}
          </Button>
        )}
      </div>
    )}
  </>
);

const after = (words: string) => words.split(" · ").slice(1).join(" · ");

/**
 * The state under an indicator's name, where the name is already shown: the
 * AI's and the analyzer's words lose their short name ("AI · Off" reads
 * "Off"), the network keeps the cluster's
 */
export const stateWords = (indicator: StatusIndicator) => {
  if (indicator.id === "network") return indicator.words;
  const rest = after(indicator.words);
  if (rest) return rest;
  // "gpt-5-mini" is the state itself; "Rust" alone, not started, says it in its tip
  return indicator.state === "ready" ? indicator.words : after(indicator.tip);
};

/** A dot sized for the 16 px glyph box every navigation row's icon has */
export const IndicatorDot = ({
  state,
  className,
}: {
  state: StatusState;
  className?: string;
}) => (
  <span
    className={mergeClass(
      "grid size-icon-sm shrink-0 place-items-center",
      className
    )}
  >
    <StatusDot variant={DOT[state]} size="lg" />
  </span>
);

/**
 * A rail button's tip beside the rail, in the row's words. `trigger` is the
 * button itself, or a popup's trigger rendered as it.
 */
export const RailTip = ({
  tip,
  trigger,
}: {
  tip: string;
  trigger: ReactElement;
}) => (
  <Tooltip.Root>
    <Tooltip.Trigger render={trigger} />
    <Tooltip.Portal>
      <Tooltip.Positioner side="right">
        <Tooltip.Popup>{tip}</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);

/**
 * An indicator's panel in the status row or on the rail: its name, words,
 * line and buttons. It closes when an action is picked, since the action goes
 * elsewhere (the settings, Connect a model). Try again keeps it open while it
 * asks and when the answer is still down; once it is answered the indicator
 * has no panel any more, so the panel goes with it, and `onGone` hands focus
 * back to the indicator (see `useFocusAfterPanel`).
 */
export const StatusPanel = ({
  indicator,
  trigger,
  side,
  align,
  sideOffset,
  onPick,
  onAction,
  onRetry,
  onGone,
  tip,
}: {
  indicator: StatusIndicator;
  /** The indicator's button, which the panel hangs from */
  trigger: ReactElement;
  /** On the rail: the button's tip, shown on hover and focus */
  tip?: string;
  side: ComponentProps<typeof Popover.Positioner>["side"];
  align: ComponentProps<typeof Popover.Positioner>["align"];
  sideOffset?: number;
  /** The panel opened */
  onPick: (indicator: StatusIndicator) => void;
  onAction: (indicator: StatusIndicator) => void;
  onRetry: (indicator: StatusIndicator) => Promise<unknown>;
  /** The panel unmounted while open, usually because its indicator no
   * longer has one (Try again answered) */
  onGone: (indicator: StatusIndicator) => void;
}) => {
  const [open, setOpen] = useState(false);
  // Read when the panel goes, so the cleanup sees the last committed state,
  // not the first
  const last = useRef({ open, indicator, onGone });
  useLayoutEffect(() => {
    last.current = { open, indicator, onGone };
  });
  useEffect(
    () => () => {
      const panel = last.current;
      if (panel.open) panel.onGone(panel.indicator);
    },
    []
  );
  // The panel names itself by its title, as the old kit's did
  const titleId = useId();
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) onPick(indicator);
        setOpen(next);
      }}
    >
      {tip === undefined ? (
        <Popover.Trigger render={trigger} />
      ) : (
        <RailTip tip={tip} trigger={<Popover.Trigger render={trigger} />} />
      )}
      <Popover.Portal>
        <Popover.Positioner side={side} align={align} sideOffset={sideOffset}>
          <Popover.Popup
            className="flex w-72 flex-col gap-lg"
            aria-labelledby={titleId}
          >
            <div className="flex flex-col gap-1">
              <Popover.Title id={titleId}>{indicator.name}</Popover.Title>
              <Popover.Description className="flex items-center gap-2xs type-label-md text-strong">
                <StatusDot variant={DOT[indicator.state]} />
                {stateWords(indicator)}
              </Popover.Description>
            </div>
            <StatusDetail
              indicator={indicator}
              onAction={(picked) => {
                setOpen(false);
                onAction(picked);
              }}
              onRetry={onRetry}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** Marks an indicator's button in the row and on the rail, which
 * `useFocusAfterPanel` looks up by it */
const INDICATOR_ATTR = "data-status";
export const indicatorMark = (id: IndicatorId) => ({ [INDICATOR_ATTR]: id });

/**
 * When an open panel unmounts because Try again was answered, focus falls to
 * the body with the panel's buttons. This moves it to that indicator's button,
 * whose name now says the new state. The panel's cleanup runs before the
 * row's effects, so the row's effect finds the plain button already committed
 * in the trigger's place. Focus that is anywhere but the body stays put.
 */
export const useFocusAfterPanel = <T extends HTMLElement>() => {
  const ref = useRef<T>(null);
  const gone = useRef<IndicatorId>(undefined);
  useEffect(() => {
    const id = gone.current;
    if (!id) return;
    gone.current = undefined;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    ref.current
      ?.querySelector<HTMLElement>(`[${INDICATOR_ATTR}="${id}"]`)
      ?.focus();
  });
  const handleGone = (indicator: StatusIndicator) => {
    gone.current = indicator.id;
  };
  return { ref, handleGone };
};
