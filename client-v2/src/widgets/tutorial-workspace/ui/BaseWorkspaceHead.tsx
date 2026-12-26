import {
  RiArrowDownSLine,
  RiBookOpenFill,
  RiBookOpenLine,
  RiFolderFill,
  RiFolderLine,
  RiMoreFill,
  RiMoreLine,
  RiPushpinFill,
  RiPushpinLine,
  RiTerminalFill,
  RiTerminalLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Menu } from "@solana/ui/menu";
import { Popover } from "@solana/ui/popover";
import { Tooltip } from "@solana/ui/tooltip";
import type { CSSProperties, FC, ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";

import {
  EditorTab,
  EditorTabClose,
  EditorTabLabel,
  EditorTabs,
  EditorTabTrigger,
} from "@/shared/ds/editor-tabs";
import { Kbd } from "@/shared/ds/kbd";
import { COARSE_HIT } from "@/shared/lib/hit-area";
import { FILES_TOGGLE } from "@/shared/lib/tree-dock";
import { cn } from "@/shared/lib/utils";

import type { TreeSource } from "../model/telemetry";
import type { DocTab, TreeRow } from "../model/tree";
import BaseFileTreeList from "./BaseFileTreeList";

const BookIcon = icon(RiBookOpenLine, RiBookOpenFill);
const FolderIcon = icon(RiFolderLine, RiFolderFill);
const MoreIcon = icon(RiMoreLine, RiMoreFill);
const PinIcon = icon(RiPushpinLine, RiPushpinFill);
const TerminalIcon = icon(RiTerminalLine, RiTerminalFill);

/** The open tab on the code's own ground, without the coloured bar */
const TAB = "before:hidden data-active:bg-(--code-ground)";

export interface BaseWorkspaceHeadProps {
  /** The tabs, in the project's order, by path */
  tabs: string[];
  /** The open file's path, or null when no file is open. While
   * `docs.active` is set, this file keeps its tab but is not in front */
  active: string | null;
  onOpen: (path: string) => void;
  /** The open doc pages, after the files; each closes */
  docs: {
    tabs: readonly DocTab[];
    /** The page in front, by file; none while a file is */
    active?: string;
    onOpen: (file: string) => void;
    onClose: (file: string) => void;
  };
  tree: {
    /** The popover is up */
    open: boolean;
    /** The tree is docked beside the editor */
    docked: boolean;
    /** Wide enough to dock: the pin shows */
    canDock: boolean;
    rows: TreeRow[];
    /** Open or close the popover; a docked tree is undocked instead */
    onToggle: (via: TreeSource) => void;
    onClose: () => void;
    onPick: (path: string) => void;
    /** A doc page picked in the tree, by its Markdown file */
    onPickDoc: (file: string) => void;
    onDock: () => void;
  };
  /** The Call button, once the program is deployed (task 4.4) */
  call?: ReactNode;
  terminal: { open: boolean; onToggle: () => void };
  /** "⌘E" on a Mac, "Ctrl E" elsewhere */
  filesKey: string;
  /** "⌘J" on a Mac, "Ctrl J" elsewhere */
  terminalKey: string;
}

/** Whether the strip hides tabs past its left or right edge */
const useEdges = (strip: RefObject<HTMLDivElement | null>, count: number) => {
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((e) =>
        e.left === left && e.right === right ? e : { left, right }
      );
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", measure);
      ro.disconnect();
    };
  }, [strip, count]);
  return edges;
};

/**
 * A fade over the last 2rem at each edge that hides tabs. A mask reads only
 * alpha, so the opaque stops take the text colour: any opaque colour would do
 */
const fade = (edges: { left: boolean; right: boolean }) => {
  if (!edges.left && !edges.right) return undefined;
  const mask = `linear-gradient(to right, ${
    edges.left ? "transparent, currentColor 2rem" : "currentColor"
  }, ${
    edges.right ? "currentColor calc(100% - 2rem), transparent" : "currentColor"
  })`;
  return { maskImage: mask, WebkitMaskImage: mask } as CSSProperties;
};

const baseName = (path: string) => path.split("/").pop() ?? path;

/** A tool at the head's right end: its glyph alone, the name and key in the tip */
const Tool: FC<{
  label: string;
  keys: string;
  icon: ReactNode;
  pressed: boolean;
  onClick: () => void;
  files?: boolean;
}> = ({ label, keys, icon: glyph, pressed, onClick, files = false }) => (
  <Tooltip.Root>
    <Tooltip.Trigger
      delay={300}
      render={
        <Button
          variant="ghost"
          size="xs"
          icon={glyph}
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          {...(files ? { [FILES_TOGGLE]: "" } : {})}
          className={cn(
            COARSE_HIT,
            "text-subtle hover:text-strong",
            pressed && "bg-emphasized-selected text-strong"
          )}
        />
      }
    />
    <Tooltip.Portal>
      <Tooltip.Positioner side="bottom">
        <Tooltip.Popup>
          {label}
          <Kbd className="ms-2xs">{keys}</Kbd>
        </Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);

/**
 * «Dock beside the editor», at the dropdown's top right: `DockPin` of
 * `@/shared/lib/tree-dock` on the design system's parts, which the project's
 * tree keeps until it moves
 */
const DockPin: FC<{ onDock: () => void }> = ({ onDock }) => (
  <div className="absolute top-1.5 end-1.5 z-10">
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <Button
            variant="ghost"
            size="xs"
            aria-label="Dock beside the editor"
            icon={<PinIcon aria-hidden="true" />}
            onClick={onDock}
            className="text-subtle hover:text-strong"
          />
        }
      />
      <Tooltip.Portal>
        <Tooltip.Positioner side="bottom">
          <Tooltip.Popup>Dock beside the editor</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  </div>
);

/** Whether an event's element, or where focus went, is what opens the tree */
const onFilesToggle = (event: Event) =>
  [event.target, (event as Partial<FocusEvent>).relatedTarget].some(
    (el) => el instanceof Element && el.closest(`[${FILES_TOGGLE}]`) !== null
  );

/**
 * The workspace head (prototype `WorkspaceTabs`): the file tabs, which never
 * close, then the doc tabs, which do (spec "Docs open as read-only tabs"),
 * then at the right end the Call slot, Files and Terminal. Files is
 * the tree's one way in: a popover off the tabs whose pin docks it beside
 * the editor. No Build, Deploy or Run here; those live in the chat.
 */
const BaseWorkspaceHead: FC<BaseWorkspaceHeadProps> = ({
  tabs,
  active,
  onOpen,
  docs,
  tree,
  call,
  terminal,
  filesKey,
  terminalKey,
}) => {
  const strip = useRef<HTMLDivElement>(null);
  const chevron = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const escaped = useRef(false);
  const count = tabs.length + docs.tabs.length;
  const edges = useEdges(strip, count);
  // A doc in front: the open file keeps its tab but not the front
  const isFileInFront = (tab: string) =>
    docs.active === undefined && tab === active;
  const shown = tree.open || tree.docked;
  // The tab in front, as the menu of every tab marks it
  let front = "";
  if (docs.active !== undefined) front = `doc:${docs.active}`;
  else if (active !== null) front = active;

  // The open tab is always in view, and so it stays as the strip narrows
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const bring = () =>
      el
        .querySelector<HTMLElement>("[data-active]")
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    bring();
    const ro = new ResizeObserver(bring);
    ro.observe(el);
    return () => ro.disconnect();
  }, [active, docs.active, count]);

  return (
    <div
      data-ds
      data-testid="tutorial-workspace-head"
      className="flex h-11 shrink-0 items-stretch border-b border-separator bg-canvas"
    >
      <Popover.Root
        open={tree.open}
        onOpenChange={(open, details) => {
          if (open) return;
          // A press on what opens the tree is not also one outside it
          if (
            (details.reason === "outside-press" ||
              details.reason === "focus-out") &&
            onFilesToggle(details.event)
          ) {
            details.cancel();
            return;
          }
          if (details.reason === "escape-key") escaped.current = true;
          tree.onClose();
        }}
      >
        <EditorTabs
          ref={strip}
          style={fade(edges)}
          className="h-full min-w-0 flex-1 border-b-0!"
        >
          {tabs.map((tab) => (
            <EditorTab
              key={tab}
              active={isFileInFront(tab)}
              className={cn(TAB, "shrink-0 px-0!")}
            >
              <EditorTabTrigger
                className={cn("gap-1.5 px-3", isFileInFront(tab) && "pr-0.5")}
                onClick={() => onOpen(tab)}
              >
                <EditorTabLabel>{baseName(tab)}</EditorTabLabel>
              </EditorTabTrigger>
              {/* The tree from beside the open file's name, to step back
                  from client.ts to lib.rs; it turns over while shown */}
              {isFileInFront(tab) && (
                <Tooltip.Root>
                  <Tooltip.Trigger
                    delay={300}
                    render={
                      <button
                        ref={chevron}
                        type="button"
                        aria-label="Files"
                        aria-haspopup="dialog"
                        aria-expanded={shown}
                        onClick={() => tree.onToggle("tab")}
                        {...{ [FILES_TOGGLE]: "" }}
                        className={cn(
                          COARSE_HIT,
                          "me-2xs grid size-6 shrink-0 place-items-center rounded-control-sm text-subtle outline-none transition-colors hover:text-strong focus-visible:focus-ring"
                        )}
                      />
                    }
                  >
                    <RiArrowDownSLine
                      aria-hidden="true"
                      className={cn(
                        "size-icon-sm motion-reduce:transition-none",
                        shown
                          ? "rotate-180 [transition:rotate_var(--motion-collapse-in)]"
                          : "[transition:rotate_var(--motion-collapse-out)]"
                      )}
                    />
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Positioner side="bottom">
                      <Tooltip.Popup>
                        Files
                        <Kbd className="ms-2xs">{filesKey}</Kbd>
                      </Tooltip.Popup>
                    </Tooltip.Positioner>
                  </Tooltip.Portal>
                </Tooltip.Root>
              )}
            </EditorTab>
          ))}
          {docs.tabs.map((doc) => (
            <EditorTab
              key={`doc:${doc.file}`}
              active={doc.file === docs.active}
              className={cn(TAB, "shrink-0 pl-0!")}
            >
              <EditorTabTrigger
                className="gap-1.5 pl-3"
                onClick={() => docs.onOpen(doc.file)}
              >
                <BookIcon aria-hidden="true" className="text-subtle" />
                <EditorTabLabel>{doc.title}</EditorTabLabel>
              </EditorTabTrigger>
              <EditorTabClose
                aria-label={`Close ${doc.title}`}
                onClick={() => docs.onClose(doc.file)}
                className={COARSE_HIT}
              />
            </EditorTab>
          ))}
        </EditorTabs>
        {/* A sheet out of the workspace's corner: flush under the head's
            line, square there, rounded only at its free corner */}
        <Popover.Portal>
          <Popover.Positioner
            anchor={strip}
            side="bottom"
            align="start"
            sideOffset={1}
          >
            <Popover.Popup
              ref={sheet}
              aria-label="Files"
              // Focus lands on the open file, not on the pin
              initialFocus={() =>
                sheet.current?.querySelector<HTMLElement>(
                  '[aria-selected="true"]'
                ) ?? false
              }
              // Focus goes back to the chevron after Esc, and stays put
              // otherwise
              finalFocus={() => {
                const to = escaped.current && chevron.current;
                escaped.current = false;
                return to || false;
              }}
              className="relative w-64 max-w-none rounded-none rounded-ee-card border-e border-b border-separator bg-canvas p-2xs shadow-none"
            >
              {tree.canDock && <DockPin onDock={tree.onDock} />}
              <BaseFileTreeList
                rows={tree.rows}
                onPick={tree.onPick}
                onPickDoc={tree.onPickDoc}
              />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {/* Every tab, when the strip cannot show them all */}
      {(edges.left || edges.right) && (
        <Menu.Root>
          <Menu.Trigger
            render={
              <Button
                variant="ghost"
                size="xs"
                icon={<MoreIcon aria-hidden="true" />}
                aria-label={`All tabs, ${count}`}
                className="my-auto ms-0.5 shrink-0 text-subtle hover:text-strong data-popup-open:bg-emphasized-selected data-popup-open:text-strong"
              />
            }
          />
          <Menu.Portal>
            <Menu.Positioner align="end">
              <Menu.Popup className="max-h-80 min-w-56">
                <Menu.RadioGroup value={front}>
                  <Menu.GroupLabel>Open tabs · {count}</Menu.GroupLabel>
                  {tabs.map((tab) => {
                    const at = tab.lastIndexOf("/");
                    return (
                      <Menu.RadioItem
                        key={tab}
                        value={tab}
                        closeOnClick
                        onClick={() => onOpen(tab)}
                      >
                        <Menu.RadioItemIndicator />
                        <span className="truncate type-mono-xs">
                          {tab.slice(at + 1)}
                        </span>
                        {at > 0 && (
                          <span className="ms-auto ps-md type-body-xs text-subtle">
                            {tab.slice(0, at)}
                          </span>
                        )}
                      </Menu.RadioItem>
                    );
                  })}
                  {docs.tabs.map((doc) => (
                    <Menu.RadioItem
                      key={`doc:${doc.file}`}
                      value={`doc:${doc.file}`}
                      closeOnClick
                      onClick={() => docs.onOpen(doc.file)}
                    >
                      <Menu.RadioItemIndicator />
                      <span className="truncate">{doc.title}</span>
                      <span className="ms-auto ps-md type-body-xs text-subtle">
                        Docs
                      </span>
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      )}
      <div className="ms-auto flex shrink-0 items-center gap-2xs pe-xs">
        {call}
        <Tool
          label="Files"
          keys={filesKey}
          icon={<FolderIcon aria-hidden="true" />}
          pressed={shown}
          onClick={() => tree.onToggle("button")}
          files
        />
        <Tool
          label="Terminal"
          keys={terminalKey}
          icon={<TerminalIcon aria-hidden="true" />}
          pressed={terminal.open}
          onClick={terminal.onToggle}
        />
      </div>
    </div>
  );
};

export default BaseWorkspaceHead;
