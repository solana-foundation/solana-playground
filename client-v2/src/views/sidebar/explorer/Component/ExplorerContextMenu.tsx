import {
  RiDeleteBinFill,
  RiDeleteBinLine,
  RiFileAddFill,
  RiFileAddLine,
  RiFlaskFill,
  RiFlaskLine,
  RiFolderAddFill,
  RiFolderAddLine,
  RiHammerFill,
  RiHammerLine,
  RiPencilFill,
  RiPencilLine,
  RiPlayFill,
  RiPlayLine,
  RiRocketFill,
  RiRocketLine,
} from "@remixicon/react";
import { ContextMenu } from "@solana/ui/context-menu";
import { icon } from "@solana/ui/icon";
import type { ReactElement } from "react";
import type { FC } from "react";
import { useRef } from "react";

import { Kbd } from "@/shared/ds/kbd";
import { reportButtonFailure } from "@/shared/lib/report-button-failure";

import { PgExplorer, PgView } from "../../../../utils";
import type { useExplorerContextMenu } from "./useExplorerContextMenu";

const NewFileIcon = icon(RiFileAddLine, RiFileAddFill);
const NewFolderIcon = icon(RiFolderAddLine, RiFolderAddFill);
const RenameIcon = icon(RiPencilLine, RiPencilFill);
const DeleteIcon = icon(RiDeleteBinLine, RiDeleteBinFill);
const BuildIcon = icon(RiHammerLine, RiHammerFill);
const DeployIcon = icon(RiRocketLine, RiRocketFill);
const RunIcon = icon(RiPlayLine, RiPlayFill);
const TestIcon = icon(RiFlaskLine, RiFlaskFill);

/**
 * The menu drops the promise an `onClick` returns, so a run that fails would
 * be an unhandled rejection with nothing on screen; catch it into the same
 * handler the explorer's run buttons use.
 */
const telling = (run: () => Promise<unknown>, action: string) => () => {
  run().catch(reportButtonFailure(action));
};

type ExplorerContextMenuProps = Pick<
  ReturnType<typeof useExplorerContextMenu>,
  | "itemData"
  | "ctxNewItem"
  | "renameItem"
  | "deleteItem"
  | "runBuild"
  | "runDeploy"
  | "runClient"
  | "runClientFolder"
  | "runTest"
  | "runTestFolder"
  | "handleMenu"
>;

export const ExplorerContextMenu: FC<
  ExplorerContextMenuProps & {
    /** The area that opens the menu: it takes the trigger's place */
    children: ReactElement;
  }
> = ({
  itemData,
  ctxNewItem,
  renameItem,
  deleteItem,
  runBuild,
  runDeploy,
  runClient,
  runClientFolder,
  runTest,
  runTestFolder,
  handleMenu,
  children,
}) => {
  // Choosing New File or New Folder opens the inline input. The menu holds
  // focus while it is open and then returns it to the trigger on close, so
  // the input is focused once the menu has let go. Every other item keeps
  // the return to the trigger (a dialog moves the focus itself).
  const openedInput = useRef(false);
  const newItem = () => {
    openedInput.current = true;
    ctxNewItem();
  };

  return (
    <ContextMenu.Root
      onOpenChange={(open) => {
        if (open) openedInput.current = false;
        else PgExplorer.removeCtxSelectedEl();
      }}
    >
      <ContextMenu.Trigger
        render={children}
        onContextMenu={(ev) => {
          // The menu opens on its own handler unless it is told not to, and
          // the browser's menu stays shut too: no menu at all on the root
          // folder.
          if (!handleMenu(ev)) {
            ev.preventDefault();
            ev.preventBaseUIHandler();
          }
        }}
      />
      <ContextMenu.Portal>
        <ContextMenu.Positioner>
          <ContextMenu.Popup
            finalFocus={() => {
              if (!openedInput.current) return true;
              const input = document.querySelector<HTMLInputElement>(
                `#${PgView.ids.ROOT_DIR} input`
              );
              return input ?? true;
            }}
          >
            {itemData.isFolder && (
              <>
                <ContextMenu.Item onClick={newItem}>
                  <NewFileIcon aria-hidden />
                  New File
                  <Kbd className="ms-auto">ALT+N</Kbd>
                </ContextMenu.Item>
                <ContextMenu.Item onClick={newItem}>
                  <NewFolderIcon aria-hidden />
                  New Folder
                  <Kbd className="ms-auto">ALT+N</Kbd>
                </ContextMenu.Item>
              </>
            )}
            <ContextMenu.Item onClick={renameItem}>
              <RenameIcon aria-hidden />
              Rename
              <Kbd className="ms-auto">F2</Kbd>
            </ContextMenu.Item>
            <ContextMenu.Item className="text-danger" onClick={deleteItem}>
              <DeleteIcon aria-hidden />
              Delete
              <Kbd className="ms-auto">Del</Kbd>
            </ContextMenu.Item>
            {itemData.isProgramFolder && (
              <>
                <ContextMenu.Item onClick={telling(runBuild, "build")}>
                  <BuildIcon aria-hidden />
                  Build
                </ContextMenu.Item>
                <ContextMenu.Item onClick={telling(runDeploy, "deploy")}>
                  <DeployIcon aria-hidden />
                  Deploy
                </ContextMenu.Item>
              </>
            )}
            {itemData.isClient && (
              <ContextMenu.Item onClick={telling(runClient, "run the client")}>
                <RunIcon aria-hidden />
                Run
              </ContextMenu.Item>
            )}
            {itemData.isClientFolder && (
              <ContextMenu.Item
                onClick={telling(runClientFolder, "run the client")}
              >
                <RunIcon aria-hidden />
                Run All
              </ContextMenu.Item>
            )}
            {itemData.isTest && (
              <ContextMenu.Item onClick={telling(runTest, "run the test")}>
                <TestIcon aria-hidden />
                Test
              </ContextMenu.Item>
            )}
            {itemData.isTestFolder && (
              <ContextMenu.Item
                onClick={telling(runTestFolder, "run the tests")}
              >
                <TestIcon aria-hidden />
                Test All
              </ContextMenu.Item>
            )}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
};
