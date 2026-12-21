/* eslint-disable unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94 */
import {
  RiArrowDownSLine,
  RiBookOpenFill,
  RiBookOpenLine,
  RiFileCodeFill,
  RiFileCodeLine,
} from "@remixicon/react";
import { icon } from "@solana/ui/icon";
import type { FC, KeyboardEvent } from "react";

import { cn } from "@/shared/lib/utils";

import type { TreeRow } from "../model/tree";
import { moveFocus } from "../model/tree";

const BookIcon = icon(RiBookOpenLine, RiBookOpenFill);
const FileCodeIcon = icon(RiFileCodeLine, RiFileCodeFill);

/** One row's shape, the navigation's: 28 px, 13 px, the glyph in a 16 px box */
const ROW =
  "flex h-control-xs w-full items-center gap-xs rounded-control-sm px-xs text-start type-body-xs whitespace-nowrap outline-none transition-colors hover:bg-emphasized-hover hover:text-strong focus-visible:focus-ring-inset motion-reduce:transition-none";

/** A row on the phone: a fingertip tall, at the sheet's reading size */
const TALL = "h-11 type-control-md";

/** A level's indent: a folder's caret (12) and the gap after it (8) */
const STEP_PX = 20;

const indentOf = (depth: number) => ({
  paddingLeft: `${8 + depth * STEP_PX}px`,
});

type FileRow = Extract<TreeRow, { kind: "file" }>;
type DocRow = Extract<TreeRow, { kind: "doc" }>;
type FolderRow = Extract<TreeRow, { kind: "folder" }>;

/**
 * The rows as the tree nests them: each folder with its files, the root's
 * files, then the `Docs` folder with its pages
 */
const groups = (rows: TreeRow[]) => {
  const out: { folder: FolderRow | null; files: (FileRow | DocRow)[] }[] = [];
  for (const row of rows) {
    const last = out[out.length - 1];
    if (row.kind === "folder") out.push({ folder: row, files: [] });
    else if (row.depth > 0 && last?.folder) last.files.push(row);
    else out.push({ folder: null, files: [row] });
  }
  return out;
};

export interface BaseFileTreeListProps {
  rows: TreeRow[];
  /** The tree's accessible name; "Files" unless it lists only a part */
  label?: string;
  /** The phone's rows: a fingertip tall (44 px) at 15 px */
  tall?: boolean;
  onPick: (path: string) => void;
  /** A doc page picked, by its Markdown file */
  onPickDoc: (file: string) => void;
}

/**
 * The tutorial's files by folder (prototype `FileTreeList`). The open file
 * is marked, the live step's file carries a dot, and a file a later step
 * creates says so and cannot be picked. The `Docs` folder comes last, its
 * pages opening as tabs that close. ↑ and ↓ move between the files and pages;
 * Enter is the row's own button. A folder is an expanded treeitem owning a
 * group of its files, so the tree holds treeitems only.
 */
const BaseFileTreeList: FC<BaseFileTreeListProps> = ({
  rows,
  label = "Files",
  tall = false,
  onPick,
  onPickDoc,
}) => {
  // Every row, folders' labels included, in `rows`' order: `moveFocus` counts
  // in that order and never lands on a label
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const stops = [
      ...e.currentTarget.querySelectorAll<HTMLElement>("[data-tree-row]"),
    ];
    const at = stops.findIndex((b) => b === document.activeElement);
    const to = moveFocus(rows, at, e.key);
    if (to === null) return;
    e.preventDefault();
    stops[to]?.focus();
  };

  const fileRow = (row: FileRow) => {
    const waiting = row.waiting !== null;
    return (
      <button
        key={row.path}
        type="button"
        role="treeitem"
        data-tree-row
        data-file={row.path}
        aria-selected={row.open}
        disabled={waiting}
        // The docked tree is narrow enough to cut the note short
        title={waiting ? `Created in step ${row.waiting}` : undefined}
        onClick={() => onPick(row.path)}
        style={indentOf(row.depth)}
        className={cn(
          ROW,
          tall && TALL,
          "relative disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-subtle",
          row.open ? "bg-emphasized-selected text-strong" : "text-subtle"
        )}
      >
        <FileCodeIcon
          aria-hidden="true"
          className="size-icon-sm shrink-0 text-subtle"
        />
        {/* The name keeps its letters; the note beside it gives way */}
        <span className="max-w-[60%] shrink-0 truncate">{row.name}</span>
        {/* Not there yet, said once in words: no fade, no lock */}
        {waiting && (
          <span className="ms-auto min-w-0 truncate ps-md type-body-xs text-subtle">
            Created in step {row.waiting}
          </span>
        )}
        {row.live && (
          <span
            role="img"
            aria-label="This step's file"
            className="ms-auto size-1.5 shrink-0 rounded-full bg-brand"
          />
        )}
      </button>
    );
  };

  const docRow = (row: DocRow) => (
    <button
      key={`doc:${row.file}`}
      type="button"
      role="treeitem"
      data-tree-row
      data-doc={row.file}
      aria-selected={row.open}
      onClick={() => onPickDoc(row.file)}
      style={indentOf(row.depth)}
      className={cn(
        ROW,
        tall && TALL,
        row.open ? "bg-emphasized-selected text-strong" : "text-subtle"
      )}
    >
      <BookIcon
        aria-hidden="true"
        className="size-icon-sm shrink-0 text-subtle"
      />
      <span className="min-w-0 truncate">{row.name}</span>
    </button>
  );
  const row = (r: FileRow | DocRow) =>
    r.kind === "doc" ? docRow(r) : fileRow(r);

  return (
    <div
      role="tree"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="flex flex-col gap-px"
    >
      {groups(rows).map((group) =>
        group.folder ? (
          <div
            key={`folder:${group.folder.name}`}
            role="treeitem"
            aria-selected={false}
            aria-expanded="true"
            aria-label={group.folder.name}
            className="flex flex-col gap-px"
          >
            <div
              data-tree-row
              aria-hidden="true"
              style={indentOf(group.folder.depth)}
              className={cn(
                ROW,
                tall && "h-control-md type-control-md",
                "cursor-default text-subtle hover:bg-transparent hover:text-subtle"
              )}
            >
              <RiArrowDownSLine className="size-icon-xs shrink-0" />
              {group.folder.name}
            </div>
            <div role="group" className="flex flex-col gap-px">
              {group.files.map(row)}
            </div>
          </div>
        ) : (
          group.files.map(row)
        )
      )}
    </div>
  );
};

export default BaseFileTreeList;
