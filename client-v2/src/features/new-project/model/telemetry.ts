import type { NoParams } from "@/shared/lib/telemetry";
import { createTracker } from "@/shared/lib/telemetry";

import type { LinkImportFailure, LinkSource } from "./link-import";
import type { NotOfferedFramework } from "./not-offered";

/** What opened the New project dialog */
export type NewProjectEntry = "nav" | "home" | "new_page";

/** A framework a new project starts from */
export type OfferedFramework = Exclude<FrameworkName, NotOfferedFramework>;

/** A start that makes a project: a framework, or a client with no program */
export type ProjectStart = OfferedFramework | "TypeScript client";

/** The start and, for a framework that lists versions, the chosen one */
export type StartParams = { framework: ProjectStart; version?: string };

type NewProjectEvents = {
  /** The New project dialog opened, from the navigation, Home or `/new` */
  new_project_dialog_opened: { entry: NewProjectEntry };
  /**
   * Create made a project from the start's files; `version` is left out for a
   * start with no versions.
   */
  new_project_started: StartParams;
  /**
   * Create could not make the project; the reason shows under the name field
   * and was logged. A refused name is not counted: nothing was attempted.
   */
  new_project_start_failed: StartParams;
  /** The "Follow a tutorial" button closed the dialog and opened the Tutorials page */
  new_project_tutorial_chosen: NoParams;
  /**
   * Import from GitHub opened a repository or a gist as a project, made now
   * or already there. A closed program picker is not counted.
   */
  new_project_imported: { via: LinkSource };
  /**
   * Import from GitHub stopped; the message shows under the field. `via`
   * is `unknown` for a link that is neither a repository nor a gist. A gist
   * import also sends `gist_import_failed` with `via: "new-project"`: that
   * one counts the gist import wherever it runs, this one the card.
   */
  new_project_import_failed: {
    via: LinkSource | "unknown";
    reason: LinkImportFailure;
  };
};

/** Free text, opted in: no type lists the values */
type NewProjectFreeText = {
  version: "a framework's version, from the short list its definition declares";
};

export const newProjectTelemetry = createTracker<
  NewProjectEvents,
  NewProjectFreeText
>();
