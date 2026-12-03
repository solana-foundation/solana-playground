import type { ComponentType } from "react";

import { StatusDot } from "@/shared/ds/status-dot";
import { SETTINGS_TRIGGER_ATTR } from "@/shared/lib/settings-request";

import type { IndicatorId } from "../model/indicators";
import type { BaseStatusRowProps, ButtonProps } from "./BaseStatusRow";
import {
  DOT,
  indicatorMark,
  RAIL_ITEM,
  RailTip,
  StatusPanel,
  useFocusAfterPanel,
} from "./parts";
import type { GlyphProps } from "./rail-glyphs";
import { RailBrace, RailGlobe, RailStar } from "./rail-glyphs";

/** Each indicator's glyph on the rail, so three dots are not three alike */
const ICONS: Record<IndicatorId, ComponentType<GlyphProps>> = {
  network: RailGlobe,
  ai: RailStar,
  rust: RailBrace,
};

/**
 * The status row on the rail: an icon per indicator with its state dot on
 * the icon's corner, one button each, doing what their indicators do in the
 * row (a panel where the indicator has one, else the settings or Connect a
 * model). The rail has no room for words, and a touch screen shows no
 * tooltip, so the icon says which indicator it is; the tooltip, on hover and
 * on focus, says the indicator and its state in the row's words.
 */
const BaseStatusRail = ({
  indicators,
  onPick,
  onAction,
  onRetry,
  settingsOpen,
}: BaseStatusRowProps) => {
  const { ref, handleGone } = useFocusAfterPanel<HTMLUListElement>();
  return (
    <ul
      ref={ref}
      data-ds
      data-testid="status-rail"
      className="flex w-full min-w-0 flex-col"
    >
      {indicators.map((indicator) => {
        const Icon = ICONS[indicator.id];
        // The ring in the rail's colour cuts the dot out of the glyph's stroke:
        // the frame's own fill (`--sidebar`), which the column round this
        // draws until it moves onto the DS
        const glyph = (
          <span className="relative grid size-icon-sm shrink-0 place-items-center">
            {/* 2.5 in the 24 box, about 1.7 px at 16 px: a touch lighter than
                the navigation's glyphs above, which are filled */}
            <Icon strokeWidth={2.5} className="size-icon-sm" />
            <StatusDot
              variant={DOT[indicator.state]}
              size="lg"
              className="absolute -end-0.5 -bottom-0.5 ring-2 ring-(--sidebar)"
            />
          </span>
        );
        const button = (props: ButtonProps) => (
          <button
            type="button"
            aria-label={indicator.railLabel}
            {...indicatorMark(indicator.id)}
            data-state-kind={indicator.state}
            className={RAIL_ITEM}
            {...props}
          >
            {glyph}
          </button>
        );

        if (indicator.panel) {
          return (
            <li key={indicator.id}>
              <StatusPanel
                indicator={indicator}
                tip={indicator.tip}
                trigger={button(
                  indicator.id === "network"
                    ? { [SETTINGS_TRIGGER_ATTR]: "" }
                    : {}
                )}
                side="right"
                align="end"
                onPick={onPick}
                onAction={onAction}
                onRetry={onRetry}
                onGone={handleGone}
              />
            </li>
          );
        }
        return (
          <li key={indicator.id}>
            <RailTip
              tip={indicator.tip}
              trigger={button({
                ...(indicator.id === "network" && {
                  "aria-expanded": settingsOpen,
                  // Tests and the settings' focus return find it by this
                  [SETTINGS_TRIGGER_ATTR]: "",
                }),
                onClick: () => onPick(indicator),
              })}
            />
          </li>
        );
      })}
    </ul>
  );
};

export default BaseStatusRail;
