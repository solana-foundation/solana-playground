import { RiAlertFill } from "@remixicon/react";
import type { FC } from "react";

import { DsModalFrame } from "@/widgets/overlays";

import { PgExplorer } from "../../../../../utils";

interface ReplaceItemProps {
  fromPath: string;
  toPath: string;
}

export const ReplaceItem: FC<React.PropsWithChildren<ReplaceItemProps>> = ({
  fromPath,
  toPath,
}) => {
  const itemName = PgExplorer.getItemNameFromPath(toPath);

  const replaceItem = async () => {
    await PgExplorer.renameItem(fromPath, toPath, {
      skipNameValidation: true,
      override: true,
    });
  };

  return (
    <DsModalFrame
      name="replace-item"
      title
      buttonProps={{
        text: "Replace",
        onSubmit: replaceItem,
      }}
    >
      <div className="flex items-center justify-center gap-lg">
        <RiAlertFill
          aria-hidden
          className="size-icon-lg shrink-0 text-warning"
        />
        <div className="flex flex-col gap-xs">
          <span className="type-body-sm-strong text-strong">
            '{itemName}' already exists. Do you want to replace it?
          </span>
          <span className="type-body-xs text-subtle">
            This action is irreversible.
          </span>
        </div>
      </div>
    </DsModalFrame>
  );
};
