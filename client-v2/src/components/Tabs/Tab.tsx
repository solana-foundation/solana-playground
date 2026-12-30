import {
  RiBracesFill,
  RiBracesLine,
  RiFileCodeFill,
  RiFileCodeLine,
} from "@remixicon/react";
import { ContextMenu } from "@solana/ui/context-menu";
import { icon } from "@solana/ui/icon";
import type { ComponentPropsWithoutRef } from "react";
import { forwardRef, useCallback, useMemo, useRef, useState } from "react";

import { Kbd } from "@/shared/ds/kbd";

import { PgEditor, PgExplorer } from "../../utils";
import type { SortableItemCommonProps } from "../Dnd/Sortable";
import type { EditorTabDrag } from "./BaseEditorTab";
import { BaseEditorTab } from "./BaseEditorTab";

const ConfigFileIcon = icon(RiBracesLine, RiBracesFill);
const CodeFileIcon = icon(RiFileCodeLine, RiFileCodeFill);

/** A tab draws the design system's icons, as its Editor tabs block does: a
 * config file gets the braces, everything else the code file */
const isConfigFile = (path: string) => /\.(json|toml)$/i.test(path);

type SortableFlags = Partial<
  Pick<SortableItemCommonProps, "isDragging" | "isDragOverlay">
>;

interface TabProps
  extends Omit<ComponentPropsWithoutRef<"div">, "onSelect">,
    SortableFlags {
  path: string;
  index: number;
  /** The sortable's item component, handed back to every item */
  Item?: unknown;
  /** dnd-kit's sortable state, on the drag overlay only */
  sortable?: unknown;
}

const dragOf = ({
  isDragging,
  isDragOverlay,
}: SortableFlags): EditorTabDrag | undefined => {
  if (isDragOverlay) return "overlay";
  if (isDragging) return "source";
  return undefined;
};

const Tab = forwardRef<HTMLDivElement, TabProps>(
  (
    {
      path,
      index,
      // Props `Dnd.Sortable` spreads into every item. `Item` and `sortable`
      // (on the overlay) are not DOM attributes. `id` is one, but the
      // sortable's would replace the path the tab takes as its id
      Item: _Item,
      sortable: _sortable,
      id: _id,
      isDragging,
      isDragOverlay,
      ...props
    },
    ref
  ) => {
    const [isSelected, setIsSelected] = useState(false);
    /** The file open when the menu opened */
    const openBefore = useRef<string | undefined>(undefined);

    const fileName = useMemo(
      () => PgExplorer.getItemNameFromPath(path),
      [path]
    );

    const changeTab = useCallback(() => PgExplorer.openFile(path), [path]);

    const closeFile = useCallback(() => PgExplorer.closeFile(path), [path]);

    const closeOthers = useCallback(() => {
      PgExplorer.tabs
        .filter((tabPath) => tabPath !== path)
        .forEach((tabPath) => PgExplorer.closeFile(tabPath));
    }, [path]);

    const closeToTheRight = useCallback(() => {
      const tabIndex = PgExplorer.tabs.findIndex((tabPath) => tabPath === path);
      PgExplorer.tabs
        .slice(tabIndex + 1)
        .forEach((tabPath) => PgExplorer.closeFile(tabPath));
    }, [path]);

    const closeAll = useCallback(() => {
      // Clone the tabs before closing because `PgExplorer.closeFile` mutates
      // the existing tabs array
      [...PgExplorer.tabs].forEach((tabPath) => PgExplorer.closeFile(tabPath));
    }, []);

    return (
      <ContextMenu.Root
        onOpenChange={(open) => {
          setIsSelected(open);
          if (open)
            openBefore.current = PgExplorer.currentFilePath ?? undefined;
        }}
      >
        <ContextMenu.Trigger
          render={
            <BaseEditorTab
              ref={ref}
              path={path}
              name={fileName}
              icon={
                isConfigFile(path) ? (
                  <ConfigFileIcon aria-hidden />
                ) : (
                  <CodeFileIcon aria-hidden />
                )
              }
              current={path === PgExplorer.currentFilePath}
              menuOpen={isSelected}
              onSelect={changeTab}
              onClose={closeFile}
              drag={dragOf({ isDragging, isDragOverlay })}
              {...props}
            />
          }
        />
        <ContextMenu.Portal>
          <ContextMenu.Positioner>
            <ContextMenu.Popup
              finalFocus={() => {
                // An item that closed the open file opened the next one, and
                // the editor takes no focus from an open menu
                const openNow = PgExplorer.currentFilePath;
                if (!openNow || openNow === openBefore.current) return true;
                PgEditor.focus();
                return false;
              }}
            >
              <ContextMenu.Item onClick={closeFile}>
                Close
                <Kbd className="ms-auto">Alt+W</Kbd>
              </ContextMenu.Item>
              {PgExplorer.tabs.length > 1 && (
                <ContextMenu.Item onClick={closeOthers}>
                  Close others
                </ContextMenu.Item>
              )}
              {PgExplorer.tabs.length - 1 > index && (
                <ContextMenu.Item onClick={closeToTheRight}>
                  Close to the right
                </ContextMenu.Item>
              )}
              <ContextMenu.Item onClick={closeAll}>Close all</ContextMenu.Item>
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    );
  }
);

export default Tab;
