import {
  RiCheckboxCircleFill,
  RiCloseLine,
  RiErrorWarningFill,
  RiErrorWarningLine,
  RiMoreFill,
  RiMoreLine,
} from "@remixicon/react";
import { mergeClass, withClass } from "@solana/ui/class-name";
import { Collapsible } from "@solana/ui/collapsible";
import { icon } from "@solana/ui/icon";
import { List } from "@solana/ui/list";
import { Menu } from "@solana/ui/menu";
import type * as React from "react";

import { LIST_ITEM_BUTTON, LIST_TITLE_BUTTON } from "./stretched-title";

/*
 * "Get set up": the few things a new workspace needs, as a
 * card in the sidebar, folded to its title when you want it out of the way
 * and gone once every step is done. The DS Collapsible underneath, with the old kit's part names and
 * `data-slot`s (`@/shared/ui/setup-list`), which the e2e specs read.
 */

function SetupList({
  className,
  ...props
}: React.ComponentProps<typeof Collapsible.Root>) {
  return (
    <Collapsible.Root
      data-slot="setup-list"
      // A filled card (the DS Card's `filled` surface and corners): the title
      // heads it, and the steps sit straight on it, 4px inside at the sides
      // (and at the foot, from the steps' panel). No padding on top: the title
      // row is the whole strip above the steps (`SetupListHeader`)
      className={withClass(
        "group/setup-list flex flex-col rounded-card bg-emphasized px-1",
        className
      )}
      {...props}
    />
  );
}

/*
 * The title row: the title, and Dismiss at its end. The strip from the card's
 * top to the steps, 40px, both centred in it (the design lead's, 2 Dec):
 * the menu's 32px trigger leaves 4px above and below it, the card's own 4px
 * at its side, so it sits evenly in the corner.
 * The title starts 12px in (16 from the card's edge), on the steps' icons
 */
function SetupListHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="setup-list-header"
      className={mergeClass(
        "relative flex h-10 items-center justify-between gap-0.5 ps-3",
        className
      )}
      {...props}
    />
  );
}

/*
 * The card's title, and the fold: the DS Collapsible's trigger, its label
 * then its turning chevron (the design lead's, 2 Dec), in the account row's
 * name's type. With `total`, the count follows the title after a dot, a size
 * smaller and grey, as the account row's line is: "Get set up · 1 of 3"
 */
/**
 * The title stretched over its row, in the account row's name's type; its
 * chevron the DS's own, plain, right after the words (the design lead's)
 */
const TITLE =
  "min-w-0 flex-1 type-control-sm text-strong after:absolute after:inset-0 after:rounded-t-card after:content-[''] [&>svg]:text-subtle";

function SetupListTitle({
  className,
  children,
  done,
  total,
  ...props
}: Omit<React.ComponentProps<typeof Collapsible.Trigger>, "className"> & {
  className?: string;
  done?: number;
  total?: number;
}) {
  return (
    <Collapsible.Trigger
      data-slot="setup-list-title"
      // Stretched over the title row (the design lead's, 2 Dec): a press
      // anywhere on it folds or unfolds, the menu's button aside
      className={mergeClass(TITLE, className)}
      {...props}
    >
      {children}
      {total !== undefined && (
        <span
          data-slot="setup-list-count"
          // The dot with the same gap either side as the trigger keeps between
          // its parts (the design lead's)
          className="inline-flex items-center gap-2xs type-body-xs text-[12px] leading-4 text-subtle"
        >
          <span aria-hidden="true">·</span>
          <span>
            {done ?? 0} of {total}
          </span>
        </span>
      )}
    </Collapsible.Trigger>
  );
}

const MoreIcon = icon(RiMoreLine, RiMoreFill);

/*
 * The card's own menu at the title row's end (⋯): Dismiss, for now its one
 * item (the design lead's, 2 Dec). Built as the projects' menu is
 * (`BaseProjectList`), so the two match: its trigger the small control's
 * height (32px) with the icon in its grey, brighter when pointed at or open;
 * the menu's rows follow that height (`follow-trigger`), 192px wide, beside
 * the sidebar
 */
function SetupListMenu({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Menu.Root>
      <Menu.Trigger
        data-slot="setup-list-menu"
        aria-label="More for Get set up"
        // Over the title's stretched press area
        className="relative z-1 grid h-control-sm aspect-square shrink-0 place-items-center rounded-control-sm type-control-sm text-subtle transition-colors hover:text-strong focus-visible:focus-ring-inset data-popup-open:text-strong [&_svg]:size-icon-sm"
      >
        <MoreIcon aria-hidden />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="right" align="start">
          <Menu.Popup className="w-48">
            <Menu.Item onClick={onDismiss}>
              <RiCloseLine aria-hidden />
              Dismiss
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/*
 * The rows between a sidebar item's 32px and the List's own 48px (the design
 * lead's: 48 and the List's 20px icons too big beside the nav, 32 too tight):
 * a large control's height, 40, no padding above and below, the item's gap,
 * and icons at the small icon size. Set from the list, whose selectors outrank the List's own row and
 * media rules; the DS lets a part's caller replace only its type and colour.
 */
const ROWS = [
  "[&>[data-slot=setup-list-item]]:h-control-lg [&>[data-slot=setup-list-item]]:min-h-0 [&>[data-slot=setup-list-item]]:py-0 [&>[data-slot=setup-list-item]]:gap-xs",
  "[&_[data-slot=setup-list-icon]_svg]:size-icon-sm",
  // A row's hover fill and focus ring in the card's corners less its 4px
  // padding, so they sit concentric in it (the design lead's, 2 Dec)
  "[&>[data-slot=setup-list-item]]:before:rounded-[calc(var(--radius-card)-var(--spacing))] [&_[data-list-title]]:after:rounded-[calc(var(--radius-card)-var(--spacing))]",
].join(" ");

/*
 * The steps: a DS List with its lines between rows, straight on the card (the
 * design lead's, 2 Dec: no card inside the card), `inset` since the card's
 * 4px is its padding. In the panel, which animates its height and so keeps no
 * padding of its own.
 */
function SetupListContent({
  className,
  children,
  "aria-label": label = "Get set up",
  ...props
}: Omit<React.ComponentProps<typeof Collapsible.Panel>, "className"> & {
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <Collapsible.Panel {...props}>
      <List.Root
        inset
        aria-label={label}
        data-slot="setup-list-content"
        // The card's 4px at its foot, inside the panel: folded, the card is
        // its title strip alone, the title centred in it
        className={mergeClass(`pb-1 ${ROWS}`, className)}
      >
        {children}
      </List.Root>
    </Collapsible.Panel>
  );
}

/*
 * One step, a List row. A step to do has its title as a button
 * (`SetupListLabel` with `onClick`), which covers the row and rings it on
 * focus; on hover the row fills.
 */
function SetupListItem({
  className,
  status = "todo",
  ...props
}: React.ComponentProps<"li"> & { status?: "todo" | "done" | "warn" }) {
  return (
    <List.Item
      data-slot="setup-list-item"
      data-status={status}
      // The DS List's hover fill on a step to do, whose title is a button
      // (the design lead's, 2 Dec, in place of a chevron), with the lines
      // either side hidden as the DS hides them by a filled row
      className={mergeClass(`group/setup-item ${LIST_ITEM_BUTTON}`, className)}
      {...props}
    />
  );
}

/* The step's own icon: the row's media, bare (its size is the list's, `ROWS`) */
function SetupListIcon({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <List.Media
      data-slot="setup-list-icon"
      aria-hidden="true"
      // In the row's text colour, as the nav's icons are
      className={mergeClass("text-strong", className)}
      {...props}
    />
  );
}

/*
 * The step's name, the row's title: a button that runs the step when given an
 * `onClick`, plain text for a step that is done
 */
function SetupListLabel({
  className,
  children,
  onClick,
  "aria-label": label,
}: {
  className?: string;
  children: React.ReactNode;
  onClick?: () => void;
  "aria-label"?: string;
}) {
  return (
    <List.Content>
      <List.Title
        data-slot="setup-list-label"
        // The nav items' text (`Sidebar.Item`'s small control text), not the
        // List's body text, so the steps read at the nav's size
        className={mergeClass("type-control-sm", className)}
        render={
          onClick ? (
            <button
              type="button"
              aria-label={label}
              className={LIST_TITLE_BUTTON}
              onClick={onClick}
            />
          ) : undefined
        }
      >
        {children}
      </List.Title>
    </List.Content>
  );
}

/* The row's end: a value, then the step's state, side by side */
function SetupListEnd({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <List.End
      className={mergeClass("flex-row items-center gap-xs", className)}
      {...props}
    />
  );
}

/* The step's state, on the end line: a ticked circle once done, a warning
   when it needs you, nothing while it is to do. In the row's own colour, as
   its icons are (the design lead's call: no feedback colours on the icons).
   Each glyph follows the theme's icon style. */
// Always the filled circle with its check cut out (the design lead's), not the
// theme's line style
const DoneIcon = RiCheckboxCircleFill;
const WarnIcon = icon(RiErrorWarningLine, RiErrorWarningFill);
const GLYPH = "col-start-1 row-start-1 [&>svg]:size-icon-sm";

function SetupListIndicator({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="setup-list-indicator"
      aria-hidden="true"
      className={mergeClass(
        // `self-center`: the DS List's end aligns its items to the end
        // (`items-end`, which `mergeClass` keeps), which beside a value sat
        // the mark on the value's line foot, 2px under the row's middle
        "grid shrink-0 place-items-center self-center group-data-[status=todo]/setup-item:hidden",
        className
      )}
      {...props}
    >
      <span
        className={`${GLYPH} hidden group-data-[status=done]/setup-item:inline-flex`}
      >
        <DoneIcon />
      </span>
      <span
        className={`${GLYPH} hidden group-data-[status=warn]/setup-item:inline-flex`}
      >
        <WarnIcon />
      </span>
    </span>
  );
}

/* A value at the row's end, before its state: a login, an address, a badge */
function SetupListValue({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="setup-list-value"
      className={mergeClass(
        // A size under the step's label (the design lead's, 2 Dec)
        "shrink-0 self-center type-body-xs text-subtle [&_svg]:size-icon-sm",
        className
      )}
      {...props}
    />
  );
}

export {
  SetupList,
  SetupListContent,
  SetupListEnd,
  SetupListHeader,
  SetupListIcon,
  SetupListIndicator,
  SetupListItem,
  SetupListLabel,
  SetupListMenu,
  SetupListTitle,
  SetupListValue,
};
