/* eslint-disable unicorn/no-null -- the live step is null before Start, as the conversation hands it */
import { RiArrowLeftLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Toggle } from "@solana/ui/toggle";
import { ToggleGroup } from "@solana/ui/toggle-group";
import { useState } from "react";

import { PHONE_PANE_TAB, PhoneBar } from "@/shared/ds/phone-bar";

import type { TutorialSpace } from "../model/telemetry";
import type { PhoneStep } from "./BaseStepsSheet";
import BaseStepsSheet from "./BaseStepsSheet";
import StartOverDialog from "./StartOverDialog";

export type { PhoneStep } from "./BaseStepsSheet";

/** What moved the space from the header: its toggle, or a step picked in the sheet */
export type HeadSpaceSource = "toggle" | "step";

export interface BaseTutorialPhoneHeadProps {
  /** The tutorial's name */
  name: string;
  steps: readonly PhoneStep[];
  /** The live step's index, null before Start */
  live: number | null;
  started: boolean;
  /** Every step passed */
  finished: boolean;
  /** The tutorial's estimate, before Start */
  minutes: number;
  /** The space in view */
  space: TutorialSpace;
  /** The assistant wrote since Code was last in view */
  dot: boolean;
  /** Steps passed so far, for the sheet and Start over's question */
  passed: number;
  /** Back to the Tutorials page, progress kept */
  onBack: () => void;
  onSpace: (space: TutorialSpace, via: HeadSpaceSource) => void;
  /** Brings a reached step's heading into view in the feed */
  onJump: (index: number) => void;
  /** Clears the tutorial's progress; absent, the sheet has no "Start over…" */
  onStartOver?: () => Promise<void>;
  /**
   * The steps sheet, open or not. Held by the caller: the assistant's
   * open_menu opens it on a phone, where the frame's navigation is not drawn
   */
  sheetOpen: boolean;
  onSheetOpenChange: (open: boolean) => void;
}

/** Line 2 under the name: the size before Start, the step, or the finish */
const whereOf = ({
  steps,
  live,
  started,
  finished,
  minutes,
}: Pick<
  BaseTutorialPhoneHeadProps,
  "steps" | "live" | "started" | "finished" | "minutes"
>) => {
  const count = steps.length;
  // Not loaded yet: a tutorial always has steps, so "0 steps · 0 min" would
  // read as real
  if (count === 0) return "";
  if (!started || live === null) return `${count} steps · ${minutes} min`;
  if (finished) return `Done · ${count} of ${count}`;
  return `Step ${live + 1} of ${count} · ${steps[live]?.short ?? ""}`;
};

/** How many segments are lit: none before Start, all once done, else up to the live one */
const litOf = ({
  live,
  finished,
  count,
}: {
  live: number | null;
  finished: boolean;
  count: number;
}) => {
  if (live === null) return 0;
  return finished ? count : live + 1;
};

/**
 * The phone's tutorial header: the shared phone bar (`PhoneBar`, 60 px, one
 * muted hairline) with back to the tutorials, the name over where the learner
 * is as one button that opens the steps, and the outlined Chat | Code control
 * the project workspace shows, with Code's dot. Under it, once started, the
 * step track, drawn as the design system's Progress is. It draws the steps
 * sheet its caller opens, and owns Start over's question.
 */
const BaseTutorialPhoneHead = ({
  name,
  steps,
  live,
  started,
  finished,
  minutes,
  space,
  dot,
  passed,
  onBack,
  onSpace,
  onJump,
  onStartOver,
  sheetOpen: sheet,
  onSheetOpenChange: setSheet,
}: BaseTutorialPhoneHeadProps) => {
  const [startOver, setStartOver] = useState(false);
  const where = whereOf({ steps, live, started, finished, minutes });
  const lit = litOf({
    live: started ? live : null,
    finished,
    count: steps.length,
  });

  return (
    <header data-ds className="shrink-0">
      <PhoneBar>
        <Button
          variant="ghost"
          size="xs"
          icon={<RiArrowLeftLine />}
          aria-label="Back to tutorials"
          // 28 px to the eye, 48 to the finger; the left margin puts the arrow
          // where the other pages' menu icon sits. `relative` holds the hit area
          // to the button: without it the area covers the whole bar
          className="relative mr-1 ml-1.5 shrink-0 before:absolute before:-inset-2"
          onClick={() => {
            setSheet(false);
            setStartOver(false);
            onBack();
          }}
        />
        <button
          type="button"
          onClick={() => setSheet(true)}
          aria-label={
            where
              ? `${name}, ${where}. Show the steps`
              : `${name}. Show the steps`
          }
          className="flex h-11 min-w-0 flex-1 flex-col items-start justify-center rounded-control-sm px-1.5 text-left outline-none focus-visible:focus-ring-inset active:bg-emphasized-hover"
        >
          <span className="max-w-full truncate type-body-sm text-strong">
            {name}
          </span>
          <span className="max-w-full truncate type-body-xs text-subtle">
            {where}
          </span>
        </button>
        <ToggleGroup
          data-ds
          track="outlined"
          size="sm"
          aria-label="Show"
          className="shrink-0"
          value={[space]}
          onValueChange={([next]) => {
            if (next === "chat" || next === "code") onSpace(next, "toggle");
          }}
        >
          <Toggle value="chat" className={PHONE_PANE_TAB}>
            Chat
          </Toggle>
          <Toggle
            value="code"
            className={PHONE_PANE_TAB}
            aria-label={dot ? "Code, new lines written" : undefined}
          >
            Code
            {dot && (
              <span
                aria-hidden
                data-dot
                className="absolute top-1 right-1 size-1.5 animate-pulse-dot rounded-full bg-primary [animation-iteration-count:2]"
              />
            )}
          </Toggle>
        </ToggleGroup>
      </PhoneBar>
      {started && (
        <span
          aria-hidden
          className="grid gap-0.5 px-lg pt-md pb-md"
          style={{
            gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`,
          }}
        >
          {steps.map((step, index) => (
            <span
              key={step.id}
              data-segment
              data-lit={index < lit}
              className="relative block h-1 w-full overflow-hidden rounded-full bg-track"
            >
              <span
                style={{
                  clipPath:
                    index < lit ? "inset(0 0 0 0)" : "inset(0 100% 0 0)",
                }}
                className="absolute inset-0 bg-primary transition-[clip-path] duration-[620ms] ease-(--easing-out) motion-reduce:transition-none"
              />
            </span>
          ))}
        </span>
      )}
      <BaseStepsSheet
        open={sheet}
        onOpenChange={setSheet}
        name={name}
        steps={steps}
        passed={passed}
        started={started}
        onPick={(index) => {
          onSpace("chat", "step");
          onJump(index);
          setSheet(false);
        }}
        onStartOver={
          onStartOver
            ? () => {
                setSheet(false);
                setStartOver(true);
              }
            : undefined
        }
      />
      {onStartOver && (
        <StartOverDialog
          open={startOver}
          onOpenChange={setStartOver}
          name={name}
          passed={passed}
          onConfirm={onStartOver}
        />
      )}
    </header>
  );
};

export default BaseTutorialPhoneHead;
