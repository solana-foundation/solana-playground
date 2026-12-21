import { RiInformationFill } from "@remixicon/react";
import { Alert } from "@solana/ui/alert";
import type { FC } from "react";
import { useState } from "react";

import { trackImport, trackImportFailure } from "@/features/project-files";
import { FormError } from "@/shared/ds/form-error";
import { NameField } from "@/shared/ds/name-field";
import { DsModalFrame } from "@/widgets/overlays";

import UploadArea from "../../../../../components/UploadArea";
import { useMounted } from "../../../../../hooks";
import type { ImportedFile, TupleFiles } from "../../../../../utils";
import { PgExplorer, PgFramework, PgView } from "../../../../../utils";
import { IMPORTED } from "./imported";
import { useLimitRefusal } from "./useLimitRefusal";

interface ImportFsProps {
  name?: string;
  files?: TupleFiles;
  importError?: string;
  /**
   * Runs once a project is imported here, or in the dialog this one opens
   * again when it was closed while the files were read
   */
  onImported?: () => void;
}

export const ImportFs: FC<React.PropsWithChildren<ImportFsProps>> = (props) => {
  // Handle user input
  const [name, setName] = useState(props.name ?? "");
  const [files, setFiles] = useState(props.files);
  const [nameError, setNameError] = useState("");
  const [importError, setImportError] = useState(props.importError ?? "");
  const { limitError, guard } = useLimitRefusal();

  const mounted = useMounted();

  const onDrop = async (userFiles: ImportedFile[]) => {
    try {
      const pgFiles = await PgFramework.importFiles(userFiles);

      // Closed while the files were read: open it again with them
      if (!mounted.current) {
        PgView.setModal(
          <ImportFs name={name} files={pgFiles} onImported={props.onImported} />
        );
      } else {
        setFiles(pgFiles);
        setImportError("");
      }
    } catch (e) {
      trackImportFailure("files", e);
      // Something thrown that is not an `Error` must still say it failed
      const message =
        e instanceof Error && e.message
          ? e.message
          : "Could not read the files.";
      if (!mounted.current) {
        PgView.setModal(
          <ImportFs
            name={name}
            importError={message}
            onImported={props.onImported}
          />
        );
      } else {
        setImportError(message);
      }
    }
  };

  return (
    <DsModalFrame
      name="import-fs"
      title="Import project"
      buttonProps={{
        text: "Import",
        onSubmit: guard(async () => {
          await trackImport(
            () => PgExplorer.createWorkspace(name, { files }),
            "files"
          );
          props.onImported?.();
          return IMPORTED;
        }),
        disabled: !files || !!nameError || !!importError,
      }}
    >
      <div className="flex flex-col justify-center gap-lg">
        <FormError data-testid="explorer-limit-error">{limitError}</FormError>
        <NameField
          autoFocus
          label="Project name"
          value={name}
          onChange={(ev) => setName(ev.target.value)}
          validator={PgExplorer.isWorkspaceNameValid}
          error={nameError}
          setError={setNameError}
          placeholder="my local project..."
        />

        <UploadArea
          onDrop={onDrop}
          error={importError}
          filesLength={files?.length}
          text="Drop a program or a workspace"
        />

        <Alert.Root tone="info">
          <RiInformationFill aria-hidden />
          <Alert.Description className="type-body-sm">
            You can drag & drop a Cargo workspace directory.
          </Alert.Description>
        </Alert.Root>
      </div>
    </DsModalFrame>
  );
};
