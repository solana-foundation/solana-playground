import {
  RiAddLine,
  RiFolderFill,
  RiFolderLine,
  RiTerminalFill,
  RiTerminalLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Tooltip } from "@solana/ui/tooltip";
import type { ReactNode, RefCallback } from "react";

import {
  DockPin,
  FILES_TOGGLE,
  shouldKeepTreeOpen,
  TREE_SHEET,
} from "@/shared/lib/tree-dock";
import { cn } from "@/shared/lib/utils";
// The tree's dropdown stays on the old kit: the tree inside it (the
// explorer, its menus and rename fields) has not moved, and a Radix layer
// inside a Base UI popup would count its own presses as outside. It portals
// to the page, outside the head's scope
import { Popover, PopoverAnchor, PopoverContent } from "@/shared/ui/popover";

import type { BarToggle } from "./BaseStageBar";
import { BAR_CONTROL, BarTip } from "./BaseStageBar";

const FolderIcon = icon(RiFolderLine, RiFolderFill);
const TerminalIcon = icon(RiTerminalLine, RiTerminalFill);

/** The project tree's dropdown under the head, the tree not docked */
export interface EditorHeadTree {
  /** The dropdown is up; `body` is given exactly while it is */
  open: boolean;
  /** The code area is wide enough to dock: the pin shows */
  canDock: boolean;
  /** Escape or a press outside closed it */
  onClose: () => void;
  /** «Dock beside the editor» */
  onDock: () => void;
  /** A click inside the dropdown, by what it landed on (a file's pick closes it) */
  onClick: (target: EventTarget) => void;
  /** The tree, mounted only while the dropdown is up */
  body: ReactNode;
}

export interface BaseEditorHeadProps {
  /**
   * "Files": pressed while the tree shows, docked or as the dropdown; its
   * click undocks a docked tree, else opens or closes the dropdown
   */
  files: BarToggle;
  /** The tree's dropdown, anchored under the head */
  tree?: EditorHeadTree;
  /** The console's toggle */
  terminal: BarToggle;
  /**
   * Whether the tab row shows: only on the Write stage, since `Write` stays
   * mounted, hidden, on the others and its row would linger here
   */
  showTabs: boolean;
  /** Receives the element the tab row portals into (`editorHeadHost`) */
  hostRef: RefCallback<HTMLDivElement>;
  /** The files column's key as the user presses it (`keyLabel(FILES_KEY, os)`) */
  filesKey: string;
  /** The console's key as the user presses it (`keyLabel(CONSOLE_KEY, os)`) */
  terminalKey: string;
  /**
   * The bar's icons (`BaseBarControls`) after the toggles: in an open project
   * the head is the work's one bar, so Share and More live here
   */
  controls?: ReactNode;
  /**
   * The open project's name, set while the assistant is folded: its head
   * names the project, so with it away the work would be unnamed
   */
  title?: string;
  /** New file, the + after the tabs; drawn with the tab row */
  onNewFile?: () => void;
  /**
   * The stage tabs. Given, they head the work in a row of their own and the
   * toggles and the bar's icons sit at that row's end, the same on every
   * stage; the head under it holds the file tabs, and takes no height off
   * the Write stage. Without them (a stage-less frame) the toggles stay in
   * the head's own row
   */
  stageTabs?: ReactNode;
}

/**
 * A panel's toggle: an 18 px icon in a 32 px square, radius 8; its label
 * stays the same, so it says open with `aria-pressed`, drawn as the
 * selected fill
 */
const HeadToggle = ({
  id,
  label,
  hint,
  toggle,
  opensTree = false,
  children,
}: {
  id: string;
  label: string;
  hint: string;
  toggle: BarToggle;
  /** It opens the tree's dropdown, so a press on it is not outside that */
  opensTree?: boolean;
  children: ReactNode;
}) => (
  <Tooltip.Root>
    <Tooltip.Trigger
      render={
        <Button
          id={id}
          variant="ghost"
          size="xs"
          icon={children}
          className={BAR_CONTROL}
          aria-label={label}
          aria-pressed={toggle.open}
          onClick={toggle.onToggle}
          {...(opensTree ? { [FILES_TOGGLE]: "" } : {})}
        />
      }
    />
    <BarTip>{hint}</BarTip>
  </Tooltip.Root>
);

/**
 * The 44 px head over the files column and the stage (DES-205): the editor's
 * tab row on its left, the Files and Terminal toggles on its right. It sits
 * outside the files/center group, so opening the tree moves nothing in it.
 * An undocked tree drops under it as the tutorial's does: the same sheet,
 * with the pin that docks it while the code area is wide enough.
 */
const BaseEditorHead = ({
  files,
  tree,
  terminal,
  showTabs,
  hostRef,
  filesKey,
  terminalKey,
  controls,
  title,
  onNewFile,
  stageTabs,
}: BaseEditorHeadProps) => {
  const inStageRow = Boolean(stageTabs);
  // Nothing to draw in the head: its row shrinks to its line's anchor, which
  // the tree's dropdown still hangs from
  const isEmpty = inStageRow && !showTabs && !title;
  const cluster = (
    <div className="ms-auto flex shrink-0 items-center gap-1">
      <HeadToggle
        id="editor-head-files"
        label="Files"
        hint={`Files (${filesKey})`}
        toggle={files}
        opensTree
      >
        <FolderIcon aria-hidden />
      </HeadToggle>
      <HeadToggle
        id="editor-head-terminal"
        label="Terminal"
        hint={`Terminal (${terminalKey})`}
        toggle={terminal}
      >
        <TerminalIcon aria-hidden />
      </HeadToggle>
      {controls}
    </div>
  );
  return (
    <Popover
      open={tree?.open ?? false}
      onOpenChange={(open) => {
        if (!open) tree?.onClose();
      }}
    >
      <PopoverAnchor asChild>
        {/* The stage row and the head in one block, so the tree's dropdown hangs
        from the bottom of whichever the stage shows */}
        <div data-slot="work-header" className="flex shrink-0 flex-col">
          {inStageRow && (
            <div data-slot="stage-row" className="flex shrink-0 items-stretch">
              <div className="flex min-w-0 flex-1 [&>*]:flex-1">
                {stageTabs}
              </div>
              <div
                data-ds
                className="flex h-11 shrink-0 items-center border-b border-separator ps-2xs pe-xs"
              >
                {cluster}
              </div>
            </div>
          )}
          <div
            id="editor-head"
            data-slot="editor-head"
            data-ds
            className={cn(
              "flex shrink-0 items-center gap-1 bg-canvas pe-px",
              isEmpty ? "h-0 overflow-hidden" : "h-9 border-b border-separator"
            )}
          >
            {/* No display class of its own, so `hidden` takes it off the page. The
      row fills the head: the head draws the fill and the bottom line, so the
      row's own height and line would stack a second one under it. `#tabs` is
      `PgView.ids.TABS`, the id `components/Tabs` gives the row */}
            {title && (
              // The assistant's head's type, so the name reads the same in either place
              <span className="max-w-48 shrink-0 truncate ps-md pe-xs type-body-sm-strong text-strong">
                {title}
              </span>
            )}
            {/* Sized by its tabs, so the + follows the last one; it shrinks and
          scrolls once they outgrow the head */}
            <div
              ref={hostRef}
              hidden={!showTabs}
              className="min-w-0 self-stretch [&>#tabs]:h-full [&>#tabs]:border-b-0"
            />
            {showTabs && onNewFile && (
              <Tooltip.Root>
                <Tooltip.Trigger
                  render={
                    <Button
                      id="editor-head-new-file"
                      // It opens the tree too, so a press with the dropdown up
                      // keeps it up for the new file's field
                      {...{ [FILES_TOGGLE]: "" }}
                      variant="ghost"
                      size="xs"
                      icon={<RiAddLine aria-hidden />}
                      className={`${BAR_CONTROL} shrink-0`}
                      aria-label="New file"
                      onClick={onNewFile}
                    />
                  }
                />
                <BarTip>New file</BarTip>
              </Tooltip.Root>
            )}
            {!inStageRow && cluster}
          </div>
        </div>
      </PopoverAnchor>
      {/* The tree keeps its own scroll, so the sheet gives it a height and no
      padding of its own */}
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={0}
        aria-label="Files"
        className={cn(TREE_SHEET, "h-[min(32rem,70dvh)] overflow-hidden p-0")}
        // Focus stays where it was: the tree's rows take it on a click
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (shouldKeepTreeOpen(e.target)) e.preventDefault();
        }}
        onClick={(e) => tree?.onClick(e.target)}
      >
        {tree?.canDock && <DockPin onDock={tree.onDock} />}
        {tree?.body}
      </PopoverContent>
    </Popover>
  );
};

export default BaseEditorHead;
