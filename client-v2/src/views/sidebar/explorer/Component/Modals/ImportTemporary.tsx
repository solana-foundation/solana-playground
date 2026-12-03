import { useState } from "react";

import { trackImport } from "@/features/project-files";
import { DsModalFrame } from "@/widgets/overlays";

import { PgExplorer } from "../../../../../utils";
import { LimitError } from "./LimitError";
import { NameField } from "./name-field";
import { useLimitRefusal } from "./useLimitRefusal";

export const ImportTemporary = () => {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const { limitError, guard } = useLimitRefusal();

  const importTemporary = async () => {
    await trackImport(
      () => PgExplorer.createWorkspace(name, { fromTemporary: true }),
      "temporary"
    );
  };

  return (
    <DsModalFrame
      name="import-temporary"
      title
      buttonProps={{
        text: "Import",
        onSubmit: guard(importTemporary),
        disabled: !!error,
      }}
    >
      <div className="flex flex-col gap-md">
        <LimitError>{limitError}</LimitError>
        <NameField
          autoFocus
          label="Project name"
          value={name}
          onChange={(ev) => setName(ev.target.value)}
          validator={PgExplorer.isWorkspaceNameValid}
          error={error}
          setError={setError}
          placeholder="project name..."
        />
      </div>
    </DsModalFrame>
  );
};
