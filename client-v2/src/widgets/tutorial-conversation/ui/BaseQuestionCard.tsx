/* eslint-disable unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94 */
import {
  RiArrowRightSLine,
  RiCheckLine,
  RiCloseLine,
  RiEditFill,
  RiEditLine,
  RiLightbulbFill,
  RiLightbulbLine,
  RiSkipForwardFill,
  RiSkipForwardLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { useEffect, useId, useRef, useState } from "react";

import type { Ask } from "@/entities/tutorial";
import type { AskOutcome } from "@/features/tutorial-conversation";
import { cn } from "@/shared/lib/utils";

import { QUESTION_BUTTONS } from "../model/card-labels";
import { typing } from "./keys";
import { usePhone } from "./phone";
import { HEADING, LISTING, Prose } from "./Prose";

const EditIcon = icon(RiEditLine, RiEditFill);
const LightbulbIcon = icon(RiLightbulbLine, RiLightbulbFill);
const SkipForwardIcon = icon(RiSkipForwardLine, RiSkipForwardFill);

/** How long a right pick shows green before the card folds to its record */
export const RIGHT_HOLD_MS = 500;

/** How a resolved question's record ends, after its right option */
export const QUALIFIER: Record<AskOutcome, (attempts: number) => string> = {
  first_try: () => "first try",
  retry: (attempts) => (attempts === 2 ? "2nd try" : "3rd try"),
  typed: () => "typed by you",
  skipped: () => "skipped",
  call_panel: () => "skipped, called from the Call panel",
};

/**
 * Whether the learner gave the answer (a green check on the record) or the
 * question was passed by (a skip mark): a skip was not got right
 */
const ANSWERED: Record<AskOutcome, boolean> = {
  first_try: true,
  retry: true,
  typed: true,
  skipped: false,
  call_panel: false,
};

const ROWS = [0, 1, 2] as const;

type RowState = "right" | "wrong" | "left";

const rowState = (right: boolean, wrong: boolean): RowState => {
  if (right) return "right";
  if (wrong) return "wrong";
  return "left";
};

/**
 * An option as its row shows it. `line` keeps a code option on one line, for
 * the record, whose row truncates it; `ruled` draws a ruled-out option in one
 * grey, so the reason under it reads first.
 */
const OptionText = ({
  ask,
  i,
  line = false,
  ruled = false,
}: {
  ask: Ask;
  i: number;
  line?: boolean;
  ruled?: boolean;
}) => {
  // One colour for code, as Practicum sets its options: syntax colours
  // picked out some answers over others and read as hints
  const tone = ruled ? "text-subtle" : "text-strong";
  if (ask.code) {
    return (
      <code
        className={cn(
          LISTING,
          line ? "whitespace-pre" : "block whitespace-pre-wrap break-words",
          tone
        )}
      >
        {ask.options[i]}
      </code>
    );
  }
  return (
    <span className={cn("type-body-md", tone)}>
      <Prose text={ask.options[i]} />
    </span>
  );
};

export interface BaseQuestionRecordProps {
  ask: Ask;
  /** "Q1" for the tutorial's first question, "Fix" for a fix question */
  label: string;
  outcome: AskOutcome;
  attempts: number;
  /** The options picked wrong before it resolved */
  wrong: readonly number[];
}

/**
 * A resolved question: one line, the answer it ended on and how. A click
 * opens the question and its three rows in their final states, with the
 * reasons.
 */
export const BaseQuestionRecord = ({
  ask,
  label,
  outcome,
  attempts,
  wrong,
}: BaseQuestionRecordProps) => {
  const [open, setOpen] = useState(false);
  const answered = ANSWERED[outcome];
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group/rec flex min-h-control-md w-full items-center gap-xs rounded-control border border-default bg-elevated px-md py-2xs text-start type-body-xs hover:border-default-hover"
      >
        <span className="shrink-0 type-body-xs-strong tabular-nums text-subtle">
          {label}
        </span>
        {answered ? (
          <RiCheckLine
            className="size-3.5 shrink-0 text-success"
            aria-hidden="true"
          />
        ) : (
          <SkipForwardIcon
            className="size-3.5 shrink-0 text-subtle"
            aria-hidden="true"
          />
        )}
        <span className="min-w-0 truncate">
          <OptionText ask={ask} i={ask.answer} line />
        </span>
        <span className="shrink-0 text-subtle">
          · {QUALIFIER[outcome](attempts)}
        </span>
        <RiArrowRightSLine
          aria-hidden="true"
          className={cn(
            "ms-auto size-3.5 shrink-0 text-subtle transition-transform duration-150 group-hover/rec:text-strong motion-reduce:transition-none",
            open && "rotate-90"
          )}
        />
      </button>
      {open && (
        <div className="mt-xs flex flex-col gap-2xs">
          <p className="px-0.5 type-body-xs text-subtle">
            <Prose text={ask.question} />
          </p>
          {ROWS.map((i) => {
            const right = i === ask.answer;
            const ruled = wrong.includes(i);
            return (
              <div
                key={i}
                data-state={rowState(right, ruled)}
                className={cn(
                  "flex min-h-control-lg items-start gap-md rounded-control border px-md py-xs",
                  right && "border-success bg-success-muted",
                  ruled && "border-danger bg-danger-muted",
                  !right && !ruled && "border-default"
                )}
              >
                <span className="mt-px grid size-6 shrink-0 place-items-center rounded-item bg-emphasized type-body-xs-strong tabular-nums text-subtle">
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <OptionText ask={ask} i={i} ruled={ruled} />
                  {ask.why[i] && (
                    <span className="mt-1 block type-body-xs text-subtle">
                      <Prose text={ask.why[i] ?? ""} />
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

/**
 * An open question that is not the card that acts: its words only, so no
 * button on it competes with the live card's.
 */
export const BaseQuestionWaiting = ({
  ask,
  label,
}: {
  ask: Ask;
  label: string;
}) => (
  <p className="flex min-h-control-md items-center gap-xs rounded-control border border-default px-md py-2xs type-body-xs text-subtle">
    <span className="shrink-0 type-body-xs-strong tabular-nums text-subtle">
      {label}
    </span>
    <span className="min-w-0 truncate">
      <Prose text={ask.question} />
    </span>
  </p>
);

/** An open dialog or menu, which owns the keyboard and the focus */
const OVERLAY = "[role='dialog'], [role='alertdialog'], [role='menu']";

/**
 * Whether a key press is the live question's to take. A field keeps its
 * typing; a chord (⌘S saves), a held key's repeat, an IME composition and a
 * press something else already handled stay out; and an open dialog or menu
 * owns the keyboard, so S there never skips the question behind it. The
 * caller also requires the focus on the card or on nothing (WCAG 2.1.4: a
 * one-letter shortcut is active only on focus), which the card takes as it
 * arrives.
 */
const ownsKey = (e: KeyboardEvent) =>
  !typing(e.target) &&
  !e.metaKey &&
  !e.ctrlKey &&
  !e.altKey &&
  !e.repeat &&
  !e.isComposing &&
  !e.defaultPrevented &&
  !document.querySelector(OVERLAY);

export interface BaseQuestionCardProps {
  ask: Ask;
  /** The options picked wrong so far, in order */
  wrong: readonly number[];
  /** The hint was given: its button goes, the hint stays in the feed */
  hinted: boolean;
  /** Another act runs: the options wait */
  disabled: boolean;
  onPick: (option: number) => void;
  onHint: () => void;
  onSkip: () => void;
  /**
   * Put the caret where the answer lands; only for a question that writes.
   * Absent on the phone, which leaves typing code to the desktop
   */
  onTypeIt?: () => void;
}

/**
 * The live question: three rows to pick from. A right pick turns green and
 * holds for `RIGHT_HOLD_MS` before it is sent, so the card folds into its
 * record as the assistant writes. A wrong pick is sent at once: it turns
 * red, shakes, says "Not quite." and why, and the focus moves to the next
 * row still to pick; after two wrong, the last row is outlined. Keys work
 * while the focus is on the card or on nothing (`ownsKey`): 1 to 3 pick, ↑
 * and ↓ move, H hints, S skips.
 */
const BaseQuestionCard = ({
  ask,
  wrong,
  hinted,
  disabled,
  onPick,
  onHint,
  onSkip,
  onTypeIt,
}: BaseQuestionCardProps) => {
  const { phone } = usePhone();
  const titleId = useId();
  const reasonId = useId();
  const box = useRef<HTMLElement>(null);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const [right, setRight] = useState<number | null>(null);
  const [shake, setShake] = useState<{ i: number; n: number } | null>(null);

  const left = ROWS.filter((i) => !wrong.includes(i));
  const lastOne = wrong.length === 2 ? left[0] : null;

  // It takes the focus as it arrives, so the keys work at once, without
  // scrolling the feed; a learner typing in the composer keeps their field.
  // Nor does it take the focus out of an open dialog, menu or popover (the
  // workspace's file tree): those close when the focus leaves them
  useEffect(() => {
    const card = box.current;
    const active = document.activeElement;
    if (!card || typing(active)) return;
    const overlay = active?.closest(OVERLAY);
    if (overlay && !overlay.contains(card)) return;
    card.focus({ preventScroll: true });
  }, []);

  // The right pick's hold, cancelled if the card goes before it ends. The
  // green is let go once sent: a pick the engine refused (an act started
  // meanwhile) leaves the rows pickable rather than one green row stuck
  useEffect(() => {
    if (right === null) return;
    const t = window.setTimeout(() => {
      onPick(right);
      setRight(null);
    }, RIGHT_HOLD_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one send per right pick
  }, [right]);

  /** Focus on the card, or on nothing in particular */
  const inside = (el: Element | null) =>
    !el || el === document.body || !!box.current?.contains(el);

  const pick = (i: number) => {
    if (disabled || right !== null || wrong.includes(i)) return;
    if (i === ask.answer) {
      setRight(i);
      return;
    }
    onPick(i);
    setShake({ i, n: (shake?.n ?? 0) + 1 });
    const next =
      ROWS.find((k) => k > i && !wrong.includes(k)) ??
      ROWS.find((k) => k !== i && !wrong.includes(k));
    // Only while the learner is still here: a click on "Type it myself" in
    // the same frame keeps the editor
    if (next !== undefined) {
      requestAnimationFrame(() => {
        if (!inside(document.activeElement)) return;
        rows.current[next]?.focus();
      });
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!ownsKey(e) || !inside(document.activeElement)) return;
      const n = ["1", "2", "3"].indexOf(e.key);
      if (n !== -1) {
        e.preventDefault();
        pick(n);
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        onSkip();
      } else if (key === "h") {
        e.preventDefault();
        if (!hinted) onHint();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const at = rows.current.findIndex((r) => r === document.activeElement);
        const down = e.key === "ArrowDown";
        // From no row, ↓ lands on the first and ↑ on the last
        let from = at;
        if (at === -1) from = down ? -1 : ROWS.length;
        const to = down
          ? ROWS.find((k) => k > from)
          : [...ROWS].reverse().find((k) => k < from);
        if (to !== undefined) {
          e.preventDefault();
          rows.current[to]?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const lastWrong = wrong.at(-1);

  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-labelledby={titleId}
      // The fill and the shadow mark the one card that waits on the learner.
      // As Practicum's quiz, it steps out past the text column to 8 px from
      // the panel's edges, 40 under the text before it
      className="-mx-md mt-[25px] rounded-card bg-emphasized p-xl pb-[19px] shadow-elevation-2 outline-none"
    >
      {/* The quiz question, 18/26: what you answer reads as the card's own
          title, a step over the 16 px text before it */}
      <h3 id={titleId} className={cn(HEADING, "mb-md [line-height:1.625rem]")}>
        <Prose text={ask.question} chip="large" />
      </h3>
      <div
        role="group"
        aria-labelledby={titleId}
        className={cn(
          "flex flex-col gap-xs",
          disabled && "pointer-events-none opacity-50"
        )}
      >
        {ROWS.map((i) => {
          const ruled = wrong.includes(i);
          const isRight = right === i;
          return (
            <button
              key={i}
              ref={(el) => {
                rows.current[i] = el;
              }}
              type="button"
              aria-disabled={ruled || disabled || undefined}
              aria-describedby={ruled ? `${reasonId}-${i}` : undefined}
              data-state={rowState(isRight, ruled)}
              data-shake={shake?.i === i ? shake.n : undefined}
              onClick={() => pick(i)}
              className={cn(
                "group/opt flex w-full items-start gap-md rounded-control border py-md ps-3.5 pe-lg text-start outline-none transition-colors active:translate-y-px motion-reduce:transition-none",
                phone ? "min-h-12" : "min-h-11",
                isRight && "border-success bg-success-muted",
                ruled && "cursor-default border-danger bg-danger-muted",
                !isRight &&
                  !ruled &&
                  "border-default hover:border-default-hover hover:bg-elevated-hover focus-visible:border-default-hover focus-visible:bg-elevated-hover focus-visible:focus-ring-inset",
                lastOne === i &&
                  !isRight &&
                  "border-default-selected bg-emphasized",
                shake?.i === i && "pg-shake"
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "grid h-6 w-[1.125rem] shrink-0 place-items-center rounded-item"
                )}
              >
                {isRight && (
                  <span className="grid size-[1.125rem] animate-pop place-items-center rounded-item bg-success-strong text-on-success">
                    <RiCheckLine className="size-icon-xs" />
                  </span>
                )}
                {ruled && (
                  <span className="grid size-[1.125rem] place-items-center rounded-item bg-danger-subtle text-danger">
                    <RiCloseLine className="size-icon-xs" />
                  </span>
                )}
                {!isRight && !ruled && (
                  <span className="size-4 rounded-full border-[1.5px] border-content-subtle transition-colors group-hover/opt:border-content-strong group-focus-visible/opt:border-content-strong" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block">
                  <OptionText ask={ask} i={i} ruled={ruled} />
                </span>
                {ruled && ask.why[i] && (
                  <span
                    id={`${reasonId}-${i}`}
                    className="mt-xs block type-body-xs text-strong duration-150 animate-in fade-in slide-in-from-top-1 motion-reduce:animate-none"
                  >
                    <span className="type-body-xs-strong text-strong">
                      Not quite.
                    </span>{" "}
                    <Prose text={ask.why[i] ?? ""} chip="small" />
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <p aria-live="polite" className="sr-only">
        {lastWrong !== undefined
          ? `Not quite. ${ask.why[lastWrong] ?? ""}`.trim()
          : ""}
      </p>
      <div className="-mx-sm mt-xl flex items-center gap-1">
        {ask.writes && onTypeIt && (
          <Button
            variant="ghost"
            size="sm"
            startIcon={<EditIcon />}
            className="text-subtle"
            onClick={onTypeIt}
          >
            {QUESTION_BUTTONS.typeIt}
          </Button>
        )}
        {!hinted && (
          <Button
            variant="ghost"
            size="sm"
            startIcon={<LightbulbIcon />}
            className={cn(
              "ms-auto text-subtle hover:text-strong",
              phone && "h-11"
            )}
            onClick={onHint}
          >
            {QUESTION_BUTTONS.hint}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "text-subtle hover:text-strong",
            hinted && "ms-auto",
            phone && "h-11"
          )}
          onClick={onSkip}
        >
          {QUESTION_BUTTONS.skip}
        </Button>
      </div>
    </section>
  );
};

export default BaseQuestionCard;
