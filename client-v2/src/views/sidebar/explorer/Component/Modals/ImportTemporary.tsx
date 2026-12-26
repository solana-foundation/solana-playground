import { useState } from "react";

import { trackImport } from "@/features/project-files";
import { FormError } from "@/shared/ds/form-error";
import { NameField } from "@/shared/ds/name-field";
import { DsModalFrame } from "@/widgets/overlays";

import { PgExplorer } from "../../../../../utils";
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
        <FormError data-testid="explorer-limit-error">{limitError}</FormError>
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
