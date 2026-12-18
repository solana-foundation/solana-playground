import type { ReactNode } from "react";

import { BrandButton } from "@/shared/ui/brand-button";
import {
  Segmented,
  SegmentedCount,
  SegmentedItem,
} from "@/shared/ui/segmented";

import type { ListCount } from "../model/lists";
import type { CatalogPage } from "../model/telemetry";
import type { BaseCatalogGridProps } from "./BaseCatalogGrid";
import BaseCatalogGrid from "./BaseCatalogGrid";
import type { BaseTutorialGridProps } from "./BaseTutorialGrid";
import BaseTutorialGrid from "./BaseTutorialGrid";
import CatalogSearch from "./CatalogSearch";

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

const COUNT_TEXT: Record<"loading" | "failed", string> = {
  loading: "…",
  failed: "?",
};

const countText = (count: ListCount) =>
  typeof count === "number" ? String(count) : COUNT_TEXT[count];

const TABS: { value: CatalogPage; label: string }[] = [
  { value: "tutorials", label: "Tutorials" },
  { value: "programs", label: "Programs" },
];

/**
 * The prototype's "What do you want to build?": a new project or an import, then
 * Tutorials and Programs as one choice with a count each beside the search
 * field, then the chosen list's cards, as a page beside Tutorials and
 * Programs, at their width.
 */
const BaseNewProject = ({
  onNewProject,
  disabled,
  importFromUrl,
  tab,
  onTab,
  counts,
  query,
  onQuery,
  tutorials,
  grid,
}: BaseNewProjectProps) => (
  <section
    data-new-project
    aria-label="New project"
    className="mx-auto flex w-full max-w-[46rem] flex-col gap-4 px-4 py-8"
  >
    <p className="text-control font-read text-muted-foreground">
      Start clean, open a real program, or learn through a tutorial. Everything
      stays in this browser until you deploy.
    </p>

    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface-panel p-4 md:p-5">
      <div className="min-w-0">
        <div className="text-control font-act text-foreground max-md:text-body">
          Start from scratch
        </div>
        <div className="text-caption font-read text-muted-foreground max-md:text-control">
          Anchor, Native or a TypeScript client.
        </div>
      </div>
      <BrandButton
        type="button"
        variant="accent"
        className="max-md:h-12 max-md:w-full"
        disabled={disabled}
        onClick={onNewProject}
      >
        New project
      </BrandButton>
    </div>
    {importFromUrl}

    <div className="flex flex-wrap items-center gap-3">
      <Segmented
        variant="boxed"
        aria-label="Gallery source"
        value={tab}
        onValueChange={(next) => {
          // A press on the chosen item clears the group; keep the choice
          if (next) onTab(next as CatalogPage);
        }}
        className="max-md:w-full"
      >
        {TABS.map((t) => (
          <SegmentedItem
            key={t.value}
            value={t.value}
            className="max-md:flex-1"
          >
            {t.label}
            <SegmentedCount>{countText(counts[t.value])}</SegmentedCount>
          </SegmentedItem>
        ))}
      </Segmented>
      <CatalogSearch
        label={tab}
        query={query}
        onQuery={onQuery}
        icon={false}
        className="min-w-40 flex-1 max-w-none"
      />
    </div>

    {tab === "tutorials" ? (
      <BaseTutorialGrid
        query={query}
        onClear={() => onQuery("")}
        {...tutorials}
      />
    ) : (
      <BaseCatalogGrid
        label={tab}
        query={query}
        onClear={() => onQuery("")}
        {...grid}
      />
    )}
  </section>
);

export default BaseNewProject;
