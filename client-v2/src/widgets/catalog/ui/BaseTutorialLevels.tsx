/* eslint-disable unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94 */
import { RiArrowRightSLine, RiCheckLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import type { ReactNode } from "react";
import { useState } from "react";

import type { TutorialProgress } from "@/entities/tutorial";
import { TutorialRow } from "@/entities/tutorial";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { byLevel, LEVEL_FIRST } from "../lib/levels";
import type { TutorialItem } from "../model/use-tutorial-list";

/** What a row's one button says, by how far the user is */
const rowLabel = (title: string, progress: TutorialProgress): string => {
  if (progress.state === "completed") return `${title} completed. Open it`;
  if (progress.state === "started") return `Continue ${title}`;
  return `Open ${title}`;
};

/** Beside the name: the page the user is on once started, a tick once completed */
const progressAside = (progress: TutorialProgress): ReactNode => {
  if (progress.state === "started") {
    return (
      <span className="ms-xs type-body-xs font-normal text-subtle">
        {`${progress.page} of ${progress.pages}`}
      </span>
    );
  }
  if (progress.state === "completed") {
    return (
      <span
        aria-hidden="true"
        className="ms-xs inline-flex size-4 items-center justify-center rounded-full bg-green-muted align-middle text-green"
      >
        <RiCheckLine data-card-tick className="size-icon-xs" />
      </span>
    );
  }
  return undefined;
};

export interface BaseTutorialLevelsProps {
  items: readonly TutorialItem[];
  /** A search shows every match, with no Show all */
  searching: boolean;
  /** An Open runs: every card waits for it */
  busy: boolean;
  onOpen: (id: string) => Promise<void>;
}

/**
 * The cards by level, as the tutorial-v2 prototype lays them out
 * (`TutorialLevels`): each level an `h2` with its count, its first four
 * cards, and Show all for the rest, opened in place. A level with four or
 * fewer, like each of the start's today, draws no Show all.
 */
const BaseTutorialLevels = ({
  items,
  searching,
  busy,
  onOpen,
}: BaseTutorialLevelsProps) => {
  const [opened, setOpened] = useState<string[]>([]);
  return (
    <div className="flex flex-col gap-4xl max-md:gap-2xl">
      {byLevel(items).map((g) => {
        const more = !searching && g.items.length > LEVEL_FIRST;
        const open = opened.includes(g.level);
        const shown = more && !open ? g.items.slice(0, LEVEL_FIRST) : g.items;
        const id = `level-${g.level.toLowerCase()}`;
        return (
          <section key={g.level} aria-labelledby={id}>
            <div className="mb-sm flex min-h-control-md items-baseline gap-xs max-md:mb-0 max-md:min-h-control-sm max-md:items-center">
              <h2 id={id} className="type-heading-lg text-strong">
                {g.level}
              </h2>
              <span className="type-body-sm text-subtle">{g.items.length}</span>
              {more ? (
                <Button
                  variant="ghost"
                  size="sm"
                  trim="end"
                  aria-expanded={open}
                  onClick={() =>
                    setOpened((o) =>
                      open ? o.filter((l) => l !== g.level) : [...o, g.level]
                    )
                  }
                  className="ms-auto"
                  endIcon={
                    <RiArrowRightSLine
                      aria-hidden="true"
                      className={`transition-transform motion-reduce:transition-none ${
                        open ? "-rotate-90" : "rotate-90"
                      }`}
                    />
                  }
                >
                  {open ? "Show less" : "Show all"}
                </Button>
              ) : null}
            </div>
            <ul className="m-0 flex list-none flex-col p-0">
              {shown.map((t) => (
                <TutorialRow
                  key={t.id}
                  name={t.title}
                  description={t.description}
                  framework={t.framework}
                  label={rowLabel(t.title, t.progress)}
                  aside={progressAside(t.progress)}
                  line={
                    <>
                      {t.open?.state === "running" && t.open.text && (
                        <p className="type-body-xs text-subtle">
                          {t.open.text}
                        </p>
                      )}
                      {t.open?.state === "failed" && (
                        <p role="alert" className="type-body-xs text-danger">
                          {t.open.message}
                        </p>
                      )}
                    </>
                  }
                  busy={busy}
                  onOpen={() =>
                    onOpen(t.id).catch(reportButtonFailure(`open ${t.title}`))
                  }
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
};

export default BaseTutorialLevels;
