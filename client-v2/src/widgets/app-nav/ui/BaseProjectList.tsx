import type { RemixiconComponentType } from "@remixicon/react";
import {
  RiCheckLine,
  RiCornerDownLeftLine,
  RiDeleteBinFill,
  RiDeleteBinLine,
  RiDownloadLine,
  RiFileCopyLine,
  RiFolderFill,
  RiFolderLine,
  RiGraduationCapFill,
  RiGraduationCapLine,
  RiMore2Fill,
  RiMore2Line,
  RiPencilFill,
  RiPencilLine,
  RiPushpinFill,
  RiPushpinLine,
  RiShareFill,
  RiShareLine,
  RiUnpinFill,
  RiUnpinLine,
} from "@remixicon/react";
import { Field } from "@solana/ui/field";
import { icon } from "@solana/ui/icon";
import { Input } from "@solana/ui/input";
import { Menu } from "@solana/ui/menu";
import { Sidebar } from "@solana/ui/sidebar";
import type { KeyboardEvent } from "react";
import { useId, useRef, useState } from "react";

import type { SyncMarker } from "@/features/persistence";
import { StatusDot } from "@/shared/ds/status-dot";

import type { ProjectAction } from "../model/project-action";
import type { LessonProgress, ProjectEntry } from "../model/project-entries";

type Via = "click" | "key";

export interface BaseProjectListProps {
  /** Projects and started lessons, in one list as the prototype draws it */
  projects: ProjectEntry[];
  /** The names are still being read from browser storage: skeleton rows, no entries */
  loading: boolean;
  /** The open workspace's name, or `undefined` when none is open */
  current: string | undefined;
  /** The entry whose row is the rename field, or `undefined` */
  renaming: string | undefined;
  /** What is wrong with the name typed into the rename field, or `undefined` */
  renameError: string | undefined;
  // eslint-disable-next-line max-params -- the prop contract ProjectList implements; currying it reaches past this file
  onAction: (entry: ProjectEntry, action: ProjectAction, via: Via) => void;
  /** The rename field changed; lets the owner clear a stale error */
  onRenameChange: (value: string) => void;
  onRenameCommit: (entry: ProjectEntry, value: string) => void;
  onRenameCancel: () => void;
}

/** The prototype's key for each item; `pin` stands for Pin or Unpin */
const KEYS: Record<string, ProjectAction> = {
  o: "open",
  p: "pin",
  r: "rename",
  d: "duplicate",
  e: "export",
  g: "share-gist",
  Backspace: "delete",
  Delete: "delete",
};

/** A lesson is recognised by its workspace name, so it cannot be renamed */
const LESSON_ACTIONS: ReadonlySet<ProjectAction> = new Set([
  "open",
  "pin",
  "unpin",
  "export",
  "share-gist",
  "delete",
]);

/**
 * Whether a row offers an action, given whether it is the open project's.
 * Share works on the open project's files (Spec 05), so only the open row
 * offers it.
 */
const isAllowedFor =
  (isCurrent: boolean) => (entry: ProjectEntry, action: ProjectAction) =>
    (!entry.isLesson || LESSON_ACTIONS.has(action)) &&
    (action !== "share-gist" || isCurrent);

const FolderGlyph = icon(RiFolderLine, RiFolderFill);
const LessonGlyph = icon(RiGraduationCapLine, RiGraduationCapFill);
const MoreIcon = icon(RiMore2Line, RiMore2Fill);
const PinIcon = icon(RiPushpinLine, RiPushpinFill);
const UnpinIcon = icon(RiUnpinLine, RiUnpinFill);
const RenameIcon = icon(RiPencilLine, RiPencilFill);
const ShareIcon = icon(RiShareLine, RiShareFill);
const DeleteIcon = icon(RiDeleteBinLine, RiDeleteBinFill);

const pinAction = (entry: ProjectEntry): ProjectAction =>
  entry.pinned ? "unpin" : "pin";

/**
 * The navigation's projects, lessons among them, as the prototype draws
 * them: a row per workspace with the folder glyph (a lesson's with the
 * tutorial glyph, Spec 11), the open one marked, pinned ones with a pin, and
 * a menu of its actions whose letters work while it is open. Three skeleton
 * rows stand in while the names load, so no empty list flashes first. With
 * no projects the group is not drawn at all, label included: Home and the
 * nav's own items are the ways in. Draws only what it is given;
 * `ProjectList` connects it.
 */
const BaseProjectList = (props: BaseProjectListProps) => (
  <Group label="Projects" entries={props.projects} list={props} />
);

export default BaseProjectList;

/** Keys for the loading rows, three as Spec 11's "List loading" state draws */
const SKELETON_ROWS = ["first", "second", "third"];

const Group = ({
  label,
  entries,
  list,
}: {
  label: string;
  entries: ProjectEntry[];
  list: BaseProjectListProps;
}) => {
  const labelId = useId();
  // eslint-disable-next-line unicorn/no-null -- a component renders nothing with null, not undefined
  if (!list.loading && entries.length === 0) return null;
  return (
    <Sidebar.Group data-sidebar="group" aria-labelledby={labelId}>
      <Sidebar.GroupLabel data-sidebar="group-label" id={labelId}>
        {label}
      </Sidebar.GroupLabel>
      {list.loading && SKELETON_ROWS.map((row) => <SkeletonRow key={row} />)}
      {!list.loading &&
        entries.map((entry) =>
          list.renaming === entry.name ? (
            <RenameField key={entry.name} entry={entry} list={list} />
          ) : (
            <Row key={entry.name} entry={entry} list={list} />
          )
        )}
    </Sidebar.Group>
  );
};

/**
 * A row's place and height while the names load, so the list does not jump
 * when they arrive: an icon's square and a line of text, in the surface's
 * own fill, breathing as the design system's progress does
 */
const SkeletonRow = () => (
  <div
    aria-hidden
    data-sidebar="menu-skeleton"
    className="flex h-control-sm items-center gap-xs ps-sm pe-sm animate-[ds-progress-pulse_var(--timing-skeleton)_var(--easing-ease)_infinite]"
  >
    <span className="size-icon-sm shrink-0 rounded-item bg-emphasized" />
    <span className="h-3 w-3/5 rounded-item bg-emphasized" />
  </div>
);

const Row = ({
  entry,
  list,
}: {
  entry: ProjectEntry;
  list: BaseProjectListProps;
}) => {
  const [open, setOpen] = useState(false);
  // Rename swaps the row for a field that takes focus; the menu handing
  // focus back to its trigger on close would blur the field at once
  const keepFocus = useRef(false);
  const markerId = useId();
  const progressId = useId();
  // The marker and the progress describe the row and leave its name alone:
  // the row is found by its name
  const describedBy =
    [entry.marker && markerId, entry.progress && progressId]
      .filter(Boolean)
      .join(" ") || undefined;
  const isCurrent = entry.name === list.current;
  const Glyph = entry.isLesson ? LessonGlyph : FolderGlyph;

  // As the old menu's `onCloseAutoFocus`: a close that began a rename gives
  // focus to the field, and the flag is spent by that one close whether or
  // not anything animates (reduced motion runs no transition)
  const handleFinalFocus = () => {
    const isRenaming = keepFocus.current;
    keepFocus.current = false;
    return !isRenaming;
  };

  const handleOpenChange = (next: boolean) => {
    // A flag the last close left unspent must not reach this menu's close
    if (next) keepFocus.current = false;
    setOpen(next);
  };

  const run = (action: ProjectAction, via: Via) => {
    if (!isAllowedFor(isCurrent)(entry, action)) return;
    keepFocus.current = action === "rename";
    setOpen(false);
    list.onAction(entry, action, via);
  };

  // Ahead of the menu's typeahead, which would only move focus to the item
  // whose label starts with the letter
  const handleKeyDown = (event: KeyboardEvent) => {
    // A letter in either case: under Shift or Caps Lock, D is what the
    // item's hint shows; named keys (Backspace, Delete) are matched as named
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const action = KEYS[key];
    if (!action || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    run(action === "pin" ? pinAction(entry) : action, "key");
  };

  return (
    <div className="group/row relative">
      <Sidebar.Item
        data-sidebar="menu-button"
        render={<button type="button" />}
        selected={isCurrent}
        className="w-full"
        aria-describedby={describedBy}
        onClick={() => list.onAction(entry, "open", "click")}
      >
        <Glyph data-glyph={entry.isLesson ? "lesson" : "project"} />
        <span className="cap-trim">{entry.name}</span>
        {(entry.pinned || entry.marker || entry.progress) && (
          // Hidden from the row's name, which is the project's name alone;
          // `aria-describedby` reads the marker and the progress by id. Under
          // the pointer it steps aside (design sync 4.21) and the name takes
          // its room
          <span
            aria-hidden
            className="ms-auto flex shrink-0 items-center gap-xs type-body-xs text-subtle group-hover/row:hidden group-has-data-popup-open/row:hidden"
          >
            {entry.marker && <Marker id={markerId} marker={entry.marker} />}
            {entry.progress && (
              <Progress id={progressId} progress={entry.progress} />
            )}
            {entry.pinned && (
              <span title="Pinned" className="grid">
                <PinIcon aria-hidden className="size-icon-xs" />
              </span>
            )}
          </span>
        )}
        {/* The menu's place on the end line, kept so the name and the marker
            stop short of it */}
        <span aria-hidden className="size-icon-sm shrink-0" />
      </Sidebar.Item>
      <Menu.Root open={open} onOpenChange={handleOpenChange}>
        {/* The open project's stays in view, as the prototype draws it; the
            others show on hover. The row's own height (`h-control-sm`) in the
            small control's text, as a DS button is: the menu's rows follow
            a trigger they find by its `h-control-*`, and take its text */}
        <Menu.Trigger
          data-sidebar="menu-action"
          aria-label={`Actions for ${entry.name}`}
          className={`absolute end-[calc(var(--padding-sm)-(var(--size-control-sm)-var(--size-icon-sm))/2)] top-1/2 grid h-control-sm aspect-square -translate-y-1/2 place-items-center rounded-control-sm type-control-sm text-subtle transition-colors hover:text-strong focus-visible:focus-ring-inset data-popup-open:text-strong [&_svg]:size-icon-sm ${
            isCurrent
              ? ""
              : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100"
          }`}
        >
          <MoreIcon />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner side="right" align="start">
            <Menu.Popup
              className="w-48"
              onKeyDown={handleKeyDown}
              finalFocus={handleFinalFocus}
            >
              <Item
                icon={RiCornerDownLeftLine}
                hint="O"
                onSelect={() => run("open", "click")}
              >
                Open
              </Item>
              <Item
                icon={entry.pinned ? UnpinIcon : PinIcon}
                hint="P"
                onSelect={() => run(pinAction(entry), "click")}
              >
                {entry.pinned ? "Unpin" : "Pin"}
              </Item>
              <Menu.Separator />
              {!entry.isLesson && (
                <>
                  <Item
                    icon={RenameIcon}
                    hint="R"
                    label={`Rename ${entry.name}`}
                    onSelect={() => run("rename", "click")}
                  >
                    Rename
                  </Item>
                  <Item
                    icon={RiFileCopyLine}
                    hint="D"
                    onSelect={() => run("duplicate", "click")}
                  >
                    Duplicate
                  </Item>
                </>
              )}
              <Item
                icon={RiDownloadLine}
                hint="E"
                onSelect={() => run("export", "click")}
              >
                Export as zip
              </Item>
              {isCurrent && (
                <Item
                  icon={ShareIcon}
                  hint="G"
                  label={`Share ${entry.name}`}
                  onSelect={() => run("share-gist", "click")}
                >
                  Share
                </Item>
              )}
              <Menu.Separator />
              <Item
                icon={DeleteIcon}
                hint={"\u232B" /* the Backspace symbol */}
                label={`Delete ${entry.name}`}
                destructive
                onSelect={() => run("delete", "click")}
              >
                Delete
              </Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
};

/** Spec 02's words for each marker */
const MARKER_TEXT: Record<SyncMarker, string> = {
  "this-browser": "This browser",
  "not-synced": "Not synced",
};

/**
 * Where a project's work lives, when the account does not hold it. Spec 02
 * names the words, not the look: quiet text where the pin sits, so the row's
 * action keeps its place, and "Not synced" with a warning dot
 */
const Marker = ({ id, marker }: { id: string; marker: SyncMarker }) => (
  <span
    id={id}
    data-sync-marker={marker}
    className="flex items-center gap-xs whitespace-nowrap"
  >
    {marker === "not-synced" && <StatusDot variant="warning" />}
    {MARKER_TEXT[marker]}
  </span>
);

/**
 * A lesson's place as "3 of 5", the way the tutorial list and the catalogue
 * card write it, or a check once it is finished. The digits and
 * the check are for the eye and hidden from screen readers; the words beside
 * them carry the id that describes the row, so the row keeps its name
 */
const Progress = ({
  id,
  progress,
}: {
  id: string;
  progress: LessonProgress;
}) => {
  if (progress.state === "completed") {
    return (
      <span data-lesson-progress="completed" title="Completed" className="grid">
        <RiCheckLine aria-hidden className="size-icon-xs" />
        <span id={id} className="sr-only">
          Completed
        </span>
      </span>
    );
  }
  return (
    <span data-lesson-progress="started">
      <span aria-hidden>{`${progress.page} of ${progress.pages}`}</span>
      <span id={id} className="sr-only">
        {`Page ${progress.page} of ${progress.pages}`}
      </span>
    </span>
  );
};

const Item = ({
  icon: Icon,
  hint,
  label,
  destructive,
  onSelect,
  children,
}: {
  icon: RemixiconComponentType | ReturnType<typeof icon>;
  hint: string;
  /** The accessible name, where the visible one would be ambiguous */
  label?: string;
  destructive?: boolean;
  onSelect: () => void;
  children: string;
}) => (
  <Menu.Item
    aria-label={label}
    className={destructive ? "text-danger" : undefined}
    onClick={onSelect}
  >
    <Icon aria-hidden />
    {children}
    <span aria-hidden className="ms-auto ps-lg type-body-xs text-subtle">
      {hint}
    </span>
  </Menu.Item>
);

const RenameField = ({
  entry,
  list,
}: {
  entry: ProjectEntry;
  list: BaseProjectListProps;
}) => {
  const [value, setValue] = useState(entry.name);
  // Enter and Escape end the edit; the blur that follows must not end it again
  const ended = useRef(false);

  const finish = (commit: boolean) => {
    ended.current = true;
    if (commit && value !== entry.name) list.onRenameCommit(entry, value);
    else list.onRenameCancel();
  };

  return (
    <Field.Root invalid={!!list.renameError}>
      <Input
        aria-label={`Rename ${entry.name}`}
        spellCheck={false}
        autoFocus
        size="sm"
        value={value}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => {
          ended.current = false;
          setValue(event.target.value);
          list.onRenameChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            finish(true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            finish(false);
          }
        }}
        onBlur={() => {
          if (ended.current) {
            ended.current = false;
            return;
          }
          finish(true);
        }}
      />
      <Field.Error match={!!list.renameError} role="alert">
        {list.renameError}
      </Field.Error>
    </Field.Root>
  );
};
