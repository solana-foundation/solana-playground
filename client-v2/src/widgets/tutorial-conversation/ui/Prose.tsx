import type { ReactNode } from "react";

import type { Text } from "@/entities/tutorial";
import { cn } from "@/shared/lib/utils";

import { usePhone } from "./phone";

/** A definition's text: its phone variant on the phone layout, else the desktop's */
export const textOf = (text: Text, phone: boolean): string => {
  if (typeof text === "string") return text;
  return phone ? text.phone : text.text;
};

/** How long something took, as the cards say it: "41 s", "2 min 5 s" */
export const formatTook = (ms: number): string => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const rest = seconds % 60;
  const minutes = `${Math.floor(seconds / 60)} min`;
  return rest ? `${minutes} ${rest} s` : minutes;
};

/** A run's own time, as the act record says it: "1.6 s" under ten seconds */
export const formatSeconds = (seconds: number): string =>
  seconds < 10
    ? `${Math.round(seconds * 10) / 10} s`
    : `${Math.round(seconds)} s`;

/** The code chip's ground: the sunken surface, with a 1 px ring inside */
export const CHIP = "bg-sunken inset-ring inset-ring-default";

/**
 * The chip's sizes, in whole pixels rather than a share of the text, so it is
 * the same in a 16 px line and in the quiz's 18: 22 tall by default, 23 for
 * the question (its capitals stand higher), 19 for a note on a 20 px line
 */
const CHIP_SIZE = {
  normal: "px-1 pt-[3px] pb-[3px] type-mono-sm [line-height:1rem]",
  large: "px-1 pt-[5px] pb-[2px] type-mono-sm [line-height:1rem]",
  small: "px-[3px] pt-px pb-[2px] type-mono-2xs [line-height:1rem]",
} as const;

/** A stop right after a chip, which stays on the chip's line */
const STOP = /^[.,;:!?)\]]+/;

/**
 * Inline Markdown as the definition writes it: `code` spans and nothing
 * else, so a line of copy can name `msg!` without the card parsing more
 * than the definition can hold.
 *
 * The chip is the prototype's at `f7d42bf2e`: an inline block on a darker
 * ground with a faint inset ring, monospace at weight 350 in the text's own
 * colour, so a word of code does not outshine the headings. A stop right
 * after it is glued to it in one unbreakable run, 2 px clear of the ring: an
 * inline block lets the line break after it, and ". It used" started the
 * next line with its period.
 */
export const Prose = ({
  text,
  className,
  chip = "normal",
  codeClassName,
}: {
  text: Text | string;
  className?: string;
  /** The code chip's size; the text around it keeps the caller's */
  chip?: keyof typeof CHIP_SIZE;
  /** Classes merged over the chip's own, last, so a caller's ground wins */
  codeClassName?: string;
}) => {
  const { phone } = usePhone();
  const parts = textOf(text, phone).split("`");
  const out: ReactNode[] = [];
  // How much of the text part at an index a chip before it took as its stop
  const taken = new Map<number, number>();
  parts.forEach((part, i) => {
    // Even parts are text, odd ones sat between backticks
    if (i % 2 === 0) {
      out.push(part.slice(taken.get(i) ?? 0));
      return;
    }
    const stop = parts[i + 1]?.match(STOP)?.[0] ?? "";
    const code = (
      <code
        key={i}
        className={cn(
          "inline-block rounded-item whitespace-nowrap text-current",
          CHIP,
          CHIP_SIZE[chip],
          stop && "mr-[2px]",
          codeClassName
        )}
      >
        {part}
      </code>
    );
    if (!stop) {
      out.push(code);
      return;
    }
    out.push(
      <span key={`${i}-stop`} className="whitespace-nowrap">
        {code}
        {stop}
      </span>
    );
    taken.set(i + 1, stop.length);
  });
  return <span className={className}>{out}</span>;
};

/**
 * The design system's small reading text (`body/sm`): the assistant's lines
 * are a passage read through, a step under the 16 px of the 31 Oct reading
 * scale (the designer, 3 Dec)
 */
export const READ = "type-body-sm text-strong";

/** A card's heading */
export const HEADING = "type-heading-lg text-strong";

/** A step's heading and the intro's title */
export const TITLE = "type-heading-xl text-strong";

/** Code written out in a card, as a listing */
export const LISTING = "type-mono-code";

/** The win and finish headlines: the design system's success moment */
export const HEADLINE = "type-display-sm text-strong";

/** A headline or a step's heading carries no full stop, whatever the definition wrote */
export const noStop = (text: Text, phone: boolean): string =>
  textOf(text, phone).replace(/(?<!\.)\.$/, "");
