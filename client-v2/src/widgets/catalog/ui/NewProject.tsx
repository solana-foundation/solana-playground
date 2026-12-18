import { ImportFromUrl, openNewProject } from "@/features/new-project";

import { importFiles } from "../model/files-import";
import { importLink } from "../model/link-import";
import type { NewProjectState } from "../model/use-new-project";
import BaseNewProject from "./BaseNewProject";

/**
 * New project, connected: the button that opens the New project dialog,
 * Import from GitHub and files, and the catalog's lists from `useNewProject`, which
 * the page holds (`NewProjectPage`).
 */
const NewProject = ({ project }: { project: NewProjectState }) => (
  <BaseNewProject
    {...project.view}
    onNewProject={() => openNewProject("new_page")}
    disabled={project.busy}
    importFromUrl={
      <ImportFromUrl
        importLink={importLink}
        importFiles={importFiles}
        held={project.isImportHeld}
        onRunning={project.onImporting}
        onImported={project.closePage}
        onFailed={project.onImportFailed}
      />
    }
  />
);

export default NewProject;
