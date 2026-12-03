import { ImportFromUrl, openNewProject } from "@/features/new-project";
import { BrandButton } from "@/shared/ui/brand-button";

import { importLink } from "../model/link-import";
import type { NewProjectState } from "../model/use-new-project";
import BaseNewProject from "./BaseNewProject";

/**
 * New project, connected: the button that opens the New project dialog,
 * Import from GitHub, and the catalog's lists from `useNewProject`, which
 * the page holds (`NewProjectPage`).
 */
const NewProject = ({ project }: { project: NewProjectState }) => (
  <BaseNewProject
    {...project.view}
    actions={
      <>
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
            disabled={project.busy}
            onClick={() => openNewProject("new_page")}
          >
            New project
          </BrandButton>
        </div>
        <ImportFromUrl
          importLink={importLink}
          held={project.isImportHeld}
          onRunning={project.onImporting}
          onImported={project.closePage}
          onFailed={project.onImportFailed}
        />
      </>
    }
  />
);

export default NewProject;
