import { useEffect, useState } from "react";

import { createLogger } from "@/shared/lib/logger";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import { PgExplorer, PgFramework } from "@/utils";
import { PgWorkspace } from "@/utils/explorer/workspace";

import type { IdlBuildMethod } from "../model/steps";
import { STEPS } from "../model/steps";
import type { ExportFailureReason, GuideSurface } from "../model/telemetry";
import { idlBuildGuideTelemetry } from "../model/telemetry";
import type {
  Availability,
  Download,
  Landing,
  TriggerSize,
} from "./BaseIdlBuildGuide";
import BaseIdlBuildGuide from "./BaseIdlBuildGuide";

const log = createLogger("idl-build-guide:ui");

const FAILURE_MESSAGES: Record<ExportFailureReason, string> = {
  "unknown-framework":
    "Could not tell this project's framework, so it was not exported.",
  "no-workspace": "Open a project to download it.",
  other: "Could not export the project.",
};

const failureReason = (error: unknown): ExportFailureReason => {
  if (PgFramework.isUnknownFramework(error)) return "unknown-framework";
  if (
    error instanceof Error &&
    error.message === PgWorkspace.errors.CURRENT_NOT_FOUND
  ) {
    return "no-workspace";
  }
  return "other";
};

/** Frameworks whose export `anchor idl build` cannot read: Native has no Anchor program, Seahorse ships Python and a placeholder `lib.rs` */
const COMING_SOON_FRAMEWORKS = ["Native", "Seahorse"];

/** An undetected framework keeps the guide available, so a detection miss never hides it */
const readAvailability = async (): Promise<Availability> => {
  const framework = await PgFramework.getFromFiles();
  return framework && COMING_SOON_FRAMEWORKS.includes(framework.name)
    ? "coming-soon"
    : "available";
};

/** Re-read on a workspace switch or a save, since either can change the framework */
const useAvailability = () => {
  const [availability, setAvailability] = useState<Availability>("available");

  useEffect(() => {
    let latest = 0;
    const refresh = async () => {
      const call = ++latest;
      try {
        const next = await readAvailability();
        if (call === latest) setAvailability(next);
      } catch (error) {
        log.warn("Could not tell the project's framework", {
          context: { error },
        });
      }
    };
    refresh();
    const switched = PgExplorer.onDidSwitchWorkspace(refresh);
    const saved = PgExplorer.onDidSaveFile(refresh);
    return () => {
      latest = -1;
      switched.dispose();
      saved.dispose();
    };
  }, []);

  return availability;
};

export interface IdlBuildGuideProps {
  /** The Flow stage the guide is opened from */
  surface: GuideSurface;
  /** Loads an IDL file into the browser; false when the file is not an IDL */
  onLoadIdl: (file: File) => Promise<boolean>;
  /** Takes the user to Interact once the IDL is loaded */
  onInteract: () => void;
  /**
   * The trigger's size: a stage's action row sets `lg`, as its other
   * buttons; Deploy's outlines are that row by default
   */
  size?: TriggerSize;
}

/** The guide, connected: the workspace export, telemetry, and the logger. */
const IdlBuildGuide = ({
  surface,
  onLoadIdl,
  onInteract,
  size = surface === "deploy" ? "lg" : "md",
}: IdlBuildGuideProps) => {
  const availability = useAvailability();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<IdlBuildMethod>("docker");
  const [download, setDownload] = useState<Download>({ state: "idle" });
  const [landing, setLanding] = useState<Landing>("waiting");

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setMethod("docker");
    setDownload({ state: "idle" });
    setLanding("waiting");
    idlBuildGuideTelemetry.track("idl_guide_opened", { surface });
  };

  const handleMethod = (next: IdlBuildMethod) => {
    setMethod(next);
    idlBuildGuideTelemetry.track("idl_guide_method_picked", { method: next });
  };

  const handleDownload = async () => {
    setDownload({ state: "idle" });
    try {
      await PgFramework.exportWorkspace({ convert: true });
    } catch (error) {
      const reason = failureReason(error);
      if (reason === "other") log.error(error, { report: true });
      else log.warn("Could not export the project", { context: { reason } });
      idlBuildGuideTelemetry.track("idl_guide_export_failed", { reason });
      setDownload({ state: "failed", message: FAILURE_MESSAGES[reason] });
      return;
    }
    idlBuildGuideTelemetry.track("idl_guide_project_downloaded", {});
  };

  const handleIdlFile = async (file: File) => {
    let isLoaded;
    try {
      isLoaded = await onLoadIdl(file);
    } catch (error) {
      reportButtonFailure("load the IDL")(error);
      return;
    }
    setLanding(isLoaded ? "loaded" : "refused");
    idlBuildGuideTelemetry.track(
      isLoaded ? "idl_guide_idl_loaded" : "idl_guide_idl_refused",
      {}
    );
  };

  return (
    <BaseIdlBuildGuide
      availability={availability}
      open={open}
      onOpenChange={handleOpenChange}
      method={method}
      onMethod={handleMethod}
      steps={STEPS[method]}
      download={download}
      onDownload={handleDownload}
      onCopied={(step) =>
        idlBuildGuideTelemetry.track("idl_guide_command_copied", {
          method,
          step,
        })
      }
      landing={landing}
      onIdlFile={handleIdlFile}
      onInteract={onInteract}
      size={size}
    />
  );
};

export default IdlBuildGuide;
