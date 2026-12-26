import { Button } from "@solana/ui/button";
import { type ReactNode, useEffect } from "react";

import type { Text } from "@/entities/tutorial";
import { Kbd } from "@/shared/ds/kbd";
import { cn } from "@/shared/lib/utils";

import { ACTION, ACTION_FILL, ACTION_SIZE } from "./card-action";
import { nothingFocused } from "./keys";
import { usePhone } from "./phone";
import { HEADING, Prose, READ, TITLE } from "./Prose";

/** The wallet copy of `tutorial-runs`: Design alignment's of 6 Nov, verbatim */
export const INTRO_NOTE =
  "A devnet wallet is set up for you, and you get free test SOL for it before the first deploy. Your progress stays in this browser";

/** The loop every step runs, as the intro card names it */
export const HOW_IT_GOES =
  "I explain a piece, you pick an answer, I write the code, you build and run it";

export interface BaseIntroCardProps {
  name: string;
  /** The tutorial's cover, sized by the caller: the conversation passes it
   * 40 square, as phone Home shows it. It comes in from outside so this card
   * stays clear of the tutorial entity's entry, which loads the store */
  cover?: ReactNode;
  minutes: number;
  stepCount: number;
  /** The definition's promise line */
  promise: Text;
  /** The log line the finished program prints */
  log: string;
  onStart: () => void;
}

/**
 * The card a conversation tutorial opens on: what it builds, how it goes, and
 * "Start step 1". It is the live card before Start, so Enter starts too while
 * nothing else holds focus. It leaves the feed on Start; it has no record.
 * The connected feed keeps the editor read only while it shows
 * (`useLockedPreview`).
 */
const BaseIntroCard = ({
  name,
  cover,
  minutes,
  stepCount,
  promise,
  log,
  onStart,
}: BaseIntroCardProps) => {
  const { phone } = usePhone();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.defaultPrevented || !nothingFocused()) return;
      e.preventDefault();
      onStart();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onStart]);

  return (
    <section
      aria-labelledby="tutorial-intro-name"
      className="flex flex-col rounded-card border border-default bg-elevated p-xl"
    >
      <div className="flex items-center gap-md">
        {cover}
        <div className="min-w-0">
          <h2
            id="tutorial-intro-name"
            title={name}
            className={cn(TITLE, "truncate")}
          >
            {name}
          </h2>
          <p className="type-body-xs text-subtle tabular-nums">
            {minutes} min · {stepCount} steps
          </p>
        </div>
      </div>
      {/* 24 under the head, so the name and its meta read as the card's
          head and not as the first line of the text */}
      <p className={cn(READ, "mt-2xl")}>{INTRO_NOTE}</p>
      {/* A heading has 30 over it and 9 under, so it belongs to what it heads */}
      <h3 className={cn(HEADING, "mt-[30px]")}>What you&apos;ll build</h3>
      <p className={cn(READ, "mt-[9px]")}>
        <Prose text={promise} />
      </p>
      <p
        aria-label="What your program prints at the end"
        className="mt-[9px] rounded-control bg-emphasized px-md py-sm type-mono-code text-strong"
      >
        {log}
      </p>
      <h3 className={cn(HEADING, "mt-[30px]")}>How it goes</h3>
      <p className={cn(READ, "mt-[9px]")}>{HOW_IT_GOES}</p>
      {/* On the phone Start takes the composer's place, under the thumb
          (`BaseTutorialComposer`) */}
      {!phone && (
        <div className="mt-2xl">
          <Button
            size={ACTION_SIZE}
            variant={ACTION_FILL}
            className={ACTION}
            onClick={onStart}
          >
            Start step 1
            <Kbd aria-hidden="true" className="bg-glass text-on-primary">
              ↵
            </Kbd>
          </Button>
        </div>
      )}
    </section>
  );
};

export default BaseIntroCard;
