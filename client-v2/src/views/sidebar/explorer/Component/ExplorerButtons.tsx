import type { RemixiconComponentType } from "@remixicon/react";
import {
  RiArrowGoBackLine,
  RiCollapseDiagonalLine,
  RiFileAddFill,
  RiFileAddLine,
  RiFolderAddFill,
  RiFolderAddLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import type { FC } from "react";

import { AsyncButton } from "@/shared/ds/async-button";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { PgExplorer, PgRouter } from "../../../../utils";
import { CreateItem } from "./Modals";
import { useCreateItem } from "./useCreateItem";

const NewFileIcon = icon(RiFileAddLine, RiFileAddFill);
const NewFolderIcon = icon(RiFolderAddLine, RiFolderAddFill);

const ExplorerButtons = () => (
  // Muted at rest; the ghost button's hover brings the strong colour
  <div className="flex justify-end gap-2xs px-xs py-xs [&_button]:text-subtle">
    <NewItemButton
      Icon={NewFileIcon}
      title="New file"
      failureAction="add a file"
    />
    <NewItemButton
      Icon={NewFolderIcon}
      title="New folder"
      failureAction="add a folder"
    />
    <CreateItem />
    <CollapseAllButton />
    {PgExplorer.isTemporary && <GoBackButton />}
  </div>
);

interface ButtonProps {
  Icon: RemixiconComponentType;
  title: string;
  /** What did not happen when the click fails, completing "Could not …" */
  failureAction: string;
}

const NewItemButton: FC<React.PropsWithChildren<ButtonProps>> = ({
  Icon,
  title,
  failureAction,
}) => {
  const { createItem } = useCreateItem();

  return (
    <AsyncButton
      onClick={createItem}
      onError={reportButtonFailure(failureAction)}
      variant="ghost"
      size="sm"
      title={title}
      aria-label={title}
      icon={<Icon aria-hidden />}
    />
  );
};

const CollapseAllButton = () => (
  <Button
    onClick={() => PgExplorer.collapseAllFolders()}
    variant="ghost"
    size="sm"
    title="Collapse folders"
    aria-label="Collapse folders"
    icon={<RiCollapseDiagonalLine aria-hidden />}
  />
);

const GoBackButton = () => (
  <AsyncButton
    onClick={() => PgRouter.navigate()}
    onError={reportButtonFailure("go back to your projects")}
    variant="ghost"
    size="sm"
    title="Go back to projects"
    // The button's name; without it `title` would rename the button
    aria-label="Go back to your project"
    icon={<RiArrowGoBackLine aria-hidden />}
  />
);

export default ExplorerButtons;
