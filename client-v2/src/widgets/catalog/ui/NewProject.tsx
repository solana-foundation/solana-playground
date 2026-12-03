import { Separator } from "@solana/ui/separator";

import { ImportFromUrl, StartFromScratch } from "@/features/new-project";

import { importLink } from "../model/link-import";
import type { NewProjectState } from "../model/use-new-project";
import BaseNewProject from "./BaseNewProject";

/**
 * New project, connected: Start from scratch and the catalog's two lists
 * from `useNewProject`, which the page holds (`NewProjectPage`).
 */
const NewProject = ({ project }: { project: NewProjectState }) => (
  <BaseNewProject
    {...project.view}
    scratch={
      <>
        <StartFromScratch
          held={project.busy}
          onRunning={project.onStarting}
          onStarted={project.closePage}
          onFailed={project.onStartFailed}
        />
        {/* The two ways in, told apart by a line with "or" in it */}
        <div data-ds className="flex items-center gap-md text-subtle">
          <Separator className="flex-1" />
          <span className="type-body-sm">or</span>
          <Separator className="flex-1" />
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
