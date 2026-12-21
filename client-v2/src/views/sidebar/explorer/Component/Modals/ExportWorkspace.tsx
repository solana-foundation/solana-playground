import {
  RiFolderUploadFill,
  RiFolderUploadLine,
  RiInformationFill,
} from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { icon } from "@solana/ui/icon";
import type { FC } from "react";
import { useEffect, useState } from "react";

import type { ConvertedExport, ProjectKind } from "@/features/project-export";
import {
  DEFAULT_KEYPAIR_PATH,
  exportAsIs,
  exportConverted,
  exportedEndpoint,
  isDownloadFailure,
  KEYPAIR_VARIABLE,
  readProjectKind,
  RPC_URL_VARIABLE,
} from "@/features/project-export";
import {
  trackExportAsIs,
  trackExported,
  trackExportFailed,
} from "@/features/project-files";
import { AsyncButton } from "@/shared/ds/async-button";
import { createLogger } from "@/shared/lib/logger";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";
import type { ModalPageProps } from "@/widgets/overlays";
import {
  DsModalFrame,
  modalPage,
  ModalPages,
  useModalId,
} from "@/widgets/overlays";

import Markdown from "../../../../../components/Markdown";
import { PgExplorer, PgFramework, PgView } from "../../../../../utils";

const log = createLogger("explorer:export-workspace");

const ExportIcon = icon(RiFolderUploadLine, RiFolderUploadFill);

interface ExportWorkspaceProps {
  /** Which workspace to export; defaults to the one the user is in */
  name?: string;
}

export const ExportWorkspace = ({ name }: ExportWorkspaceProps) => (
  <ModalPages
    name="export-workspace"
    defaultPage={modalPage(Default, { name })}
  />
);

type DefaultProps = ModalPageProps & ExportWorkspaceProps;

const Default: FC<React.PropsWithChildren<DefaultProps>> = ({
  setPage,
  name,
}) => {
  // Empty with no project named or open, which the export refuses
  const project = name ?? PgExplorer.currentWorkspaceName ?? "";
  const label = project || "the project";
  const id = useModalId();
  // The program copy shows until the project is read, and stays if the read
  // fails: the export reads the project again and reports its own failure
  const [kind, setKind] = useState<ProjectKind>("program");
  useEffect(() => {
    let current = true;
    // Another project's kind must not word this one's dialog
    setKind("program");
    readProjectKind(project).then(
      (read) => current && setKind(read),
      (e) => {
        // Only the copy is lost; the export itself says when it fails
        log.warn("could not read the project to word the dialog", {
          context: { error: String(e) },
        });
      }
    );
    return () => {
      current = false;
    };
  }, [project]);

  // The dialog counts its exports where they started (spec
  // `client-v2-project-files`, "An export is counted with where it started"):
  // a converted zip's outcome here, the plain one in `exportWithoutChanges`, so a
  // conversion that falls back counts once
  const convertAndExport = async () => {
    let exported: ConvertedExport;
    try {
      exported = await exportConverted(project);
    } catch (e) {
      // The zip itself failed: an export as is would fail the same way
      if (isDownloadFailure(e)) {
        trackExportFailed("dialog", e.profile);
        reportExportFailure(e);
        return;
      }
      // A project of no known framework is an expected outcome, noted; any
      // other conversion failure is the team's to hear of
      if (PgFramework.isUnknownFramework(e)) {
        log.warn("no framework to convert to; exporting as is");
      } else {
        log.error(e, { report: true, context: { step: "convert" } });
      }
      // Said only once the plain export has happened: when it fails too,
      // `exportWithoutChanges` says so instead
      if (await exportWithoutChanges()) {
        PgView.setToast(
          () => <span>Could not convert the layout; exported it as is.</span>,
          { options: { name: "export-convert-failed" } }
        );
      }
      return;
    }
    trackExported("dialog", exported);
    // Outside the `try`: a failure to show the README must not export twice
    setPage(modalPage(Readme, { readme: exported.readme }));
  };

  /**
   * Nothing downloaded: the user hears it and the team hears why. Not
   * rethrown: the button's `onError` (`reportButtonFailure`) logs
   * unreported, and its toast would say it a second time
   */
  const reportExportFailure = (e: unknown) => {
    log.error(e, { report: true, context: { step: "export" } });
    PgView.setToast(() => <span>Could not export {label}.</span>, {
      options: { name: "export-failed" },
    });
  };

  /** Whether the project downloaded */
  const exportWithoutChanges = async () => {
    try {
      await trackExportAsIs(() => exportAsIs(project), "dialog");
    } catch (e) {
      reportExportFailure(e);
      return false;
    }
    PgView.closeModal(null, id);
    return true;
  };

  return (
    <DsModalFrame
      name="export-workspace"
      title={`Export ${label}`}
      // No field to land on, so the header's Close would take the focus
      openFocus="dialog"
    >
      <div className="flex flex-col gap-lg">
        {kind === "no-program" ? (
          <>
            <p className="type-body-sm-strong text-strong">
              Make it a Node project?
            </p>

            <p className="type-body-xs text-subtle">
              Playground runs <Code>client/</Code> and <Code>tests/</Code> in
              the browser, where it provides <Code>pg.connection</Code> and{" "}
              <Code>pg.wallet</Code>.
            </p>

            <p className="type-body-xs text-subtle">
              Converting adds <Code>package.json</Code>,{" "}
              <Code>tsconfig.json</Code> and run scripts.{" "}
              <Code>pg.connection</Code> connects to{" "}
              <Code>{RPC_URL_VARIABLE}</Code>, or to{" "}
              <Code>{exportedEndpoint()}</Code>, and <Code>pg.wallet</Code>{" "}
              reads <Code>{KEYPAIR_VARIABLE}</Code>, or{" "}
              <Code>{DEFAULT_KEYPAIR_PATH}</Code>.
            </p>
          </>
        ) : (
          <>
            <p className="type-body-sm-strong text-strong">
              Convert the project layout?
            </p>

            <p className="type-body-xs text-subtle">
              Playground uses a different layout than the framework's default
              layout.
            </p>

            <p className="type-body-xs text-subtle">
              To make the project work locally, playground can make the
              necessary conversion before exporting.
            </p>
          </>
        )}

        <Alert.Root tone="info">
          <RiInformationFill aria-hidden />
          <Alert.Description className="type-body-sm">
            Conversion may involve modifying JS/TS code to make the code work in
            local Node environment.
          </Alert.Description>
        </Alert.Root>

        <div className="flex flex-wrap gap-2xs">
          <AsyncButton
            type="button"
            variant="primary"
            endIcon={<ExportIcon aria-hidden />}
            onClick={convertAndExport}
            onError={reportButtonFailure("export the project")}
          >
            Convert and export
          </AsyncButton>
          <AsyncButton
            type="button"
            variant="tertiary"
            endIcon={<ExportIcon aria-hidden />}
            onClick={exportWithoutChanges}
            onError={reportButtonFailure("export the project")}
          >
            Export without changes
          </AsyncButton>
        </div>
      </div>
    </DsModalFrame>
  );
};

/** A name from the project's files, in the mono face */
const Code = ({ children }: { children: React.ReactNode }) => (
  <code className="type-mono-xs text-strong">{children}</code>
);

type ReadmeProps = ModalPageProps & {
  /** Markdown text */
  readme: string;
};

const Readme: FC<React.PropsWithChildren<ReadmeProps>> = ({ readme }) => (
  <DsModalFrame
    name="export-workspace"
    title
    buttonProps={{ text: "Continue" }}
  >
    <Markdown>{readme}</Markdown>
  </DsModalFrame>
);
