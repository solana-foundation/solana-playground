import { Button } from "@solana/ui/button";
import type { FC, ReactNode } from "react";

import {
  ConsoleDrawer,
  ConsoleDrawerActions,
  ConsoleDrawerBar,
  ConsoleDrawerContent,
  ConsoleDrawerStatus,
} from "@/shared/ds/console-drawer";
import { CopyButton } from "@/shared/ds/copy-button";
import { Kbd } from "@/shared/ds/kbd";
import { StatusDot } from "@/shared/ds/status-dot";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type { RunKind } from "../state/stage";
import type { ConsoleStatus } from "./status";

/** The status line's colour: a failure and a warning say so in their tone */
const STATUS_TEXT: Partial<Record<ConsoleStatus["tone"], string>> = {
  error: "text-danger",
  warning: "text-warning",
};

/** The well's id. The Terminal button's `aria-controls` names it, and the
 * drawer's unit tests find the body by it; no e2e does. */
export const CONSOLE_BODY_ID = "flow-console-drawer-body";

interface BaseConsoleDrawerProps {
  open: boolean;
  /** The state the drawer asks for, which may be the one it is in */
  onOpenChange: (open: boolean) => void;
  onClear: () => void;
  /** The run Stop names and the handler that stops it, or `null` for no
   * Stop; `runToStop` decides which run gets one (a build, never a deploy
   * alone) */
  stop: { run: RunKind; onStop: () => void } | null;
  status: ConsoleStatus;
  /** How far a long command (a deploy's buffer writes) has got, 0 to 100; 0 draws no bar */
  progress?: number;
  /** The toggle's key: "⌘J" on a Mac, "Ctrl+J" elsewhere; none on a touch layout */
  shortcut?: string;
  /**
   * A tutorial's bar: the dot and its line only, no "Terminal" label, as
   * the prototype draws it
   */
  bare?: boolean;
  /** A line over the terminal before anything has run */
  empty?: string | null;
  /** The terminal's text for Copy, read when the console opens and as a run moves */
  log: string;
  /** The deploying wallet, at the strip's end before the console's own
   * controls; hidden on a phone, where the strip has no room for it */
  wallet?: ReactNode;
  children?: ReactNode;
}

/**
 * The console under the stage, drawn from the design system's drawer. Its
 * strip is on the Solana design system (`data-ds`); the well round the
 * terminal stays outside the scope, so the DS's text rules never reach the
 * terminal, and keeps the terminal's surface, which F4's `CODE_COLORS`
 * switch owns. The
 * layout shell owns its height (folded, it is `BOTTOM_BAR_PX` tall: the
 * strip alone) and the shortcut, so the drawer's own hotkey is off and the
 * well fills whatever height the panel has. The bar's `h-bar` is the design
 * system's `--layout-bar` and must equal `BOTTOM_BAR_PX`, or the folded panel
 * cuts the bar or leaves a gap under it.
 */
const BaseConsoleDrawer: FC<BaseConsoleDrawerProps> = ({
  open,
  onOpenChange,
  onClear,
  stop,
  status,
  progress = 0,
  shortcut,
  bare = false,
  // eslint-disable-next-line unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
  empty = null,
  log,
  wallet,
  children,
}) => (
  <ConsoleDrawer
    open={open}
    onOpenChange={onOpenChange}
    hotkey={false}
    contentId={CONSOLE_BODY_ID}
    // On a phone the open console is a sheet (`BasePhonePager`): its bar
    // rides on top as the sheet's head, under a grabber, both on the well's
    // surface, which the root draws for them
    className="h-full bg-surface max-md:flex-col max-md:data-[state=open]:bg-surface-well"
  >
    {open && (
      <div
        data-ds
        aria-hidden
        className="flex shrink-0 justify-center pt-xs md:hidden"
      >
        <span className="h-1 w-9 rounded-full bg-border-default" />
      </div>
    )}
    <ConsoleDrawerBar
      data-ds
      triggerLabel="Terminal"
      // A finger's 44 px on a phone, the bar and every control on it, with
      // 20 px glyphs and 14 px words; the chevron is the drawer's own, so it
      // is sized from here. Open, the bar is the sheet's head: one surface
      // with the log under it, a hairline between them, and 12 px more under
      // its row so the words sit as far from the hairline as from the edge.
      // The words step up to 14 px on a phone on their own (type-body-xs)
      className="relative shrink-0 max-md:h-11 max-md:px-md max-md:[&_[data-slot=console-drawer-trigger]]:size-11 max-md:[&_[data-slot=console-drawer-trigger]_svg]:size-icon-md max-md:group-data-[state=open]/console-drawer:h-14 max-md:group-data-[state=open]/console-drawer:border-t-0 max-md:group-data-[state=open]/console-drawer:border-b max-md:group-data-[state=open]/console-drawer:bg-transparent max-md:group-data-[state=open]/console-drawer:pb-md"
    >
      {progress > 0 && (
        <div
          role="progressbar"
          aria-label="Progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
          className="pointer-events-none absolute inset-x-0 top-0 h-0.5"
        >
          <div
            className="h-full bg-brand [transition:width_var(--motion-value-in)]"
            style={{ width: `${Math.min(progress, 100)}%` }}
          />
        </div>
      )}
      <ConsoleDrawerStatus>
        <StatusDot variant={status.tone} />
        {!bare && (
          <span data-console-label className="type-body-xs-strong text-strong">
            Terminal
          </span>
        )}
        {status.text && (
          <span
            data-console-status
            className={`truncate ${STATUS_TEXT[status.tone] ?? ""}`}
          >
            {status.text}
          </span>
        )}
      </ConsoleDrawerStatus>
      <ConsoleDrawerActions className="gap-2 max-md:gap-0">
        {wallet && <div className="max-md:hidden">{wallet}</div>}
        {/* No keyboard on a phone to press it with */}
        {shortcut && (
          <Kbd aria-hidden className="max-md:hidden">
            {shortcut}
          </Kbd>
        )}
        {/* Spec 08: the full log comes with a Copy */}
        {open && log && (
          <CopyButton
            value={log}
            label="Copy log"
            className="h-6 max-md:min-h-11 max-md:min-w-11 max-md:[&_svg]:size-icon-md"
            onError={reportButtonFailure("copy the log")}
          />
        )}
        {/* Spec 13: while a build runs, Clear is off with Stop
            beside it; on a phone Stop takes Clear's place, a fingertip
            wide. Stop shows folded too: the strip is all a folded console
            shows. */}
        {open && (
          <Button
            variant="ghost"
            size="xs"
            disabled={!!stop}
            className={
              stop ? "h-6 max-md:hidden" : "h-6 max-md:min-h-11 max-md:min-w-11"
            }
            onClick={onClear}
          >
            Clear
          </Button>
        )}
        {stop && (
          <Button
            variant="ghost"
            size="xs"
            aria-label={`Stop ${stop.run}`}
            className="h-6 max-md:min-h-11 max-md:min-w-11"
            onClick={stop.onStop}
          >
            Stop
          </Button>
        )}
      </ConsoleDrawerActions>
    </ConsoleDrawerBar>
    {/* The panel sets the height on every width: `h-auto` undoes the
        drawer's own fixed well, and the `max-md` override undoes its phone
        height (45dvh), which would otherwise outrank `h-auto` there. */}
    <ConsoleDrawerContent className="flex h-auto min-h-0 flex-1 flex-col overflow-hidden max-md:data-[state=open]:h-auto">
      {/* The terminal's own root has no height. One grid cell the well's
          size stretches it, whatever element it is, so xterm's fit sees a
          real size and counts the right rows. The column is `minmax(0,1fr)`
          too: an `auto` one is never narrower than the terminal's own width,
          so the terminal outgrows a narrowing stage and fit, which takes the
          scrollbar off that width, gets there one scrollbar per pass. */}
      {empty && (
        <p data-ds className="shrink-0 px-lg pt-md type-mono-code text-subtle">
          {empty}
        </p>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
        {children}
      </div>
    </ConsoleDrawerContent>
  </ConsoleDrawer>
);

export default BaseConsoleDrawer;
