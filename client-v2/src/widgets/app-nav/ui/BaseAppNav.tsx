import {
  RiAddLine,
  RiApps2Fill,
  RiApps2Line,
  RiCloseLine,
  RiGraduationCapFill,
  RiGraduationCapLine,
  RiHome5Fill,
  RiHome5Line,
  RiSideBarFill,
  RiSideBarLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { roleTiming } from "@solana/ui/motion-role";
import { Sidebar } from "@solana/ui/sidebar";
import { Tooltip } from "@solana/ui/tooltip";
import type { CSSProperties, MouseEvent, ReactElement, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";

import { SidebarFooter } from "@/shared/ui/sidebar";

import type { NavItem } from "../model/nav-item";

/** Keyed by item so a new `NavItem` without an entry does not compile; the
 * menu lists them in the order written here */
const ITEMS: Record<NavItem, { label: string; Icon: ReturnType<typeof icon> }> =
  {
    home: { label: "Home", Icon: icon(RiHome5Line, RiHome5Fill) },
    "new-project": { label: "New project", Icon: RiAddLine },
    tutorials: {
      label: "Tutorials",
      Icon: icon(RiGraduationCapLine, RiGraduationCapFill),
    },
    programs: { label: "Programs", Icon: icon(RiApps2Line, RiApps2Fill) },
  };

const ORDER = Object.keys(ITEMS) as NavItem[];

/** The design system's own widths, both set to what the shell's column gives */
const FILL_THE_COLUMN = {
  height: "auto",
  "--layout-sidebar-w": "100%",
  "--layout-sidebar-w-collapsed": "100%",
} as CSSProperties;

const FoldIcon = icon(RiSideBarLine, RiSideBarFill);

export interface BaseAppNavProps {
  /**
   * The phone's menu page: the head is the logo and a close (`onToggle`), as
   * the prototype draws it, and there is no rail to fold to
   */
  phone?: boolean;
  /**
   * The rail: icons only, `railLogo` for `logo`, no project list,
   * `railFooter` for `footer`
   */
  collapsed: boolean;
  onToggle: () => void;
  logo: ReactNode;
  /**
   * The trimmed logo heading the rail, as the prototype draws it: pressing it
   * expands the navigation, so the rail needs no collapse icon of its own
   */
  railLogo: ReactNode;
  /** The project list, under the items; the rail has no room for it */
  projects: ReactNode;
  /**
   * The way to a computer, a menu row in its own group above `setup`: drawn
   * on the phone's menu page only, since from `LAYOUT_BREAKPOINTS.phone` up
   * this is the computer
   */
  handoff?: ReactNode;
  footer: ReactNode;
  /** The footer's few icons the 52 px rail has room for, in its place */
  railFooter: ReactNode;
  /** The Get set up checklist, at the foot of the content; not on the rail */
  setup: ReactNode;
  onOpen: (item: NavItem) => void;
  /** The item whose page shows, marked as the current one */
  current?: NavItem;
  /**
   * Before the fold button in the open head: in a tutorial, the pin that
   * docks the navigation open beside the chat (`widgets/tutorial-frame`)
   */
  pin?: ReactNode;
}

/**
 * The logo opens Home, as on most sites: `onOpen("home")`, as the Home item
 * does. The rail's logo expands the navigation instead; its Home item is the
 * way there
 */
const HomeLogo = ({
  logo,
  onOpen,
}: Pick<BaseAppNavProps, "logo" | "onOpen">) => (
  <button
    type="button"
    aria-label="Go to Home"
    onClick={() => onOpen("home")}
    // Dims a little on hover, as a link would, so the pointer is not the
    // only sign the logo can be pressed
    className="flex h-control-sm items-center overflow-hidden rounded-control-sm px-sm transition-opacity hover:opacity-80 focus-visible:focus-ring-inset"
  >
    {logo}
  </button>
);

/**
 * A head button whose tooltip also names the key that does the same
 * (the shell's ⌘B). The sidebar item's own tooltip carries only its label, so
 * the button is named through `aria-labelledby` and has no label of its own
 * for the item to find; the tooltip is built here, in the item's place
 */
const KeyHint = ({
  label,
  children,
}: {
  label: string;
  children: (nameId: string) => ReactElement;
}) => {
  const nameId = useId();
  return (
    <>
      <Tooltip.Root>
        <Tooltip.Trigger render={children(nameId)} />
        <Tooltip.Portal>
          <Tooltip.Positioner side="right" sideOffset={14}>
            <Tooltip.Popup>{`${label} (⌘B)`}</Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
      <span id={nameId} hidden>
        {label}
      </span>
    </>
  );
};

/**
 * The rail head's mark and fold glyph trading places on hover or focus, on
 * the design system's swap role: the one leaving shrinks to the swap scale
 * and blurs as it fades, the one arriving grows and sharpens from there.
 * Reduced motion sets the scale to 1 and the blur to 0, leaving a crossfade.
 */
/** On the rail head: its mark, the first svg, leaves while the head is pointed at or focused */
const RAIL_SWAP_OUT = [
  "[&>svg:first-child]:[transition:opacity_var(--motion-swap-out),scale_var(--motion-swap-out),filter_var(--motion-swap-out)]",
  // The glyph's own timing, set from here: the sidebar item's
  // `[&>*]:transition-[opacity,visibility]` would beat a class on the glyph
  "[&>svg:not(:first-child)]:[transition:opacity_var(--motion-swap-in),scale_var(--motion-swap-in),filter_var(--motion-swap-in)]",
  "hover:[&>svg:first-child]:opacity-0 hover:[&>svg:first-child]:[scale:var(--motion-scale-swap)] hover:[&>svg:first-child]:[filter:blur(var(--motion-blur-swap))]",
  "focus-visible:[&>svg:first-child]:opacity-0 focus-visible:[&>svg:first-child]:[scale:var(--motion-scale-swap)] focus-visible:[&>svg:first-child]:[filter:blur(var(--motion-blur-swap))]",
].join(" ");
/** On the fold glyph: it arrives while its head is pointed at or focused (its timing is `RAIL_SWAP_OUT`'s) */
const RAIL_SWAP_IN = [
  "opacity-0 [scale:var(--motion-scale-swap)] [filter:blur(var(--motion-blur-swap))]",
  "group-hover/rail-logo:opacity-100 group-hover/rail-logo:[scale:1] group-hover/rail-logo:[filter:none]",
  "group-focus-visible/rail-logo:opacity-100 group-focus-visible/rail-logo:[scale:1] group-focus-visible/rail-logo:[filter:none]",
].join(" ");

/** The logo's motion across a fold; off under reduced motion */
const LOGO_FOLD = [
  // The lockup grows from its top-left; the rail's mark keeps its centre, so
  // its hover swap scales from the middle too
  "[&_[data-slot=logo-lockup]]:origin-top-left",
  "motion-safe:data-folded:[&_[data-slot=logo-lockup]]:animate-[ds-nav-lockup-grow_var(--motion-collapse-in)]",
  "motion-safe:data-folded:[&_[data-slot=logo-lockup-mark]]:animate-[ds-nav-mark-shrink_var(--motion-collapse-out)]",
].join(" ");

const BaseAppNav = ({
  phone = false,
  collapsed,
  onToggle,
  logo,
  railLogo,
  projects,
  handoff,
  footer,
  railFooter,
  setup,
  onOpen,
  current,
  pin,
}: BaseAppNavProps) => {
  // The head's toggle is a different button folded and open, so pressing it
  // unmounts what held focus: hand focus to the one that replaces it, or a
  // keyboard user is left on the page's body. Only when the pressed button
  // had focus, so a click that gave it none takes none
  const toggleButton = useRef<HTMLButtonElement>(null);
  const handFocusOver = useRef(false);
  // Set once the column has folded or opened while mounted, so the logo's
  // shrink and grow play on a fold, never on the page's first draw. Derived
  // during render (React's "storing information from previous renders"), so
  // the new head draws with its motion from its first frame
  const [lastCollapsed, setLastCollapsed] = useState(collapsed);
  const [hasFolded, setHasFolded] = useState(false);
  // While the column is still shrinking, the rail's head passes under the
  // pointer that pressed Collapse at the open column's edge, and the hover
  // swap would play and undo itself: the head ignores the pointer until the
  // fold's motion is over, so only a hover begun on the rail swaps
  const [isSettling, setIsSettling] = useState(false);
  if (collapsed !== lastCollapsed) {
    setLastCollapsed(collapsed);
    setHasFolded(true);
    setIsSettling(true);
  }
  useEffect(() => {
    if (!isSettling) return;
    // The collapse role as it resolves on the head, inside the DS's scope
    const { ms } = roleTiming("collapse", "out", toggleButton.current);
    const settled = setTimeout(() => setIsSettling(false), ms);
    return () => clearTimeout(settled);
  }, [isSettling]);
  useEffect(() => {
    if (!handFocusOver.current) return;
    handFocusOver.current = false;
    toggleButton.current?.focus();
  }, [collapsed]);
  const handleHeadToggle = (event: MouseEvent<HTMLElement>) => {
    handFocusOver.current = document.activeElement === event.currentTarget;
    onToggle();
  };

  return (
    <>
      <Scope
        collapsed={collapsed}
        // The head's own block, so it keeps its place above the list that scrolls
        className={
          phone
            ? // The DS root sets its own `h-full` and padding, which a plain class
              // loses to: the head is as tall as the other phone bars (60)
              "h-(--phone-bar)! shrink-0 border-b border-separator px-lg! py-0!"
            : "h-11 shrink-0 py-0"
        }
      >
        {phone ? (
          // The same head as the work page's bar: 60 tall, the logo and the close
          // button on the one centre line, the close at the bar's right edge
          <Sidebar.Header
            data-sidebar="header"
            // The DS header pads its top by 8, which a plain `pt-0` loses to: the
            // row would sit 4 px under the bar's centre line
            className="h-full flex-1 pt-0! pb-0!"
          >
            <HomeLogo logo={logo} onOpen={onOpen} />
            <Button
              variant="ghost"
              size="xs"
              icon={<RiCloseLine />}
              aria-label="Close the menu"
              // Where focus goes when the control it left is gone (Flow's
              // `fallbackFocus`), as the work page's Menu is while this shows
              data-sidebar="trigger"
              // The head's own rule: what is not a trigger fills the row
              data-sidebar-trigger=""
              onClick={onToggle}
              // A fingertip's tap area round the 28 px button
              className="relative shrink-0 before:absolute before:-inset-2"
            />
          </Sidebar.Header>
        ) : (
          <Sidebar.Header
            data-sidebar="header"
            // The pin leaves the logo no room for Beta (`NavLogo` hides it)
            data-has-pin={pin ? "" : undefined}
            data-folded={hasFolded ? "" : undefined}
            data-settling={isSettling ? "" : undefined}
            // One mark across the fold: the rail's starts at the open
            // lockup's mark and shrinks to it, the lockup starts at the
            // rail's and grows, its words wiping in (`ds-nav-*` keyframes,
            // design-system.css), on the collapse role's timing
            className={`flex-1 pt-0 ${LOGO_FOLD}`}
          >
            {collapsed ? (
              // The prototype's rail head (`RailBrand`): the trimmed logo, which
              // turns into the fold glyph when pointed at or focused, as the
              // open column's collapse button wears it
              <KeyHint label="Expand navigation">
                {(nameId) => (
                  <Sidebar.Item
                    render={<button type="button" ref={toggleButton} />}
                    aria-labelledby={nameId}
                    onClick={handleHeadToggle}
                    // The mark is wider than an icon, so it is centred on the icon's
                    // column with half its overhang before it; the fold glyph sits
                    // over it and takes its place when pointed at or focused.
                    // The mark leaves on the button's own hover and focus: a
                    // `group-hover` there matches only what is inside the group
                    className={`group/rail-logo relative overflow-visible in-data-settling:pointer-events-none [&>svg:first-child]:-ms-1.5 [&>svg:first-child]:h-auto [&>svg:first-child]:w-7 ${RAIL_SWAP_OUT}`}
                  >
                    {railLogo}
                    <FoldIcon
                      aria-hidden
                      className={`absolute inset-0 m-auto ${RAIL_SWAP_IN}`}
                    />
                  </Sidebar.Item>
                )}
              </KeyHint>
            ) : (
              <>
                <HomeLogo logo={logo} onOpen={onOpen} />
                {pin}
                <KeyHint label="Collapse navigation">
                  {(nameId) => (
                    <Sidebar.Trigger
                      ref={toggleButton}
                      // Named by `KeyHint`, not by a label of its own, which
                      // would give the item the plain tooltip
                      aria-label={undefined}
                      aria-labelledby={nameId}
                      onClick={handleHeadToggle}
                    />
                  )}
                </KeyHint>
              </>
            )}
          </Sidebar.Header>
        )}
      </Scope>
      {/* The foot of the content scrolls as one: the items and projects, then
          Get set up */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* The design system's gap between a sidebar's header and its first
            group (its root's `gap-xl`): the header is a block of its own here,
            so the gap is this block's top padding */}
        <Scope collapsed={collapsed} className="flex-1 pt-xl">
          <Sidebar.Group data-sidebar="group">
            {ORDER.map((item) => {
              const { label, Icon } = ITEMS[item];
              return (
                <Sidebar.Item
                  key={item}
                  data-sidebar="menu-button"
                  render={<button type="button" />}
                  // The rail fades the label out of the accessibility tree
                  // with the rest of the text, so the name is set by hand
                  aria-label={label}
                  selected={item === current}
                  onClick={() => onOpen(item)}
                >
                  <Icon />
                  {label}
                </Sidebar.Item>
              );
            })}
          </Sidebar.Group>
          {!collapsed && projects}
          {/* A group of its own at the foot, above Get set up: under the
              project list it read as one of the projects */}
          {phone && handoff && (
            <Sidebar.Group data-sidebar="group" className="mt-auto">
              {handoff}
            </Sidebar.Group>
          )}
        </Scope>
        {/* TODO(A2): the Get set up checklist is on the old kit, so it sits
            outside the design system's scope until it moves */}
        {!collapsed && setup}
      </div>
      {/* Swapped, not hidden, on the rail: what the full footer holds keeps
        its state above it (`FeedbackHost`, `PgSession`), as it must anyway
        across `LAYOUT_BREAKPOINTS.phone`, where the pager and the frame
        replace each other's tree. TODO(A3): on the old kit, outside the
        design system's scope until the footer moves */}
      {/* No line above the footer (the design lead's): Get set up's card and
          the status rows set it apart */}
      {/* Open, the account card keeps Get set up's 4px from the column's
          sides and foot, 2px under it (the design lead's, 2 Dec); the rail
          keeps its 8px */}
      <SidebarFooter
        className={collapsed ? "px-2 pt-1.25 pb-2" : "px-1 pt-0.5 pb-1"}
      >
        {collapsed ? (
          railFooter
        ) : (
          <div className="flex flex-wrap items-center gap-2">{footer}</div>
        )}
      </SidebarFooter>
    </>
  );
};

/**
 * A block of the column on the design system: its own root, so the old-kit
 * parts between the blocks (Get set up, the footer) stay outside its scope.
 * The root's width and fold both follow the shell's column, which owns them
 */
const Scope = ({
  collapsed,
  className,
  children,
}: {
  collapsed: boolean;
  className?: string;
  children: ReactNode;
}) => (
  <Sidebar.Root
    data-ds
    render={<div />}
    collapsed={collapsed}
    style={FILL_THE_COLUMN}
    className={className}
  >
    {children}
  </Sidebar.Root>
);

export default BaseAppNav;
