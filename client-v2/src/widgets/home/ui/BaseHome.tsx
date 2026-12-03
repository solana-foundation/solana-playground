import {
  RiAlertFill,
  RiFlaskFill,
  RiFlaskLine,
  RiFolderFill,
  RiFolderLine,
  RiGraduationCapFill,
  RiGraduationCapLine,
} from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { Avatar } from "@solana/ui/avatar";
import { Badge } from "@solana/ui/badge";
import { Card } from "@solana/ui/card";
import { icon } from "@solana/ui/icon";
import { Link } from "@solana/ui/link";
import { List } from "@solana/ui/list";

import type { TutorialProgress } from "@/entities/tutorial";
import { TutorialRow } from "@/entities/tutorial";
import { AsyncButton } from "@/shared/ds/async-button";
import type { BrandIconName } from "@/shared/ds/brand-icon";
import { BrandIcon } from "@/shared/ds/brand-icon";
import {
  CARD_TITLE_BUTTON,
  LIST_ITEM_BUTTON,
  LIST_ITEM_ROUND,
  LIST_TITLE_BUTTON,
  LIST_TITLE_ROUND,
} from "@/shared/ds/stretched-title";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { LogoLockupMark } from "@/shared/ui/logo";
import type { TutorialData } from "@/utils";

import type { RecentEntry } from "../model/recent";
import type { HomeTile } from "../model/telemetry";
import HomeComposer from "./HomeComposer";

const FlaskIcon = icon(RiFlaskLine, RiFlaskFill);
const FolderIcon = icon(RiFolderLine, RiFolderFill);
const TutorialIcon = icon(RiGraduationCapLine, RiGraduationCapFill);

/** What a tutorial's card shows: the tutorial model's own fields */
export type HomeTutorial = Pick<
  TutorialData,
  "name" | "description" | "level" | "framework"
>;

/** Why a tutorial failed to open, shown on that tutorial's card */
export interface TutorialFailure {
  name: string;
  message: string;
}

/**
 * What leads Home, by visit: the example on a first one, recent work on a
 * return one. Each rejection is the button's to report.
 */
export type HomeStart =
  | { kind: "example"; onRun: () => Promise<void> }
  | { kind: "retry"; onRetry: () => Promise<void> }
  | {
      kind: "recent";
      entries: readonly RecentEntry[];
      /** How far a tutorial row has got, for its line under the name */
      progressOf: (name: string) => TutorialProgress;
      onOpen: (entry: RecentEntry) => Promise<void>;
    };

export interface BaseHomeProps {
  /**
   * `undefined` while the visit is unknown (the project list or the session not
   * read, a signed-in account's list not read, or a failed read still inside
   * its automatic re-reads; see `visitOf`); `retry` once those are spent
   */
  start: HomeStart | undefined;
  /** All of them: the first four are shown, the tiles count them all */
  tutorials: readonly HomeTutorial[];
  /** `null` while loading */
  programCount: number | null;
  onTile: (tile: HomeTile) => void;
  onTutorial: (name: string) => Promise<void>;
  /** The last tutorial that failed to open, or `undefined` */
  tutorialError: TutorialFailure | undefined;
  onAllTutorials: () => void;
  /** The question typed in the ask box */
  onAsk: (text: string) => void;
  /** What a send needs while no model can answer, said beside Send (`HomeComposer`) */
  sendHint?: string;
}

const SHOWN_TUTORIALS = 4;

const EXAMPLE_LINE =
  "This program saves a number in an account and writes it to the logs.";

const Example = ({ onRun }: { onRun: () => Promise<void> }) => (
  // Named "Try an example" for the spec and the tests; the title is the visible question
  <section aria-label="Try an example" className="flex flex-col gap-xl">
    <h2 id="home-example" className="type-heading-lg text-strong">
      Unsure where to start?
    </h2>
    {/* One card, in the slot Recent takes once there is a project: "Run it"
        is the only way in, so the card is a div and the button the action */}
    <div className="flex items-center gap-md rounded-card bg-emphasized p-lg">
      <Avatar.Root size="lg" shape="square" color="green">
        <FlaskIcon aria-hidden />
      </Avatar.Root>
      <Card.Group className="min-w-0 flex-1">
        <Card.Title>Try the Anchor starter</Card.Title>
        <Card.Description>{EXAMPLE_LINE}</Card.Description>
      </Card.Group>
      {/* The view's one call to action. A second press while the first runs
          does nothing (`AsyncButton`). `raised`: it sits on the card's grey fill */}
      <AsyncButton
        variant="raised"
        size="sm"
        onClick={onRun}
        onError={reportButtonFailure("open the example")}
        className="shrink-0"
      >
        Run it
      </AsyncButton>
    </div>
  </section>
);

/**
 * What Home leads with when the account check keeps failing. Our copy: the
 * designers' Spec 08 has no row for a failed account check.
 */
export const RetryLine = ({ onRetry }: { onRetry: () => Promise<void> }) => (
  <Alert.Root
    tone="warning"
    role="status"
    className="items-center! [&>svg]:my-0!"
  >
    <RiAlertFill aria-hidden />
    <Alert.Title className="min-w-0 flex-1">
      We could not check your account
    </Alert.Title>
    <AsyncButton
      variant="primary"
      size="sm"
      onClick={onRetry}
      onError={reportButtonFailure("check your account")}
    >
      Try again
    </AsyncButton>
  </Alert.Root>
);

/** A row's tile: what it is, in the phone's tints */
const RECENT_TILE: Record<
  RecentEntry["kind"],
  { Icon: typeof FolderIcon; color?: "purple" }
> = {
  project: { Icon: FolderIcon },
  tutorial: { Icon: TutorialIcon, color: "purple" },
};

/** The line under a row's name: what it is, and a tutorial's page as the project list writes it */
const recentMeta = (entry: RecentEntry, progress: TutorialProgress) => {
  if (entry.kind === "project") return "Project";
  if (progress.state === "started") {
    return `Tutorial · ${progress.page} of ${progress.pages}`;
  }
  if (progress.state === "completed") return "Tutorial · Completed";
  return "Tutorial";
};

/**
 * One list in one frame: three rows take less height than three cards, so
 * the composer stays above the fold
 */
const Recent = ({
  entries,
  progressOf,
  onOpen,
}: {
  entries: readonly RecentEntry[];
  progressOf: (name: string) => TutorialProgress;
  onOpen: (entry: RecentEntry) => Promise<void>;
}) => (
  <section aria-labelledby="home-recent" className="flex flex-col gap-xl">
    <h2 id="home-recent" className="type-heading-lg text-strong">
      Pick up where you left off
    </h2>
    <List.Root aria-labelledby="home-recent">
      {entries.map((entry) => {
        const { Icon, color } = RECENT_TILE[entry.kind];
        return (
          <List.Item
            key={entry.name}
            className={`${LIST_ITEM_BUTTON} ${LIST_ITEM_ROUND}`}
          >
            <List.Media>
              <Avatar.Root size="lg" shape="square" color={color}>
                <Icon aria-hidden />
              </Avatar.Root>
            </List.Media>
            <List.Content>
              {/* The whole row is the one target */}
              <List.Title
                className="type-body-sm-strong"
                render={
                  <button
                    type="button"
                    aria-label={`Open ${entry.name}`}
                    className={`${LIST_TITLE_BUTTON} ${LIST_TITLE_ROUND}`}
                    onClick={() => {
                      Promise.resolve()
                        .then(() => onOpen(entry))
                        .catch(reportButtonFailure(`open ${entry.name}`));
                    }}
                  />
                }
              >
                {entry.name}
              </List.Title>
              <List.Description>
                {recentMeta(entry, progressOf(entry.name))}
              </List.Description>
            </List.Content>
            {entry.current && (
              <List.End>
                <Badge>Open now</Badge>
              </List.End>
            )}
          </List.Item>
        );
      })}
    </List.Root>
  </section>
);

/** A tile: the mark's glyph alone above the title, as the nav draws the same destination */
const Tile = ({
  glyph,
  title,
  description,
  onOpen,
}: {
  glyph: BrandIconName;
  title: string;
  description: string;
  onOpen: () => void;
}) => (
  <Card.Root
    render={<div />}
    variant="filled"
    orientation="horizontal"
    className="items-center gap-md"
  >
    <BrandIcon name={glyph} className="size-icon-xl shrink-0 text-subtle" />
    <Card.Group>
      <Card.Title
        render={
          <button
            type="button"
            className={CARD_TITLE_BUTTON}
            onClick={onOpen}
          />
        }
      >
        {title}
      </Card.Title>
      <Card.Description>{description}</Card.Description>
    </Card.Group>
  </Card.Root>
);

const BaseHome = ({
  start,
  tutorials,
  programCount,
  onTile,
  onTutorial,
  tutorialError,
  onAllTutorials,
  onAsk,
  sendHint,
}: BaseHomeProps) => {
  return (
    // A page of its own on the DS's page surface, filling the column it
    // scrolls in, so the window's brand pattern does not show behind Home
    <div data-ds className="flex flex-1 flex-col bg-page">
      <section
        aria-label="Home"
        className="mx-auto flex w-full max-w-[50rem] flex-col gap-(--layout-app-section-y) px-3xl pt-20 pb-16"
      >
        {/* The mark over the welcome, as on the phone. Display, not the app
            page title: the welcome moment the DS keeps display type for */}
        <div className="flex flex-col items-center gap-xl">
          <LogoLockupMark aria-hidden="true" className="w-16 text-strong" />
          <h1 className="text-center type-display-sm">
            Where should we begin?
          </h1>
        </div>
        {/* One group: the composer sits as far from the tiles as they do from each other */}
        <div className="flex flex-col gap-xs">
          {start?.kind === "retry" && <RetryLine onRetry={start.onRetry} />}
          <HomeComposer onAsk={onAsk} sendHint={sendHint} />

          <div className="grid grid-cols-2 gap-xs">
            <Tile
              glyph="new"
              title="New project"
              description="Anchor or Native"
              onOpen={() => onTile("new-project")}
            />
            <Tile
              glyph="programs"
              title="Open a program"
              description={`${programCount ?? "…"} real programs`}
              onOpen={() => onTile("programs")}
            />
          </div>
        </div>

        {start?.kind === "example" && <Example onRun={start.onRun} />}
        {start?.kind === "recent" && (
          <Recent
            entries={start.entries}
            progressOf={start.progressOf}
            onOpen={start.onOpen}
          />
        )}

        <section
          aria-labelledby="home-tutorials"
          className="flex flex-col gap-xl"
        >
          <div className="flex items-center justify-between">
            <h2 id="home-tutorials" className="type-heading-lg text-strong">
              Tutorials
            </h2>
            {/* No href: it swaps Home for the page in place, so a button wears
                the link's look */}
            <Link
              variant="standalone"
              color="neutral"
              render={<button type="button" onClick={onAllTutorials} />}
            >
              See all
            </Link>
          </div>
          <ul
            aria-labelledby="home-tutorials"
            className="m-0 flex list-none flex-col p-0"
          >
            {tutorials.slice(0, SHOWN_TUTORIALS).map((t) => (
              <TutorialRow
                key={t.name}
                name={t.name}
                description={t.description}
                level={t.level}
                framework={t.framework}
                line={
                  tutorialError?.name === t.name ? (
                    <p role="alert" className="type-body-xs text-danger">
                      {tutorialError.message}
                    </p>
                  ) : undefined
                }
                onOpen={() => onTutorial(t.name)}
              />
            ))}
          </ul>
        </section>
      </section>
    </div>
  );
};

export default BaseHome;
