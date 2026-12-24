import type { FC } from "react";
import { useEffect, useRef, useState } from "react";

import { FormError } from "@/shared/ds/form-error";
import { NameField } from "@/shared/ds/name-field";
import { DsModalFrame } from "@/widgets/overlays";

import { PgCommon, PgExplorer } from "../../../../../utils";
import { useLimitRefusal } from "./useLimitRefusal";

interface RenameItemProps {
  path: string;
}

export const RenameItem: FC<React.PropsWithChildren<RenameItemProps>> = ({
  path,
}) => {
  const itemName = PgExplorer.getItemNameFromPath(path);
  const [newName, setNewName] = useState(itemName);
  const [error, setError] = useState("");
  const { limitError, guard } = useLimitRefusal();

  const rename = async () => {
    const newPath = PgCommon.joinPaths(
      PgExplorer.getParentPathFromPath(path),
      newName
    );
    await PgExplorer.renameItem(path, newPath);
  };

  // Select the file name without the extension on mount
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.setSelectionRange(0, inputRef.current.value.indexOf("."));
  }, []);

  return (
    <DsModalFrame
      name="rename-item"
      title={`Rename '${itemName}'`}
      buttonProps={{
        text: "Rename",
        onSubmit: guard(rename),
        disabled: !!error,
      }}
    >
      <div className="flex flex-col gap-md">
        <FormError data-testid="explorer-limit-error">{limitError}</FormError>
        <NameField
          ref={inputRef}
          autoFocus
          aria-label="Name"
          value={newName}
          onChange={(ev) => setNewName(ev.target.value)}
          validator={PgExplorer.isItemNameValid}
          error={error}
          setError={setError}
        />
      </div>
    </DsModalFrame>
  );
};
