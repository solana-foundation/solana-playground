import { useState } from "react";

import { createLogger } from "@/shared/lib/logger";
import {
  ExplorerLimitError,
  PgExplorer,
  PgFramework,
  WORKSPACE_NAME_TAKEN,
  WorkspaceNameTakenError,
} from "@/utils";

import { newProjectTelemetry } from "../model/telemetry";
import type { Start } from "./BaseStartFromScratch";
import BaseStartFromScratch, { canStart } from "./BaseStartFromScratch";

const log = createLogger("new-project:start");

/** What `PgExplorer.isWorkspaceNameValid` lets through, as the field says it */
const NAME_RULE = "Use letters, numbers, spaces, - or _.";

/**
 * Whether a project already has the name: the stored projects, which a
 * temporary view (a repository or gist link) lists too, are what
 * `PgExplorer.createWorkspace` checks the name against
 */
const isTaken = (name: string) =>
  (PgExplorer.storedWorkspaceNames ?? []).includes(name);

/**
 * The frameworks a new project can start from: all but Seahorse, which is
 * deprecated upstream and no longer offered for new projects. It stays a
 * framework: Seahorse projects, tutorials, import and export still work
 */
const isOfferedForNew = (framework: { name: FrameworkName }) =>
  framework.name !== "Seahorse";

/**
 * The name an unnamed project gets: the framework's, numbered past the ones
 * already taken (`anchor-project`, `anchor-project-2`, ...), so leaving the
 * field empty never names a project that exists
 */
const defaultName = (framework: FrameworkName) => {
  const base = `${framework.toLowerCase()}-project`;
  let name = base;
  for (let n = 2; isTaken(name); n++) name = `${base}-${n}`;
  return name;
};

export interface StartFromScratchProps {
  /**
   * Runs once a project has been made: New project closes its page here.
   * Home passes nothing, since the new project replaces Home by itself
   */
  onStarted?: () => void;
  /** Something else runs (an Open in New project): Start waits for it */
  held?: boolean;
  /** Hears when making a project starts and ends, so others can wait */
  onRunning?: (running: boolean) => void;
  /**
   * Hears a failed Start's message, after the field shows it: New project
   * toasts it once its page was left, when no field is left to show it
   */
  onFailed?: (message: string) => void;
}

/**
 * Start from scratch, connected: `PgFramework.get(name).getDefaultFiles()`
 * then `PgExplorer.createWorkspace`, the mechanism the explorer's "Create
 * workspace" uses.
 */
const StartFromScratch = ({
  onStarted,
  held = false,
  onRunning,
  onFailed,
}: StartFromScratchProps) => {
  const offered = PgFramework.all.filter(isOfferedForNew);
  const [framework, setFramework] = useState<FrameworkName | undefined>(
    offered[0]?.name
  );
  const [name, setName] = useState("");
  const [start, setStart] = useState<Start>({ state: "idle" });

  const create = async () => {
    if (!framework || held || !canStart(start)) return;

    const projectName = name.trim() || defaultName(framework);
    if (!PgExplorer.isWorkspaceNameValid(projectName)) {
      // The rule itself, so the message says how to fix the name
      setStart({ state: "invalid", error: NAME_RULE });
      return;
    }
    if (isTaken(projectName)) {
      setStart({ state: "invalid", error: WORKSPACE_NAME_TAKEN });
      return;
    }

    setStart({ state: "creating" });
    onRunning?.(true);
    try {
      const { getDefaultFiles, defaultOpenFile } = PgFramework.get(framework);
      const { files } = await getDefaultFiles();
      await PgExplorer.createWorkspace(projectName, { files, defaultOpenFile });
    } catch (e) {
      onRunning?.(false);
      // A name taken meanwhile (another tab, a sync) is the field's to say,
      // as before Start, and not reported: our code did nothing wrong. It is
      // still a start that failed, counted and passed on like one
      if (e instanceof WorkspaceNameTakenError) {
        log.warn("name taken meanwhile", { context: { framework } });
        newProjectTelemetry.track("new_project_start_failed", { framework });
        setStart({ state: "invalid", error: WORKSPACE_NAME_TAKEN });
        onFailed?.(WORKSPACE_NAME_TAKEN);
        return;
      }
      // A template over a limit is the explorer refusing on purpose, and its
      // message is shown below; anything else is a failure to hear about
      if (e instanceof ExplorerLimitError) {
        log.warn("refused by a project limit", {
          context: { framework, limit: e.message },
        });
      } else {
        log.error(e, { report: true, context: { framework } });
      }
      newProjectTelemetry.track("new_project_start_failed", { framework });
      const error =
        e instanceof Error ? e.message : "Could not create the project";
      setStart({ state: "failed", error });
      onFailed?.(error);
      return;
    }

    // The project exists from here on: nothing below may call it a failure
    onRunning?.(false);
    newProjectTelemetry.track("new_project_started", { framework });
    setStart({ state: "idle" });
    try {
      onStarted?.();
    } catch (e) {
      log.error(e, { report: true, context: { framework, after: "started" } });
    }
  };

  return (
    <BaseStartFromScratch
      frameworks={offered.map((f) => ({
        name: f.name,
        icon: f.icon,
        circle: f.circleImage,
      }))}
      framework={framework}
      onFramework={setFramework}
      name={name}
      onName={(next) => {
        setName(next);
        if (start.state === "creating") return;
        // Said as it is typed, so Start is never pressed on a taken name
        setStart(
          isTaken(next.trim())
            ? { state: "invalid", error: WORKSPACE_NAME_TAKEN }
            : { state: "idle" }
        );
      }}
      placeholder={framework ? defaultName(framework) : "project name"}
      start={start}
      held={held}
      onStart={create}
    />
  );
};

export default StartFromScratch;
