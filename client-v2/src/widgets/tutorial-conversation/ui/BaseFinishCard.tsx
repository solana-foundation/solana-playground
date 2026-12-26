import { RiArrowRightLine, RiCheckLine } from "@remixicon/react";
import { Badge } from "@solana/ui/badge";
import { Button } from "@solana/ui/button";
import { Collapsible } from "@solana/ui/collapsible";

import type { Text } from "@/entities/tutorial";
import type { LandedCall } from "@/features/tutorial-conversation";
import { CopyButton } from "@/shared/ds/copy-button";
import { cn } from "@/shared/lib/utils";

import { BaseDrawnCheck } from "./BaseDrawnCheck";
import BaseReceipt, { receiptText } from "./BaseReceipt";
import {
  ACTION,
  ACTION_FILL,
  ACTION_SIZE,
  ACTION_SOFT,
  PHONE_CTA,
} from "./card-action";
import { usePhone } from "./phone";
import { formatTook, HEADLINE, noStop, Prose, READ } from "./Prose";

/** The finish card's tag, its "Step n done": the whole tutorial is a win */
export const FINISH_TAG = "Tutorial complete";

/** The finish card's meta line, the wallet copy of `tutorial-runs` */
export const finishMeta = (steps: number, seconds: number) =>
  `${steps} steps · ${formatTook(
    seconds * 1000
  )} · devnet only, nothing real spent`;

export interface BaseFinishCardProps {
  headline: Text;
  line: Text;
  /** The definition's "What you learned" */
  learned: readonly string[];
  steps: number;
  /** Whole seconds from Start to the finish */
  seconds: number;
  /** The last landed call, whose receipt "Transaction details" holds, or null */
  receipt: LandedCall | null;
  /** The next tutorial's name, or null when the definition names none */
  next: string | null;
  onNext: () => void;
  onAllTutorials: () => void;
  /** Copy receipt was pressed */
  onCopyReceipt: () => void;
  onCopyError: (error: unknown) => void;
}

/**
 * The card a tutorial ends on, marked as a win like a step's (a drawn check
 * and "Tutorial complete"), proof first: the headline and line, the last
 * call's receipt folded under "Transaction details" with Copy receipt on its
 * row, "What you learned", the meta line, and "Next: <tutorial>" with "All
 * tutorials". No stat pills and no "See summary" (Almaz, 3.14 and 3.15).
 * Without a landed call, or with one that left nothing to show (no
 * signature, line or receipt field), there is no "Transaction details".
 */
const BaseFinishCard = ({
  headline,
  line,
  learned,
  steps,
  seconds,
  receipt,
  next,
  onNext,
  onAllTutorials,
  onCopyReceipt,
  onCopyError,
}: BaseFinishCardProps) => {
  const { phone } = usePhone();
  return (
    <section
      aria-label="Finished"
      className="flex items-start gap-md rounded-overlay border border-default bg-elevated p-xl"
    >
      <BaseDrawnCheck draw />
      {/* One column beside the check, as on the win card, so every part of
        the card starts where the headline does */}
      <div className="flex min-w-0 flex-1 flex-col gap-lg">
        <div className="flex flex-col gap-2xs">
          <Badge className="w-fit">{FINISH_TAG}</Badge>
          <h2 className={HEADLINE}>
            <Prose text={noStop(headline, phone)} />
          </h2>
          <p className={READ}>
            <Prose text={line} />
          </p>
        </div>

        {receipt && receiptText(receipt) && (
          <Collapsible.Root className="gap-xs rounded-control border border-default bg-sunken px-md py-xs">
            <div className="flex items-center gap-xs">
              {/* The design system's disclosure: its chevron after the label */}
              <Collapsible.Trigger className="type-label-sm-strong">
                Transaction details
              </Collapsible.Trigger>
              <CopyButton
                value={receiptText(receipt)}
                label="Copy receipt"
                onClickCapture={onCopyReceipt}
                onError={onCopyError}
                className="ms-auto"
              />
            </div>
            <Collapsible.Panel>
              <BaseReceipt call={receipt} onCopyError={onCopyError} />
            </Collapsible.Panel>
          </Collapsible.Root>
        )}

        {learned.length > 0 && (
          <div className="flex flex-col gap-xs">
            <h3 className="type-label-sm text-subtle">What you learned</h3>
            <ul className="flex flex-col gap-2xs">
              {learned.map((item) => (
                <li
                  key={item}
                  className="flex items-start gap-xs type-control-md text-strong"
                >
                  <RiCheckLine
                    aria-hidden="true"
                    className="mt-0.5 size-3.5 shrink-0 text-success"
                  />
                  {item}
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="type-body-xs text-subtle tabular-nums">
          {finishMeta(steps, seconds)}
        </p>

        <div className="flex flex-wrap items-center gap-2xs">
          {next && (
            <Button
              size={ACTION_SIZE}
              variant={ACTION_FILL}
              className={cn(ACTION, PHONE_CTA)}
              onClick={onNext}
              endIcon={<RiArrowRightLine aria-hidden="true" />}
            >
              Next: {next}
            </Button>
          )}
          <Button
            size={ACTION_SIZE}
            variant={ACTION_SOFT}
            className={cn(ACTION, PHONE_CTA)}
            onClick={onAllTutorials}
          >
            All tutorials
          </Button>
        </div>
      </div>
    </section>
  );
};

export default BaseFinishCard;

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  describe("widgets/tutorial-conversation/ui/BaseFinishCard", () => {
    it("says the meta line in the wallet copy's words", () => {
      expect(finishMeta(4, 45)).toBe(
        "4 steps · 45 s · devnet only, nothing real spent"
      );
      expect(finishMeta(4, 252)).toBe(
        "4 steps · 4 min 12 s · devnet only, nothing real spent"
      );
    });
  });
}
