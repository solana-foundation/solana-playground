import { RiArrowUpSLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { mergeClass } from "@solana/ui/class-name";
import * as React from "react";

/*
 * The console under the stage: a thin strip that says how the last run went,
 * and a well that opens above it. It folds by height, so the terminal inside
 * stays mounted and keeps its scroll: not the DS Collapsible, whose panel
 * leaves the page closed. The whole strip toggles; so does ⌘J or Ctrl J. The
 * parts, their `data-slot`s and their `data-state` keep the old kit's names
 * (`@/shared/ui/console-drawer`), which the e2e specs and the shell read.
 *
 * The strip is the design system's; the root and the well are layout only.
 * The caller opts the strip in (`data-ds`) and keeps the terminal out of the
 * scope: inside it the DS's text rules (its font and tracking) would reach
 * the terminal's own measuring.
 */

type Ctx = { open: boolean; setOpen: (open: boolean) => void; id: string };
const ConsoleDrawerContext = React.createContext<Ctx>({
  open: false,
  setOpen: () => {},
  id: "",
});

function ConsoleDrawer({
  className,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  hotkey = "j",
  contentId,
  ...props
}: React.ComponentProps<"div"> & {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** the key that, with ⌘ or Ctrl, opens and closes it; false for none */
  hotkey?: string | false;
  /** the well's id, when the app already names it; generated otherwise */
  contentId?: string;
}) {
  const [inner, setInner] = React.useState(defaultOpen);
  const open = openProp ?? inner;
  const generated = React.useId();
  const id = contentId ?? generated;
  const setOpen = React.useCallback(
    (next: boolean) => {
      setInner(next);
      onOpenChange?.(next);
    },
    [onOpenChange]
  );
  React.useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === hotkey) {
        e.preventDefault();
        setOpen(!open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkey, open, setOpen]);
  return (
    <ConsoleDrawerContext.Provider value={{ open, setOpen, id }}>
      <div
        data-slot="console-drawer"
        data-state={open ? "open" : "closed"}
        className={mergeClass(
          "group/console-drawer flex w-full flex-col-reverse overflow-hidden",
          className
        )}
        {...props}
      />
    </ConsoleDrawerContext.Provider>
  );
}

/*
 * The strip. A click anywhere on it toggles; the chevron is the real button.
 * The frame's bar is 28px with its top line, so the strip's controls are
 * 24px, under the DS's smallest button.
 */
function ConsoleDrawerBar({
  className,
  onClick,
  children,
  triggerLabel,
  ...props
}: React.ComponentProps<"div"> & {
  /** the chevron's accessible name, when the app has one of its own */
  triggerLabel?: string;
}) {
  const { open, setOpen, id } = React.useContext(ConsoleDrawerContext);
  return (
    <div
      data-slot="console-drawer-bar"
      onClick={(e) => {
        onClick?.(e);
        if (
          !e.defaultPrevented &&
          !(e.target as HTMLElement).closest("button,a,input")
        )
          setOpen(!open);
      }}
      className={mergeClass(
        "flex h-bar cursor-pointer items-center gap-xs border-t border-separator bg-page px-sm type-body-xs text-subtle select-none",
        className
      )}
      {...props}
    >
      {children}
      <Button
        data-slot="console-drawer-trigger"
        variant="ghost"
        size="xs"
        aria-expanded={open}
        aria-controls={id}
        aria-label={
          triggerLabel ?? (open ? "Close the terminal" : "Open the terminal")
        }
        onClick={() => setOpen(!open)}
        icon={
          <RiArrowUpSLine
            aria-hidden
            className="[transition:rotate_var(--motion-collapse-out)] group-data-[state=open]/console-drawer:[transition:rotate_var(--motion-collapse-in)] group-data-[state=open]/console-drawer:rotate-180"
          />
        }
        className="h-6 text-subtle hover:text-strong"
      />
    </div>
  );
}

/* How the last run went, in words beside the dot */
function ConsoleDrawerStatus({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="console-drawer-status"
      className={mergeClass(
        "flex min-w-0 items-center gap-2xs truncate",
        className
      )}
      {...props}
    />
  );
}

/* The end of the strip: the shortcut, Clear. Clear hides while it is closed */
function ConsoleDrawerActions({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="console-drawer-actions"
      className={mergeClass("ms-auto flex items-center gap-1", className)}
      {...props}
    />
  );
}

/*
 * The well. Its fill is the caller's: the terminal's surface, outside the
 * scope, where the DS's motion roles are not set either, so its height
 * snaps (the shell sets it anyway)
 */
function ConsoleDrawerContent({
  className,
  ...props
}: React.ComponentProps<"div">) {
  const { open, id } = React.useContext(ConsoleDrawerContext);
  return (
    <div
      id={id}
      role="region"
      aria-label="Terminal"
      data-slot="console-drawer-content"
      data-state={open ? "open" : "closed"}
      inert={!open}
      className={mergeClass(
        "h-64 overflow-auto data-[state=closed]:h-0 max-md:data-[state=open]:h-[45dvh]",
        className
      )}
      {...props}
    />
  );
}

export {
  ConsoleDrawer,
  ConsoleDrawerActions,
  ConsoleDrawerBar,
  ConsoleDrawerContent,
  ConsoleDrawerStatus,
};
