import {
  RiContractLeftRightLine,
  RiExpandLeftRightLine,
  RiLayoutRightFill,
  RiLayoutRightLine,
  RiMoreFill,
  RiMoreLine,
  RiSideBarFill,
  RiSideBarLine,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Menu } from "@solana/ui/menu";
import { Tooltip } from "@solana/ui/tooltip";
import type { ReactElement } from "react";

import { StatusDot } from "@/shared/ds/status-dot";

import type { KeyHold } from "../../../views/sidebar/assistant/model/types";
import type { AiOffReason } from "../model/ai-off";
import type { HeadLabel } from "../model/head-label";
import { headText } from "../model/head-label";
import { OverflowTooltip } from "./OverflowTooltip";
import { usePickedMenu } from "./use-picked-menu";

const MoreIcon = icon(RiMoreLine, RiMoreFill);
const CollapseLeftIcon = icon(RiSideBarLine, RiSideBarFill);
const CollapseRightIcon = icon(RiLayoutRightLine, RiLayoutRightFill);

/** The head's icon buttons are thumb sized on a phone */
const HEAD_CONTROL = "max-md:size-11";

/** An icon button of the head, with its name as its tooltip */
const HeadButton = ({
  label,
  glyph,
  onClick,
}: {
  label: string;
  glyph: ReactElement;
  onClick(): void;
}) => (
  <Tooltip.Root>
    <Tooltip.Trigger
      render={
        <Button
          variant="ghost"
          size="xs"
          icon={glyph}
          className={HEAD_CONTROL}
          aria-label={label}
          onClick={onClick}
        />
      }
    />
    <Tooltip.Portal>
      <Tooltip.Positioner>
        <Tooltip.Popup>{label}</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);

/** A disabled item of More, with why in a tooltip at its side */
const DisabledItem = ({ label, why }: { label: string; why: string }) => (
  <Tooltip.Root>
    {/* A disabled item takes no pointer events, so the tooltip hangs on a
        wrapper */}
    <Tooltip.Trigger
      render={
        <div>
          <Menu.Item disabled>{label}</Menu.Item>
        </div>
      }
    />
    <Tooltip.Portal>
      <Tooltip.Positioner side="left">
        <Tooltip.Popup>{why}</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  </Tooltip.Root>
);

/**
 * Delete my key in More, by `KeyHold`: not shown at `none`, shown disabled at
 * `busy`, since the turn is using the key
 */
export type DeleteKey = KeyHold;

/**
 * The head's word for each off reason, the status row's word for the same
 * state without its "AI ·", so one state keeps one word across the app:
 * "Off" for no model, and "Not responding", the app's word for a service
 * that does not answer while the browser is online. No model is a setup step, grey; a status
 * route that did not answer is a failure, red.
 */
const OFF_STATUS: Record<AiOffReason, { word: string; dot: "idle" | "error" }> =
  {
    "no-key": { word: "Off", dot: "idle" },
    "signed-out": { word: "Off", dot: "idle" },
    unreachable: { word: "Not responding", dot: "error" },
  };

export interface BaseAssistantHeadProps {
  /** The model in use, in the head's words (`headLabel`) */
  label: HeadLabel;
  /** Why no model can answer, while the composer's off row stands; `undefined` otherwise */
  off: AiOffReason | undefined;
  /** Opens Sources and tools in place of the conversation */
  onSources(): void;
  /** Opens Connect a model */
  onConnect(): void;
  /** Connect's item, from `connectLabel` in `model/connection` */
  connectLabel: string;
  /**
   * Called once More's menu has closed on a picked item: gives focus to what
   * the pick opened. `false` when nothing took it, and More takes it back.
   */
  focusPicked(): boolean;
  /** The panel is widened to its maximum */
  wide: boolean;
  /** Widens the panel, or narrows it back when `wide` */
  onWiden(): void;
  /** Folds the panel, or closes the Sheet */
  onHide(): void;
  /** Widen is offered: not in the Sheet, which has no width to change */
  canWiden: boolean;
  /**
   * The edge the assistant sits at, so Collapse points the way it goes: the
   * column folds left, the Sheet closes right
   */
  side: "left" | "right";
  deleteKey: DeleteKey;
  /** Drops the backend and the key this tab holds */
  onDeleteKey(): void;
}

/**
 * The assistant's head: the model in use, the off status while no model can
 * answer, then Widen, Hide and More. Only
 * the model's name is cut when the column is narrow; the words around it
 * stay, and the cut name shows whole on hover (`OverflowTooltip`).
 */
export function BaseAssistantHead({
  label,
  off,
  onSources,
  onConnect,
  connectLabel,
  focusPicked,
  wide,
  onWiden,
  onHide,
  canWiden,
  side,
  deleteKey,
  onDeleteKey,
}: BaseAssistantHeadProps) {
  const more = usePickedMenu(focusPicked);
  const { pick } = more;

  const widenLabel = wide ? "Narrow the assistant" : "Widen the assistant";

  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-separator ps-md pe-2xs">
      {/* Named whole: the name is computed per span, and would lose the
          spaces between the parts */}
      <h2
        className="flex min-w-0 flex-1 type-body-sm-strong whitespace-pre text-strong"
        aria-label={headText(label)}
      >
        {label.kind === "plain" ? (
          <span className="truncate">{label.text}</span>
        ) : (
          <>
            {label.lead && <span className="shrink-0">{label.lead}</span>}
            {/* Hover only: the head is no tab stop, and the composer's model
                button shows the same name on focus */}
            <OverflowTooltip label={label.model}>
              <span data-overflow="" className="min-w-0 truncate">
                {label.model}
              </span>
            </OverflowTooltip>
            <span className="shrink-0">{label.tail}</span>
          </>
        )}
      </h2>
      {off && (
        <span
          id="assistant-status"
          className="inline-flex shrink-0 items-center gap-2xs pe-1 type-body-xs text-subtle"
        >
          <StatusDot variant={OFF_STATUS[off].dot} />
          <span className="cap-trim">{OFF_STATUS[off].word}</span>
        </span>
      )}
      {canWiden && (
        <HeadButton
          label={widenLabel}
          glyph={
            wide ? (
              <RiContractLeftRightLine aria-hidden="true" />
            ) : (
              <RiExpandLeftRightLine aria-hidden="true" />
            )
          }
          onClick={onWiden}
        />
      )}
      <HeadButton
        label="Collapse assistant"
        glyph={
          side === "right" ? (
            <CollapseRightIcon aria-hidden="true" />
          ) : (
            <CollapseLeftIcon aria-hidden="true" />
          )
        }
        onClick={onHide}
      />
      {/* More last, at the edge, as the stage bar's and every toolbar's */}
      <Menu.Root open={more.open} onOpenChange={(open) => more.setOpen(open)}>
        <Menu.Trigger
          ref={more.trigger}
          render={
            <Button
              variant="ghost"
              size="xs"
              icon={<MoreIcon aria-hidden="true" />}
              className={HEAD_CONTROL}
              aria-label="More"
            />
          }
        />
        <Menu.Portal>
          <Menu.Positioner align="end">
            <Menu.Popup className="min-w-48" finalFocus={more.finalFocus}>
              <Menu.Item onClick={() => pick(onSources)}>
                Sources and tools
              </Menu.Item>
              <Menu.Item onClick={() => pick(onConnect)}>
                {connectLabel}
              </Menu.Item>
              {deleteKey === "ready" && (
                <Menu.Item onClick={() => pick(onDeleteKey)}>
                  Delete my key
                </Menu.Item>
              )}
              {deleteKey === "busy" && (
                <DisabledItem
                  label="Delete my key"
                  why="Finish this turn first"
                />
              )}
              {/* Clearing waits on the cross-device clear (HOO-1741):
                  clearing only what is shown would come back from another
                  device. */}
              <DisabledItem label="Clear conversation" why="Coming soon" />
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
