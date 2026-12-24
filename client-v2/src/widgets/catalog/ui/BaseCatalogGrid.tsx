import { RiArrowRightSLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Card } from "@solana/ui/card";
import type { ReactElement } from "react";

import { CARD_TITLE_BUTTON } from "@/shared/ds/stretched-title";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import BaseNoMatch from "./BaseNoMatch";

/** One fact on a card's eyebrow: a level, a framework, a category */
export interface CatalogTag {
  label: string;
}

/** One card: a tutorial or a program, as the catalog draws it */
export interface CatalogCard {
  /** What `onOpen` gets back: a tutorial's name, a program's repo */
  id: string;
  title: string;
  description: string;
  /** The icon's URL, or what to draw in its place (a tutorial's cover) */
  media: string | ReactElement;
  tags: CatalogTag[];
  /** This card's Open, while it runs or once it failed; none otherwise */
  open?: CardOpen;
}

/** A card's Open: running, with what it is doing, or failed, with why */
export type CardOpen =
  | { state: "running"; text?: string }
  | { state: "failed"; message: string };

/** The list behind the cards: still loading, read, or not readable */
export type CatalogList<C = CatalogCard> =
  | { state: "loading" }
  | { state: "ready"; cards: C[] }
  | { state: "failed"; message: string; onRetry: () => void };

export interface BaseCatalogGridProps {
  /** The list's things, plural and lowercase: "tutorials", "programs" */
  label: string;
  query: string;
  /** Empties the search, from the no-match state's "Clear search" */
  onClear: () => void;
  /** The cards matching `query`, once the list is read */
  list: CatalogList;
  /** An Open runs: every card's Open and title wait for it */
  busy: boolean;
  /**
   * Open the card's item. Settles when the Open is over; a failure comes
   * back as the card's `open`, so this never rejects for one
   */
  onOpen: (id: string) => Promise<void>;
}

/**
 * The catalog's cards, as the Tutorials and Programs pages and New project's
 * Programs tab draw them (New project's tutorials are `BaseTutorialGrid`): two columns from 720 px, one below. Below 768 px the card's own
 * Open is hidden, the whole card opens through its
 * title, and a chevron at its end says so. One Open at a time: while one
 * runs (`busy`) every card's Open and title are disabled.
 */
const BaseCatalogGrid = ({
  label,
  query,
  onClear,
  list,
  busy,
  onOpen,
}: BaseCatalogGridProps) => {
  if (list.state === "failed") {
    return (
      <div role="alert" className="flex items-center gap-md type-body-sm">
        <span className="text-danger">{list.message}</span>
        <Button variant="tertiary" onClick={list.onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  if (list.state === "loading") {
    return <p className="type-body-sm text-subtle">{`Loading ${label}…`}</p>;
  }
  if (list.cards.length === 0) {
    return <BaseNoMatch label={label} query={query} onClear={onClear} />;
  }

  return (
    <div className="grid grid-cols-1 gap-xs min-[720px]:grid-cols-2">
      {list.cards.map((c) => (
        // A div, not the link: the card holds the Open button, so its title
        // is the one link and covers the card
        <Card.Root
          key={c.id}
          render={<div />}
          variant="filled"
          orientation="horizontal"
          className="items-center gap-md"
        >
          {/* Square: a tutorial's cover and a program's image (a GitHub
              avatar) are both square, and a shorter tile cropped the
              avatar's top and bottom */}
          <div
            data-slot="catalog-card-media"
            className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-control bg-emphasized text-subtle *:size-full [&_img]:object-cover"
          >
            {typeof c.media === "string" ? (
              <img src={c.media} alt="" />
            ) : (
              c.media
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {/* Plain text, as the prototype writes it: level · framework, or
                framework · first category */}
            <Card.Eyebrow>
              {c.tags.map((t) => t.label).join(" · ")}
            </Card.Eyebrow>
            <Card.Title role="heading" aria-level={3}>
              <button
                type="button"
                aria-label={`Open ${c.title}`}
                disabled={busy}
                onClick={() =>
                  onOpen(c.id).catch(reportButtonFailure(`open ${c.title}`))
                }
                className={`${CARD_TITLE_BUTTON} line-clamp-1`}
              >
                {c.title}
              </button>
            </Card.Title>
            <Card.Description className="line-clamp-2">
              {c.description}
            </Card.Description>
            {c.open?.state === "running" && c.open.text ? (
              <p className="type-body-xs text-subtle">{c.open.text}</p>
            ) : null}
            {c.open?.state === "failed" ? (
              <p role="alert" className="type-body-xs text-danger">
                {c.open.message}
              </p>
            ) : null}
          </div>
          <RiArrowRightSLine
            data-card-chevron
            aria-hidden="true"
            className="size-icon-sm shrink-0 text-subtle md:hidden"
          />
        </Card.Root>
      ))}
    </div>
  );
};

export default BaseCatalogGrid;
