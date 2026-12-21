import { RiArrowRightUpLine, RiCheckLine } from "@remixicon/react";
import { Card } from "@solana/ui/card";

import type { TutorialProgress } from "@/entities/tutorial";
import { TutorialThumb } from "@/entities/tutorial";
import { CARD_TITLE_BUTTON } from "@/shared/ds/stretched-title";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type { CardOpen } from "./BaseCatalogGrid";

export interface BaseTutorialCardProps {
  title: string;
  description: string;
  /** The word over the name: `groupedEyebrow` or `flatEyebrow` */
  eyebrow: string;
  /** The framework the tutorial is built with; the shared image draws every one the same */
  framework?: FrameworkName;
  progress: TutorialProgress;
  /** This card's Open, while it runs or once it failed; none otherwise */
  open?: CardOpen;
  /** An Open runs: this card waits for it */
  busy: boolean;
  /**
   * Open the tutorial. Settles when the Open is over; a failure comes back
   * as `open`, so this never rejects for one
   */
  onOpen: () => Promise<void>;
}

/** What the card's one button says, by how far the user is */
const label = (title: string, progress: TutorialProgress): string => {
  if (progress.state === "completed") return `${title} completed. Open it`;
  if (progress.state === "started") return `Continue ${title}`;
  return `Open ${title}`;
};

/**
 * A tutorial as the tutorial-v2 prototype draws it (`desktop/TutorialList.tsx`,
 * `Card`), the same on a phone: a 44 px image (the shared `TutorialThumb`, as on
 * Home and New project) beside the word and the name,
 * the page the user is on once started, the corner square that says what a
 * press does (↗ to open, a tick once completed), and the description under
 * the word and the name. The card has one button, stretched over the whole card, so the square
 * only draws it.
 */
const BaseTutorialCard = ({
  title,
  description,
  eyebrow,
  progress,
  open,
  busy,
  onOpen,
}: BaseTutorialCardProps) => {
  const completed = progress.state === "completed";
  return (
    // A div, not the link: the card's one button is stretched over it
    <Card.Root
      render={<div />}
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] content-start items-start gap-x-md gap-y-0"
    >
      <TutorialThumb
        name={title}
        iconClassName="size-icon-md"
        className="row-span-2 size-11 overflow-hidden rounded-control"
      />
      <div className="flex min-w-0 flex-col gap-1">
        {eyebrow && <Card.Eyebrow>{eyebrow}</Card.Eyebrow>}
        <Card.Title
          size="md"
          role="heading"
          aria-level={3}
          className="line-clamp-2"
        >
          {title}
          {progress.state === "started" && (
            <span className="ms-xs align-baseline type-body-xs text-subtle">
              {`${progress.page} of ${progress.pages}`}
            </span>
          )}
        </Card.Title>
      </div>
      <button
        type="button"
        aria-label={label(title, progress)}
        disabled={busy}
        onClick={() => onOpen().catch(reportButtonFailure(`open ${title}`))}
        className={`static ${CARD_TITLE_BUTTON}`}
      >
        <span
          data-card-corner
          className={`grid size-7 place-items-center rounded-control-sm ${
            completed
              ? "bg-green-muted text-green"
              : "bg-emphasized text-subtle transition-colors group-hover/card:bg-emphasized-hover group-hover/card:text-strong"
          }`}
        >
          {completed ? (
            <RiCheckLine
              data-card-tick
              aria-hidden="true"
              className="size-icon-sm"
            />
          ) : (
            <RiArrowRightUpLine aria-hidden="true" className="size-icon-sm" />
          )}
        </span>
      </button>
      <div className="col-span-2 col-start-2 mt-xs flex min-w-0 flex-col gap-0.5">
        <Card.Description>{description}</Card.Description>
        {open?.state === "running" && open.text && (
          <p className="type-body-xs text-subtle">{open.text}</p>
        )}
        {open?.state === "failed" && (
          <p role="alert" className="type-body-xs text-danger">
            {open.message}
          </p>
        )}
      </div>
    </Card.Root>
  );
};

export default BaseTutorialCard;
