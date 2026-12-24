import { Button } from "@solana/ui/button";
import { Separator } from "@solana/ui/separator";
import { Tabs } from "@solana/ui/tabs";
import type { ReactNode } from "react";

import type { ListCount } from "../model/lists";
import type { CatalogPage } from "../model/telemetry";
import type { BaseCatalogGridProps } from "./BaseCatalogGrid";
import type { BaseTutorialGridProps } from "./BaseTutorialGrid";
import CatalogSearch from "./CatalogSearch";
import { NewProjectPrograms, NewProjectTutorials } from "./NewProjectRows";

export interface BaseNewProjectProps {
  /** The New project button's press: opens the New project dialog */
  onNewProject: () => void;
  /** The New project button waits */
  disabled: boolean;
  /** Import from GitHub, then files, drawn below the New project button */
  importFromUrl: ReactNode;
  tab: CatalogPage;
  onTab: (tab: CatalogPage) => void;
  counts: Record<CatalogPage, ListCount>;
  query: string;
  onQuery: (query: string) => void;
  /** The tutorials, drawn on the Tutorials tab */
  tutorials: Omit<BaseTutorialGridProps, "query" | "onClear">;
  /** The programs' cards, drawn on the Programs tab */
  grid: Omit<BaseCatalogGridProps, "label" | "query" | "onClear">;
}

const TABS: { value: CatalogPage; label: string }[] = [
  { value: "tutorials", label: "Tutorials" },
  { value: "programs", label: "Programs" },
];

/**
 * New project as a page of its own, beside Tutorials and Programs: a title,
 * then three sections on the page's surface with no boxes: start from
 * scratch (a button that opens the New project dialog), import, and explore, where Tutorials and Programs are
 * tabs over one search field and the chosen list's rows.
 */
const BaseNewProject = ({
  onNewProject,
  disabled,
  importFromUrl,
  tab,
  onTab,
  query,
  onQuery,
  tutorials,
  grid,
}: BaseNewProjectProps) => (
  // A page of its own on the DS's page surface, filling the column it
  // scrolls in, so the window's brand pattern does not show behind it
  <div data-ds className="flex flex-1 flex-col bg-page">
    <section
      data-new-project
      aria-labelledby="new-project-title"
      className="mx-auto flex w-full max-w-[50rem] flex-col gap-(--layout-app-section-y) px-3xl pt-20 pb-4xl max-md:px-lg max-md:pt-1"
    >
      <header className="flex flex-col gap-xs">
        <h1
          id="new-project-title"
          // On a phone the title row is as tall as Tutorials' and Programs', so
          // the three titles sit on one line
          className="type-heading-xl text-strong max-md:flex max-md:min-h-control-lg max-md:items-center"
        >
          New project
        </h1>
        <p className="type-body-sm text-subtle">
          Everything stays in this browser until you deploy.
        </p>
      </header>

      <section className="flex flex-wrap items-center justify-between gap-lg">
        <div className="flex min-w-0 flex-col gap-2xs">
          <h2 className="type-heading-md text-strong">Start from scratch</h2>
          <p className="type-body-sm text-subtle">
            Anchor, Native or a TypeScript client.
          </p>
        </div>
        <Button
          type="button"
          variant="primary"
          size="lg"
          className="max-md:w-full"
          disabled={disabled}
          onClick={onNewProject}
        >
          New project
        </Button>
      </section>

      {/* The two ways in, told apart by a line with "or" in it */}
      <div className="flex items-center gap-md text-subtle">
        <Separator className="flex-1" />
        <span className="type-body-sm">or</span>
        <Separator className="flex-1" />
      </div>

      {importFromUrl}

      <section
        aria-label="Explore"
        className="flex flex-col gap-xl border-t border-separator pt-(--layout-app-section-y)"
      >
        {/* The picker on the left, the search on the right: a segmented
            control swaps tutorials for programs under the same search */}
        <div className="flex flex-wrap items-center gap-md">
          <Tabs.Root
            variant="heading"
            size="sm"
            value={tab}
            onValueChange={(next) => onTab(next as CatalogPage)}
          >
            <Tabs.List aria-label="Gallery source">
              {TABS.map((t) => (
                <Tabs.Tab key={t.value} value={t.value}>
                  {t.label}
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.Root>
          <CatalogSearch
            label={tab}
            query={query}
            onQuery={onQuery}
            className="ms-auto w-full max-w-[20rem]"
          />
        </div>
        {tab === "tutorials" ? (
          <NewProjectTutorials
            query={query}
            onClear={() => onQuery("")}
            {...tutorials}
          />
        ) : (
          <NewProjectPrograms
            query={query}
            onClear={() => onQuery("")}
            {...grid}
          />
        )}
      </section>
    </section>
  </div>
);

export default BaseNewProject;
