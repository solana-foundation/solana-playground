import { RiAiGenerate, RiCodeLine } from "@remixicon/react";
import type { ComponentProps, ComponentType } from "react";

import { SolanaMark } from "@/shared/ds/solana-mark";
import { StatusDot } from "@/shared/ds/status-dot";
import { useIsMobile } from "@/shared/lib/hooks/use-mobile";
import { SETTINGS_TRIGGER_ATTR } from "@/shared/lib/settings-request";

import type { IndicatorId, StatusIndicator } from "../model/indicators";
import {
  DOT,
  indicatorMark,
  ROW_ITEM,
  stateWords,
  StatusPanel,
  useFocusAfterPanel,
} from "./parts";

/** Each indicator's glyph, in the navigation icons' column: the network by
 * Solana's own mark (the design lead's, 2 Dec) */
const ICONS: Record<IndicatorId, ComponentType<{ className?: string }>> = {
  network: SolanaMark,
  ai: RiAiGenerate,
  rust: RiCodeLine,
};

export interface BaseStatusRowProps {
  /** Network, AI, Rust analyzer, in that order */
  indicators: readonly StatusIndicator[];
  /** An indicator was clicked: one without a panel acts on it at once, one
   * with a panel has just opened it */
  onPick: (indicator: StatusIndicator) => void;
  /** A panel's action */
  onAction: (indicator: StatusIndicator) => void;
  /** A panel's Try again; busy until it settles */
  onRetry: (indicator: StatusIndicator) => Promise<unknown>;
  /** Whether the settings are open: the network indicator opens them */
  settingsOpen: boolean;
}

/** A status button's props, with the marks tests and focus return find it by */
export type ButtonProps = ComponentProps<"button"> &
  Partial<Record<`data-${string}`, string>>;

/** The settings' trigger mark, on the indicator that opens them */
const settingsTrigger = { [SETTINGS_TRIGGER_ATTR]: "" };

/**
 * The navigation foot's status row: the three indicators where the
 * prototype draws "● Devnet", one per line, on Get set up's grid above
 * them. An indicator with something to add (`panel`: the analyzer, a cluster
 * that does not answer, the AI's limit or failure) opens a panel beside the
 * navigation, or over its line on a phone, where the navigation fills the
 * screen and beside it is off the edge; the rest go straight to where they
 * are fixed.
 */
const BaseStatusRow = ({
  indicators,
  onPick,
  onAction,
  onRetry,
  settingsOpen,
}: BaseStatusRowProps) => {
  const isMobile = useIsMobile();
  const { ref, handleGone } = useFocusAfterPanel<HTMLUListElement>();
  return (
    <ul ref={ref} data-ds className="flex w-full min-w-0 flex-col gap-1">
      <li data-testid="status-row" className="flex flex-col">
        {indicators.map((indicator) => {
          const Icon = ICONS[indicator.id];
          const button = (props: ButtonProps) => (
            <button
              key={indicator.id}
              type="button"
              aria-label={indicator.label}
              title={indicator.label}
              {...indicatorMark(indicator.id)}
              data-state-kind={indicator.state}
              className={ROW_ITEM}
              {...props}
            >
              {/* The design lead's (2 Dec): the indicator's icon and name,
                  as a navigation item, and its state on the end, in grey after
                  a dot in its colour */}
              <Icon className="size-icon-sm shrink-0" />
              <span className="truncate">{indicator.name}</span>
              <span className="ms-auto flex min-w-0 shrink-0 items-center gap-2xs text-subtle">
                <StatusDot variant={DOT[indicator.state]} />
                <span className="truncate">{stateWords(indicator)}</span>
              </span>
            </button>
          );

          if (!indicator.panel) {
            if (indicator.id === "network") {
              return button({
                "aria-expanded": settingsOpen,
                ...settingsTrigger,
                onClick: () => onPick(indicator),
              });
            }
            return button({ onClick: () => onPick(indicator) });
          }
          return (
            <StatusPanel
              key={indicator.id}
              indicator={indicator}
              // The settings' focus return still finds the network's trigger
              // when Change network opens them from the panel
              trigger={button({
                ...(indicator.id === "network" && settingsTrigger),
              })}
              // Beside the navigation, level with the line's foot: 16 px off
              // the full-width line clears the sidebar's edge by 7 px. Over
              // the line on a phone, where beside it is off the screen
              side={isMobile ? "top" : "right"}
              align={isMobile ? "start" : "end"}
              sideOffset={isMobile ? 8 : 16}
              onPick={onPick}
              onAction={onAction}
              onRetry={onRetry}
              onGone={handleGone}
            />
          );
        })}
      </li>
    </ul>
  );
};

export default BaseStatusRow;
