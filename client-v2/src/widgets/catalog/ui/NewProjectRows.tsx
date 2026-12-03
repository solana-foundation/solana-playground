import { Badge } from "@solana/ui/badge";
import { Button } from "@solana/ui/button";
import { Link } from "@solana/ui/link";
import { List } from "@solana/ui/list";
import type { ReactNode } from "react";

import type { TutorialProgress } from "@/entities/tutorial";
import { TutorialThumb } from "@/entities/tutorial";
import {
  LIST_ITEM_BUTTON,
  LIST_ITEM_ROUND,
  LIST_TITLE_BUTTON,
  LIST_TITLE_ROUND,
} from "@/shared/ds/stretched-title";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import type { TutorialItem } from "../model/use-tutorial-list";
import type { BaseCatalogGridProps, CardOpen } from "./BaseCatalogGrid";
import type { BaseTutorialGridProps } from "./BaseTutorialGrid";

/** A square the size of the row's two lines: a tutorial's cover, a program's image */
const Media = ({ children }: { children: ReactNode }) => (
  <div className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-control bg-emphasized text-subtle *:size-full [&_img]:object-cover">
    {children}
  </div>
);

/** What a row says under its name while an Open runs or after it failed */
const openLine = (open: CardOpen | undefined): ReactNode => {
  if (open?.state === "running" && open.text) {
    return <List.Description>{open.text}</List.Description>;
  }
  if (open?.state === "failed") {
    return (
      <List.Description role="alert" className="text-danger">
        {open.message}
      </List.Description>
    );
  }
  return undefined;
};

interface RowProps {
  /** What the row's one button says to a screen reader */
  label: string;
  title: ReactNode;
  description: string;
  media: ReactNode;
  /** The badges at the end of the row: level and framework, framework and category */
  tags: readonly string[];
  open: CardOpen | undefined;
  busy: boolean;
  onOpen: () => Promise<void>;
  /** What a failed Open is called in the toast */
  failure: string;
}

const Row = ({
  label,
  title,
  description,
  media,
  tags,
  open,
  busy,
  onOpen,
  failure,
}: RowProps) => (
  <List.Item className={`${LIST_ITEM_BUTTON} ${LIST_ITEM_ROUND}`}>
    <List.Media>
      <Media>{media}</Media>
    </List.Media>
    <List.Content>
      {/* The whole row is the one target */}
      <List.Title
        className="type-body-sm-strong"
        render={
          <button
            type="button"
            aria-label={label}
            disabled={busy}
            className={`${LIST_TITLE_BUTTON} ${LIST_TITLE_ROUND}`}
            onClick={() => onOpen().catch(reportButtonFailure(failure))}
          />
        }
      >
        {title}
      </List.Title>
      <List.Description className="line-clamp-1">
        {description}
      </List.Description>
      {openLine(open)}
    </List.Content>
    <List.End className="ms-2xl flex-row! items-center gap-2xs">
      {tags.map((tag) => (
        <Badge key={tag}>{tag}</Badge>
      ))}
    </List.End>
  </List.Item>
);

/** What a tutorial row's button says, by how far the user is */
const tutorialLabel = (title: string, progress: TutorialProgress): string => {
  if (progress.state === "completed") return `${title} completed. Open it`;
  if (progress.state === "started") return `Continue ${title}`;
  return `Open ${title}`;
};

/** The shared states of a list: loading, not read, nothing matched */
const Status = ({
  label,
  query,
  onClear,
  list,
  children,
}: {
  label: string;
  query: string;
  onClear: () => void;
  list:
    | { state: "loading" }
    | { state: "failed"; message: string; onRetry: () => void }
    | { state: "ready"; cards: readonly unknown[] };
  children: ReactNode;
}) => {
  if (list.state === "failed") {
    return (
      <div role="alert" className="flex items-center gap-md type-body-sm">
        <span className="text-danger">{list.message}</span>
        <Button variant="tertiary" size="sm" onClick={list.onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  if (list.state === "loading") {
    return <p className="type-body-sm text-subtle">{`Loading ${label}…`}</p>;
  }
  if (list.cards.length === 0) {
    return (
      <p className="flex items-center gap-md type-body-sm text-subtle">
        {`No ${label} match “${query}”.`}
        <Link
          variant="standalone"
          color="neutral"
          render={<button type="button" onClick={onClear} />}
        >
          Clear search
        </Link>
      </p>
    );
  }
  return <>{children}</>;
};

/** The tutorials, one row each, as the programs': square image, name, line, level and framework */
export const NewProjectTutorials = ({
  query,
  onClear,
  items,
  busy,
  onOpen,
}: BaseTutorialGridProps) => (
  <Status label="tutorials" query={query} onClear={onClear} list={items}>
    <List.Root aria-label="Tutorials">
      {items.state === "ready" &&
        items.cards.map((t: TutorialItem) => (
          <Row
            key={t.id}
            label={tutorialLabel(t.title, t.progress)}
            title={
              <>
                {t.title}
                {t.progress.state === "started" && (
                  <span className="ms-xs type-body-xs font-normal text-subtle">
                    {`${t.progress.page} of ${t.progress.pages}`}
                  </span>
                )}
              </>
            }
            description={t.description}
            media={
              <TutorialThumb name={t.title} iconClassName="size-icon-md" />
            }
            tags={[t.level, t.framework].flatMap((x) => (x ? [x] : []))}
            open={t.open}
            busy={busy}
            onOpen={() => onOpen(t.id)}
            failure={`open ${t.title}`}
          />
        ))}
    </List.Root>
  </Status>
);

/** The programs, one row each: image, name, line, framework and category */
export const NewProjectPrograms = ({
  query,
  onClear,
  list,
  busy,
  onOpen,
}: Omit<BaseCatalogGridProps, "label">) => (
  <Status label="programs" query={query} onClear={onClear} list={list}>
    <List.Root aria-label="Programs">
      {list.state === "ready" &&
        list.cards.map((c) => (
          <Row
            key={c.id}
            label={`Open ${c.title}`}
            title={c.title}
            description={c.description}
            media={
              typeof c.media === "string" ? (
                <img src={c.media} alt="" />
              ) : (
                c.media
              )
            }
            tags={c.tags.map((t) => t.label)}
            open={c.open}
            busy={busy}
            onOpen={() => onOpen(c.id)}
            failure={`open ${c.title}`}
          />
        ))}
    </List.Root>
  </Status>
);
