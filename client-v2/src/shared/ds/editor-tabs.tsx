import { RiCloseLine } from "@remixicon/react";
import { mergeClass } from "@solana/ui/class-name";
import * as React from "react";

/*
 * The open files over the editor. The current one sits on a grey fill,
 * which is all that marks it. A tab whose menu is open keeps an edge while
 * the menu is up. Dragging to reorder belongs to the app (client-v2 uses
 * dnd-kit); this is how a tab looks and what it says. The parts keep the
 * old kit's names and `data-slot`s (`@/shared/ui/editor-tabs`), which the
 * e2e specs and the row's keyboard handling read.
 *
 * Drawn as the row draws them (`components/Tabs`), so nothing is overridden
 * from outside: `mergeClass` settles only type and colour, and two padding
 * or height classes on one element would be decided by the sheet's order.
 * The list scrolls inside the row, which draws the height, the fill and
 * the line; a tab's trigger takes its start padding, so a press anywhere up
 * to the close button selects it.
 */

function EditorTabs({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="editor-tabs"
      role="tablist"
      aria-label="Open files"
      className={mergeClass(
        "flex min-w-0 flex-1 items-stretch overflow-x-auto overflow-y-hidden [scrollbar-width:none]",
        className
      )}
      {...props}
    />
  );
}

const TabContext = React.createContext(false);

function EditorTab({
  className,
  active = false,
  menuOpen = false,
  ...props
}: React.ComponentProps<"div"> & { active?: boolean; menuOpen?: boolean }) {
  return (
    <TabContext.Provider value={active}>
      <div
        data-slot="editor-tab"
        data-active={active || undefined}
        data-menu-open={menuOpen || undefined}
        className={mergeClass(
          "group/editor-tab relative flex shrink-0 items-center border-e border-separator pe-2xs type-control-xs-strong text-subtle transition-colors hover:text-strong data-active:bg-emphasized data-active:text-strong data-menu-open:inset-ring data-menu-open:inset-ring-default",
          className
        )}
        {...props}
      />
    </TabContext.Provider>
  );
}

function EditorTabTrigger({
  className,
  ...props
}: React.ComponentProps<"button">) {
  const active = React.useContext(TabContext);
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-slot="editor-tab-trigger"
      className={mergeClass(
        "flex h-full min-w-0 items-center gap-xs ps-sm pe-1 outline-none focus-visible:focus-ring-inset [&_svg]:size-3 [&_svg]:shrink-0",
        className
      )}
      {...props}
    />
  );
}

function EditorTabLabel({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="editor-tab-label"
      className={mergeClass("max-w-40 truncate", className)}
      {...props}
    />
  );
}

/* Close shows on hover and on the current tab; always on a touch screen */
function EditorTabClose({
  className,
  ...props
}: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      data-slot="editor-tab-close"
      className={mergeClass(
        "relative grid size-4 place-items-center rounded-item text-subtle opacity-0 transition-colors after:absolute after:-inset-0.5 outline-none group-hover/editor-tab:opacity-100 group-data-active/editor-tab:opacity-100 hover:bg-emphasized-hover hover:text-strong focus-visible:opacity-100 focus-visible:focus-ring [@media(hover:none)]:opacity-100",
        className
      )}
      {...props}
    >
      <RiCloseLine aria-hidden className="size-3" />
    </button>
  );
}

export {
  EditorTab,
  EditorTabClose,
  EditorTabLabel,
  EditorTabs,
  EditorTabTrigger,
};
