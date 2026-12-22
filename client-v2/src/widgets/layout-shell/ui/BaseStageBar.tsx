import {
  RiMessage2Fill,
  RiMessage2Line,
  RiMoreFill,
  RiMoreLine,
  RiQuestionFill,
  RiQuestionLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Menu } from "@solana/ui/menu";
import { Tooltip } from "@solana/ui/tooltip";
import type { ReactNode } from "react";

const AssistantIcon = icon(RiMessage2Line, RiMessage2Fill);
const MoreIcon = icon(RiMoreLine, RiMoreFill);
const HelpIcon = icon(RiQuestionLine, RiQuestionFill);

export const DOCS_URL = "https://solana.com/docs";

/** A panel's toggle, here or in the editor head: whether it shows, and the click */
export interface BarToggle {
  open: boolean;
  onToggle: () => void;
}

export interface BaseStageBarProps {
  /** The project's name, or Home's, cut to the bar's width; null shows none */
  title: string | null;
  /**
   * The assistant's toggle: the panel's on a wide window, the Sheet's below;
   * null draws none, as over a page, which covers the assistant
   */
  assistant: BarToggle | null;
  /**
   * The key the assistant's hint names, Ctrl+R unless given; null names
   * none, as under Home, where the shell's keys do nothing
   */
  assistantKey?: string | null;
  /**
   * The page's own actions for the open project, drawn before the toggles,
   * as the header's Share. Here, not in the assistant's head, so they stay
   * while the assistant is folded
   */
  actions?: ReactNode;
}

/**
 * The head control, as Claude's app draws its corner: the design system's
 * small icon button (32 px), quiet until hovered or while its column shows,
 * when it takes the selected fill. Its name is the tooltip. Only colours:
 * the button's size, corners and icon are its own. Exported for the editor
 * head's toggles, which are drawn the same
 */
export const BAR_CONTROL =
  "text-subtle hover:text-strong aria-expanded:bg-emphasized-selected aria-expanded:text-strong aria-pressed:bg-emphasized-selected aria-pressed:text-strong data-popup-open:bg-emphasized-selected data-popup-open:text-strong";

/** A bar control's tooltip: its name, and the key where it has one */
export const BarTip = ({ children }: { children: ReactNode }) => (
  <Tooltip.Portal>
    <Tooltip.Positioner>
      <Tooltip.Popup>{children}</Tooltip.Popup>
    </Tooltip.Positioner>
  </Tooltip.Portal>
);

/** An icon button with its label as the tooltip, as the assistant's head draws them */
const BarButton = ({
  label,
  hint,
  expanded,
  onClick,
  children,
}: {
  label: string;
  hint: string;
  expanded?: boolean;
  onClick: () => void;
  children: ReactNode;
}) => (
  <Tooltip.Root>
    <Tooltip.Trigger
      render={
        <Button
          variant="ghost"
          size="xs"
          icon={children}
          className={BAR_CONTROL}
          aria-label={label}
          aria-expanded={expanded}
          onClick={onClick}
        />
      }
    />
    <BarTip>{hint}</BarTip>
  </Tooltip.Root>
);

/** The assistant's toggle, named by what a click does */
const AssistantToggle = ({
  assistant,
  assistantKey,
}: {
  assistant: BarToggle;
  assistantKey: string | null;
}) => {
  const label = assistant.open ? "Hide the assistant" : "Expand assistant";
  return (
    <BarButton
      label={label}
      hint={assistantKey === null ? label : `${label} (${assistantKey})`}
      // Whether the pane is open: the ghost button draws `aria-expanded`
      // filled, the prototype's look for a shown assistant. Not `aria-pressed`, which is for a toggle whose
      // label stays the same, and this label changes with each click
      expanded={assistant.open}
      onClick={assistant.onToggle}
    >
      <AssistantIcon aria-hidden />
    </BarButton>
  );
};

/**
 * The bar's icons, as Claude's corner: the page's actions (Share), the
 * assistant's toggle and More, which holds the documentation. In an open
 * project they close the editor head's row (`BaseEditorHead`), so the work
 * has one bar, not two
 */
export const BaseBarControls = ({
  assistant,
  assistantKey = "Ctrl+R",
  actions,
}: Omit<BaseStageBarProps, "title">) => (
  <div className="flex items-center gap-1">
    {actions}
    {assistant && (
      <AssistantToggle assistant={assistant} assistantKey={assistantKey} />
    )}
    {/* What is rarely needed waits behind More, as in Claude's corner */}
    <Menu.Root>
      <Tooltip.Root>
        <Tooltip.Trigger
          render={
            <Menu.Trigger
              render={
                <Button
                  variant="ghost"
                  size="xs"
                  icon={<MoreIcon aria-hidden />}
                  className={BAR_CONTROL}
                  // Apart from the assistant head's "More", so each name
                  // stays one button
                  aria-label="More options"
                />
              }
            />
          }
        />
        <BarTip>More</BarTip>
      </Tooltip.Root>
      <Menu.Portal>
        <Menu.Positioner align="end">
          <Menu.Popup>
            <Menu.LinkItem
              closeOnClick
              href={DOCS_URL}
              target="_blank"
              rel="noreferrer"
              aria-label="Documentation"
            >
              <HelpIcon aria-hidden />
              Solana documentation
            </Menu.LinkItem>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  </div>
);

/**
 * The 44 px bar over the stage (design.md, "Frame chrome (5.25)") under Home
 * and over a page: their name, cut short when narrow, then the bar's icons
 * (`BaseBarControls`). The assistant's toggle is named apart from the head's
 * "Collapse assistant", so each name stays one button.
 */
const BaseStageBar = ({ title, ...controls }: BaseStageBarProps) => (
  <div
    data-ds
    data-slot="stage-bar"
    className="flex h-11 shrink-0 items-center gap-1 border-b border-separator ps-md pe-2xs"
  >
    <span
      className="min-w-0 flex-1 truncate type-body-sm-strong text-subtle"
      title={title ?? undefined}
    >
      {title}
    </span>
    <BaseBarControls {...controls} />
  </div>
);

export default BaseStageBar;
