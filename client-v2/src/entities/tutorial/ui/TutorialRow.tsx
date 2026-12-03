import {
  RiAnchorLine,
  RiBankLine,
  RiCoinsLine,
  RiCompass3Line,
  RiCpuLine,
  RiDropLine,
  RiGraduationCapLine,
  RiGridLine,
  RiHammerLine,
  RiHandHeartLine,
  RiHashtag,
  RiListCheck2,
  RiMapLine,
  RiReceiptLine,
  RiSafe2Line,
  RiSwordLine,
  RiWaterFlashLine,
} from "@remixicon/react";
import { Badge } from "@solana/ui/badge";
import { Card } from "@solana/ui/card";
import type { ReactNode } from "react";

import { CARD_TITLE_BUTTON } from "@/shared/ds/stretched-title";

import thumb from "./art/tutorial-thumb.png";

/** What each lesson is about, drawn in the middle of its image; a new one gets the cap */
const LESSON_ICONS: Record<string, typeof RiAnchorLine> = {
  "Hello Anchor": RiAnchorLine,
  "Hello Seahorse": RiWaterFlashLine,
  "Hello Solana": RiHandHeartLine,
  "Bank Simulator": RiBankLine,
  "Battle Coins": RiCoinsLine,
  "Boss Battle": RiSwordLine,
  "Counter PDA Tutorial": RiHashtag,
  "Expense Tracker": RiReceiptLine,
  "Faucet Seahorse": RiDropLine,
  Lumberjack: RiHammerLine,
  "Spl Token Vault": RiSafe2Line,
  "Tictactoe Seahorse": RiGridLine,
  "Tiny Adventure": RiMapLine,
  "Tiny Adventure Two": RiCompass3Line,
  "Todo App Seahorse": RiListCheck2,
  "Zero Copy": RiCpuLine,
};

/**
 * The design's ground for a tutorial with the lesson's icon in its middle.
 * It fills its box; the box sets the shape and `iconClassName` the icon.
 * Decorative: the name next to it says what it is.
 */
export const TutorialThumb = ({
  name,
  iconClassName,
  className,
}: {
  name: string;
  iconClassName: string;
  className?: string;
}) => {
  const Icon = LESSON_ICONS[name] ?? RiGraduationCapLine;
  return (
    <div
      aria-hidden="true"
      className={`relative text-white ${className ?? ""}`}
      style={{ backgroundImage: `url(${thumb})`, backgroundSize: "100% 100%" }}
    >
      <Icon className={`absolute inset-0 m-auto ${iconClassName}`} />
    </div>
  );
};

export interface TutorialRowProps {
  name: string;
  description: string;
  level?: string;
  framework?: string;
  /** Said to a screen reader in place of the name, when the row's state matters */
  label?: string;
  /** Beside the name: how far the user is */
  aside?: ReactNode;
  /** Under the description: a running Open, or why it failed */
  line?: ReactNode;
  busy?: boolean;
  onOpen: () => void;
}

/**
 * A tutorial as a row: the image on the left, the name and line on the
 * right and the level and framework as badges under them. The whole row is
 * one target, and hovering it turns it into a card (the neighbouring
 * separators fade, as the DS list's do). The image is the design's ground
 * for a tutorial, so the white on it is fixed.
 */
const TutorialRow = ({
  name,
  description,
  level,
  framework,
  label,
  aside,
  line,
  busy,
  onOpen,
}: TutorialRowProps) => {
  return (
    <li className="flex border-b border-separator py-xl first:pt-xs last:border-b-0 last:pb-[22px] max-md:py-md max-md:first:pt-0 max-md:last:pb-xs has-[[data-tutorial-row]:hover]:border-transparent has-[+li_[data-tutorial-row]:hover]:border-transparent">
      <Card.Root
        render={<div />}
        variant="filled"
        orientation="horizontal"
        data-tutorial-row
        className="-mx-md -my-xl w-full items-stretch gap-lg bg-transparent px-md! py-xl! hover:bg-emphasized max-md:-my-md max-md:gap-md max-md:py-md!"
      >
        <TutorialThumb
          name={name}
          iconClassName="size-icon-xl max-md:size-icon-md"
          className="-my-xs aspect-video h-28 shrink-0 self-center rounded-control-sm max-md:my-0 max-md:h-16"
        />
        <div className="flex min-w-0 flex-1 flex-col justify-between gap-2xl max-md:gap-xs">
          <Card.Group>
            <Card.Title
              className="type-heading-md"
              render={
                <button
                  type="button"
                  aria-label={label}
                  disabled={busy}
                  className={CARD_TITLE_BUTTON}
                  onClick={onOpen}
                />
              }
            >
              {name}
              {aside}
            </Card.Title>
            <Card.Description>{description}</Card.Description>
            {line}
          </Card.Group>
          <div className="flex flex-wrap items-center gap-2xs">
            {level && <Badge>{level}</Badge>}
            {framework && <Badge>{framework}</Badge>}
          </div>
        </div>
      </Card.Root>
    </li>
  );
};

export default TutorialRow;
