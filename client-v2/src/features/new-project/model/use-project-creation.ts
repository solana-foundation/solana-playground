import { useState } from "react";

import { getErrorMessage } from "@/shared/lib/errors";
import { createLogger } from "@/shared/lib/logger";
import type { TupleFiles } from "@/utils";
import {
  ExplorerLimitError,
  PgExplorer,
  PgFramework,
  WORKSPACE_NAME_TAKEN,
  WorkspaceNameTakenError,
} from "@/utils";

import { CLIENT_STARTER, CLIENT_STARTER_FILE } from "./client-starter";
import type { Creation } from "./creation";
import { canCreate } from "./creation";
import type { OfferedFramework, ProjectStart, StartParams } from "./telemetry";
import { newProjectTelemetry } from "./telemetry";

const log = createLogger("new-project:start");

/** What `PgExplorer.isWorkspaceNameValid` lets through, as the field says it */
const NAME_RULE = "Use letters, numbers, spaces, - or _.";

/** What a Create press makes a project from */
export interface ProjectChoice {
  start: ProjectStart;
  version: string | undefined;
  /** As typed: empty takes `defaultName` */
  name: string;
}

export const isFramework = (start: ProjectStart): start is OfferedFramework =>
  PgFramework.all.some((f) => f.name === start);

/**
 * Whether a project already has the name: the stored projects, which a
 * temporary view (a repository or gist link) lists too, are what
 * `PgExplorer.createWorkspace` checks the name against
 */
const isTaken = (name: string) =>
  (PgExplorer.storedWorkspaceNames ?? []).includes(name);

/**
 * The name an unnamed project gets: the start's, numbered past the ones
 * already taken (`anchor-project`, `anchor-project-2`, ...), so leaving the
 * field empty never names a project that exists
 */
export const defaultName = (start: ProjectStart) => {
  const base = `${start.toLowerCase().replace(/\s+/g, "-")}-project`;
  let name = base;
  for (let n = 2; isTaken(name); n++) name = `${base}-${n}`;
  return name;
};

/** The files a start makes and the file the project opens on */
const readStart = async (
  start: ProjectStart,
  version: string | undefined
): Promise<{ files: TupleFiles; defaultOpenFile?: string }> => {
  if (!isFramework(start)) {
    return { files: CLIENT_STARTER, defaultOpenFile: CLIENT_STARTER_FILE };
  }
  const framework = PgFramework.get(start);
  const files =
    version === undefined
      ? (await framework.getDefaultFiles()).files
      : await framework.getTemplateFiles(version);
  return { files, defaultOpenFile: framework.defaultOpenFile };
};

const paramsOf = (
  start: ProjectStart,
  version: string | undefined
): StartParams =>
  version === undefined ? { framework: start } : { framework: start, version };

/**
 * Makes a project through `PgExplorer.createWorkspace` and says where Create
 * stands; `onCreated` runs once the project exists, and its throw is logged,
 * never a failed start.
 */
export const useProjectCreation = (onCreated: () => void) => {
  const [creation, setCreation] = useState<Creation>({ state: "idle" });

  const reset = () => setCreation({ state: "idle" });

  // Said as it is typed, so Create is never pressed on a taken name
  const checkName = (name: string) =>
    setCreation(
      isTaken(name.trim())
        ? { state: "invalid", error: WORKSPACE_NAME_TAKEN }
        : { state: "idle" }
    );

  const create = async ({ start, version, name }: ProjectChoice) => {
    if (!canCreate(creation)) return;

    const projectName = name.trim() || defaultName(start);
    if (!PgExplorer.isWorkspaceNameValid(projectName)) {
      // The rule itself, so the message says how to fix the name
      setCreation({ state: "invalid", error: NAME_RULE });
      return;
    }
    if (isTaken(projectName)) {
      setCreation({ state: "invalid", error: WORKSPACE_NAME_TAKEN });
      return;
    }

    const params = paramsOf(start, version);
    setCreation({ state: "creating" });
    try {
      const { files, defaultOpenFile } = await readStart(start, version);
      await PgExplorer.createWorkspace(projectName, { files, defaultOpenFile });
    } catch (e) {
      // A name taken meanwhile (another tab, a sync) is the field's to say,
      // and not reported: our code did nothing wrong. It is still a failed
      // start, counted like one
      if (e instanceof WorkspaceNameTakenError) {
        log.warn(e, { context: params });
        newProjectTelemetry.track("new_project_start_failed", params);
        setCreation({ state: "invalid", error: WORKSPACE_NAME_TAKEN });
        return;
      }
      // A template over a limit is the explorer refusing on purpose, and its
      // message is shown below; anything else is a failure to hear about
      if (e instanceof ExplorerLimitError) {
        log.warn(e, { context: params });
      } else {
        log.error(e, { report: true, context: params });
      }
      newProjectTelemetry.track("new_project_start_failed", params);
      setCreation({
        state: "failed",
        error: getErrorMessage("Could not create the project", e),
      });
      return;
    }

    // The project exists from here on: nothing below may call it a failure
    newProjectTelemetry.track("new_project_started", params);
    reset();
    try {
      onCreated();
    } catch (e) {
      log.error(e, { report: true, context: { ...params, after: "started" } });
    }
  };

  return { creation, create, reset, checkName };
};
