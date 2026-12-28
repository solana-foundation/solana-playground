import { cn } from "@/shared/lib/utils";

import { Prose } from "./Prose";

export interface BaseYouPillProps {
  text: string;
  /** A code pick reads as code */
  code: boolean;
}

/**
 * The learner's turn: a click that spoke for them, echoed as a small pill.
 * Code stays one colour, in the listing's 14/24; words read at the text's
 * 16/24, with their code in chips as the option showed it
 */
const BaseYouPill = ({ text, code }: BaseYouPillProps) => (
  <p
    className={cn(
      "ms-auto w-fit max-w-[85%] rounded-card bg-emphasized px-md py-xs text-strong",
      code ? "type-mono-sm [line-height:1.5rem] break-words" : "type-body-md"
    )}
  >
    {code ? text : <Prose text={text} />}
  </p>
);

export default BaseYouPill;
