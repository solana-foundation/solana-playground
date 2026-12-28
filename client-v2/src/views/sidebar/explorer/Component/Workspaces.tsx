import {
  RiAddLine,
  RiDeleteBinFill,
  RiDeleteBinLine,
  RiEditFill,
  RiEditLine,
  RiFolderDownloadFill,
  RiFolderDownloadLine,
  RiFolderUploadFill,
  RiFolderUploadLine,
  RiGithubFill,
  RiGithubLine,
  RiInformationFill,
} from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import { icon } from "@solana/ui/icon";
import { Select } from "@solana/ui/select";
import type { ReactNode } from "react";
import { Fragment } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { createLogger } from "@/shared/lib/logger";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { useExplorer } from "../../../../hooks";
import { PgCommon, PgExplorer, PgTutorial, PgView } from "../../../../utils";
import {
  CreateWorkspace,
  DeleteWorkspace,
  ExportWorkspace,
  ImportFs,
  ImportGithub,
  ImportTemporary,
  RenameWorkspace,
} from "./Modals";

const EditIcon = icon(RiEditLine, RiEditFill);
const DeleteIcon = icon(RiDeleteBinLine, RiDeleteBinFill);
const GithubIcon = icon(RiGithubLine, RiGithubFill);
const ImportIcon = icon(RiFolderDownloadLine, RiFolderDownloadFill);
const ExportIcon = icon(RiFolderUploadLine, RiFolderUploadFill);

const Workspaces = () => {
  if (PgExplorer.isTemporary) return <TemporaryWarning />;

  return (
    <div className="mx-xs mt-2xl px-xs">
      <div className="mb-xs flex items-center justify-between">
        <div className="type-caption text-subtle uppercase">Projects</div>
        <WorkspaceButtons />
      </div>
      <WorkspaceSelect />
    </div>
  );
};

const WorkspaceButtons = () => {
  const handleCreate = () => PgView.setModal(CreateWorkspace);
  const handleRename = () => PgView.setModal(RenameWorkspace);
  const handleDelete = () => PgView.setModal(DeleteWorkspace);
  const handleGithub = () => PgView.setModal(ImportGithub);
  const handleFsImport = () => PgView.setModal(ImportFs);
  const handleFsExport = () => PgView.setModal(ExportWorkspace);

  return (
    <div className="ms-xs flex items-center gap-2xs">
      <WorkspaceButton
        onClick={handleCreate}
        title="Create"
        failureAction="create a project"
        icon={<RiAddLine aria-hidden />}
      />

      <WorkspaceButton
        onClick={handleRename}
        title="Rename"
        failureAction="rename the project"
        icon={<EditIcon aria-hidden />}
      />

      <WorkspaceButton
        onClick={handleDelete}
        title="Delete"
        failureAction="delete the project"
        icon={<DeleteIcon aria-hidden />}
        className="hover:text-danger"
      />

      <WorkspaceButton
        onClick={handleGithub}
        title="Import from Github"
        failureAction="open the GitHub import"
        icon={<GithubIcon aria-hidden />}
      />

      <WorkspaceButton
        onClick={handleFsImport}
        title="Import from local file system"
        failureAction="open the file import"
        icon={<ImportIcon aria-hidden />}
      />

      <WorkspaceButton
        onClick={handleFsExport}
        title="Export"
        failureAction="export the project"
        icon={<ExportIcon aria-hidden />}
      />
    </div>
  );
};

/** An icon button whose click opens a modal and waits for it to close.
    While it waits the spinner takes the icon's place, and the title stays
    its accessible name. */
export const WorkspaceButton = (
  props: Omit<
    React.ComponentProps<typeof AsyncButton>,
    "onError" | "variant" | "size" | "loadingText" | "icon"
  > & {
    title: string;
    icon: ReactNode;
    /** What did not happen when the click fails, completing "Could not …" */
    failureAction: string;
  }
) => {
  const { failureAction, ...rest } = props;
  return (
    <AsyncButton
      variant="ghost"
      size="sm"
      onError={reportButtonFailure(failureAction)}
      aria-label={props.title}
      {...rest}
    />
  );
};

const log = createLogger("explorer:workspaces");

export const WorkspaceSelect = () => {
  const explorer = useExplorer();

  const [tutorials, projects] = PgCommon.filterWithRemaining(
    explorer.allWorkspaceNames!,
    PgTutorial.isWorkspaceTutorial
  );

  const switchWorkspace = async (name: string) => {
    if (name === explorer.currentWorkspaceName) return;

    // Calling `PgExplorer.switchWorkspace` for both tutorial and
    // non-tutorial workspaces would be enough here, but we're manually
    // opening the tutorial when needed to avoid editor flickering i.e.
    // there is a small window just after the workspace switch, when the
    // editor has just enough time to open the new workspace, but the
    // `PgTutorial.open` has not yet run, which results in the user
    // briefly seeing the last opened file of the tutorial before the
    // loading screen kicks in.
    //
    // NOTE: If we ever add a loading transition for switching between
    // workspaces, or even a delay before opening new workspace files in
    // the editor, this check will no longer be necessary.
    if (PgTutorial.isWorkspaceTutorial(name)) await PgTutorial.open(name);
    else await PgExplorer.switchWorkspace(name);
  };

  const groups = [
    { label: "Projects", names: projects },
    { label: "Tutorials", names: tutorials },
  ].filter((group) => group.label === "Projects" || group.names.length > 0);
  // With the items, the trigger shows a name rather than the raw value
  const items = [...projects, ...tutorials].map((name) => ({
    value: name,
    label: name,
  }));

  return (
    <Select.Root
      items={items}
      value={explorer.currentWorkspaceName ?? ""}
      onValueChange={(name) => {
        if (name === null) return;
        switchWorkspace(name).catch((e) =>
          log.error(e, { report: true, context: { workspace: name } })
        );
      }}
    >
      <Select.Trigger aria-label="Project" className="w-full">
        <Select.Value />
        <Select.Icon />
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner>
          <Select.Popup>
            <Select.List>
              {groups.map((group, index) => (
                <Fragment key={group.label}>
                  {index > 0 && <Select.Separator />}
                  <Select.Group>
                    <Select.GroupLabel>{group.label}</Select.GroupLabel>
                    {group.names.map((name) => (
                      <Select.Item key={name} value={name}>
                        <Select.ItemIndicator />
                        <Select.ItemText>{name}</Select.ItemText>
                      </Select.Item>
                    ))}
                  </Select.Group>
                </Fragment>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
};

const TemporaryWarning = () => {
  const handleImport = () => PgView.setModal(ImportTemporary);

  return (
    // `data-temporary-warning`: the Flow view's left panel hides the
    // project picker in this position but must keep this warning and its
    // Import (`EXPLORER_CONTAINER` in `views/flow/left/LeftPanel.tsx`).
    // Keep it on this root: the rule matches Explorer's 1st child only.
    <div data-temporary-warning className="flex flex-col gap-md px-xs py-lg">
      <Alert.Root tone="info">
        <RiInformationFill aria-hidden />
        <Alert.Description className="type-body-sm">
          This is a temporary project, import it to persist changes.
        </Alert.Description>
      </Alert.Root>
      <AsyncButton
        variant="tertiary"
        onClick={handleImport}
        onError={reportButtonFailure("import the project")}
        startIcon={<ImportIcon aria-hidden />}
        className="w-full"
      >
        Import
      </AsyncButton>
    </div>
  );
};

export default Workspaces;
