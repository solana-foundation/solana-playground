import { RiFileCodeLine } from "@remixicon/react";
import { type ReactNode, useState } from "react";
import rcompare from "semver/functions/rcompare";

import { useRenderOnChange } from "@/hooks";
import { PgFramework, PgSettings } from "@/utils";

import { closeNewProject, useNewProjectOpen } from "../model/dialog";
import type { OfferedFramework, ProjectStart } from "../model/telemetry";
import { newProjectTelemetry } from "../model/telemetry";
import {
  defaultName,
  isFramework,
  useProjectCreation,
} from "../model/use-project-creation";
import type { StartChoice } from "./BaseNewProjectDialog";
import BaseNewProjectDialog from "./BaseNewProjectDialog";
import SolanaMark from "./SolanaMark";

const CLIENT = "TypeScript client";

/** One line under each start's name */
const DESCRIPTIONS: Record<ProjectStart, string> = {
  Anchor: "A Rust program with the Anchor framework.",
  Native: "A Rust program with no framework.",
  [CLIENT]: "A script that talks to the cluster, with no program.",
};

/** Marks drawn in place of a framework's own icon, monochrome like the client's */
const MONOCHROME_ICONS: Partial<Record<OfferedFramework, ReactNode>> = {
  Native: <SolanaMark />,
};

/** A framework's icon in the dialog */
const iconOf = (name: OfferedFramework, icon: string) =>
  MONOCHROME_ICONS[name] ?? (
    <img src={icon} alt="" className="size-5 rounded-[4px]" />
  );

/** The frameworks, then the client, as the spec orders them */
const startsOf = (): StartChoice[] => [
  ...PgFramework.all.map((f) => ({
    name: f.name,
    description: DESCRIPTIONS[f.name],
    icon: iconOf(f.name, f.icon),
  })),
  {
    name: CLIENT,
    description: DESCRIPTIONS[CLIENT],
    icon: <RiFileCodeLine className="size-5" />,
  },
];

/**
 * A start's versions, newest first; `rcompare` throws on a version that is
 * not semver. A framework's template versions join them while
 * `experimental.unstable` is on, since only the unstable routes build them.
 */
const versionsOf = (start: ProjectStart) => {
  if (!isFramework(start)) return [];
  const { versions, unstableVersions } = PgFramework.get(start);
  const offered = PgSettings.experimental.unstable
    ? [...versions, ...unstableVersions]
    : [...versions];
  return offered.sort(rcompare);
};

export interface NewProjectDialogProps {
  /** A project was made and opened: a page the dialog was opened over closes */
  onCreated: () => void;
  /** "Follow a tutorial" was pressed: the Tutorials page opens */
  onFollowTutorial: () => void;
}

/**
 * The New project dialog, connected: `openNewProject` opens it, and
 * `useProjectCreation` makes the chosen start's project.
 */
const NewProjectDialog = ({
  onCreated,
  onFollowTutorial,
}: NewProjectDialogProps) => {
  const isOpen = useNewProjectOpen();
  const starts = startsOf();
  const first = starts[0].name;
  const [start, setStart] = useState<ProjectStart>(first);
  // The versions follow the setting while the dialog is mounted
  useRenderOnChange(PgSettings.onDidChangeExperimentalUnstable);
  const versions = versionsOf(start);
  // Only the user's pick is stored: until then, and when the setting no longer
  // offers it, the newest offered is chosen, so turning the setting on while
  // the dialog is closed still opens it on the newest template
  const [picked, setVersion] = useState<string | undefined>(undefined);
  const version =
    picked !== undefined && versions.includes(picked) ? picked : versions[0];
  const [name, setName] = useState("");
  const { creation, create, reset, checkName } = useProjectCreation(() => {
    close();
    onCreated();
  });
  const isCreating = creation.state === "creating";

  const handleStart = (next: ProjectStart) => {
    setStart(next);
    setVersion(undefined);
    if (!isCreating) checkName(name);
  };

  // Each open starts again from the first start and an empty name
  const close = () => {
    closeNewProject();
    handleStart(first);
    setName("");
    reset();
  };

  const handleOpenChange = (next: boolean) => {
    // A project being made finishes in the dialog, which says how it went
    if (!next && !isCreating) close();
  };

  const handleName = (next: string) => {
    setName(next);
    if (!isCreating) checkName(next);
  };

  const handleFollowTutorial = () => {
    // A late Create would close the Tutorials page this opens
    if (isCreating) return;
    newProjectTelemetry.track("new_project_tutorial_chosen", {});
    close();
    onFollowTutorial();
  };

  return (
    <BaseNewProjectDialog
      open={isOpen}
      onOpenChange={handleOpenChange}
      starts={starts}
      start={start}
      onStart={handleStart}
      versions={versions}
      version={version}
      onVersion={setVersion}
      name={name}
      onName={handleName}
      placeholder={defaultName(start)}
      creation={creation}
      onCreate={() => create({ start, version, name })}
      onFollowTutorial={handleFollowTutorial}
    />
  );
};

export default NewProjectDialog;
