import { RiSendPlaneFill, RiSendPlaneLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { Drawer } from "@solana/ui/drawer";
import { icon } from "@solana/ui/icon";
import type { FC } from "react";

import { PgCallPanel, PgConversation } from "@/features/tutorial-conversation";
import { useRenderOnChange } from "@/hooks";
import { COARSE_HIT } from "@/shared/lib/hit-area";
import { cn } from "@/shared/lib/utils";

import type { BaseCallPanelProps } from "./BaseCallPanel";
import BaseCallPanel from "./BaseCallPanel";
import { SHEET, SHEET_HANDLE } from "./sheet-chrome";

const SendIcon = icon(RiSendPlaneLine, RiSendPlaneFill);

/** Re-render on the panel's own changes and on the engine's */
const useCallPanel = () => {
  useRenderOnChange(PgCallPanel.onDidChange);
  useRenderOnChange(PgConversation.onDidChange);
};

/** The panel's props, from the panel's own state */
const panelProps = (): BaseCallPanelProps => ({
  view: PgCallPanel.view,
  tab: PgCallPanel.tab,
  onTab: PgCallPanel.setTab,
  onPick: PgCallPanel.pick,
  onType: PgCallPanel.type,
  onCall: () => void PgCallPanel.call(),
  onRecheck: () => void PgCallPanel.recheck(),
});

/** The panel over the editor while it is open */
export const CallPanel: FC = () => {
  useCallPanel();
  // eslint-disable-next-line unicorn/no-null -- React.FC takes null, not undefined
  if (!PgCallPanel.isOpen) return null;
  return <BaseCallPanel {...panelProps()} />;
};

/**
 * The panel on the phone, as a sheet over Code (prototype `TestSheet`): the
 * same panel, opened by the head's Call, and closed by a tap outside or
 * Escape, which close the panel itself
 */
export const CallSheet: FC = () => {
  useCallPanel();
  const open = PgCallPanel.isOpen;
  return (
    <Drawer.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) PgCallPanel.close();
      }}
    >
      <Drawer.Portal>
        <Drawer.Backdrop />
        <Drawer.Viewport>
          <Drawer.Popup className={cn(SHEET, "h-[80dvh] max-h-[80dvh]")}>
            <div aria-hidden="true" className={SHEET_HANDLE} />
            <Drawer.Title className="sr-only">Call</Drawer.Title>
            <Drawer.Description className="sr-only">
              Call the deployed program&apos;s instructions
            </Drawer.Description>
            {/* The panel fills its parent (`absolute inset-0`) */}
            <div className="relative mt-md min-h-0 flex-1 overflow-hidden">
              {open && <BaseCallPanel {...panelProps()} />}
            </div>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
};

/** The head's Call button, once the program is deployed */
export const CallButton: FC = () => {
  useCallPanel();
  // eslint-disable-next-line unicorn/no-null -- React.FC takes null, not undefined
  if (!PgCallPanel.callable) return null;
  const open = PgCallPanel.isOpen;
  // Its own scope root: the phone's Code head, which carries it too, is
  // still on the old kit. `contents`, so the head lays out its two parts
  return (
    <span data-ds className="contents">
      <Button
        variant="ghost"
        aria-pressed={open}
        onClick={PgCallPanel.toggle}
        startIcon={<SendIcon aria-hidden="true" />}
        className={cn(
          COARSE_HIT,
          "text-subtle hover:text-strong",
          open && "bg-emphasized-selected text-strong"
        )}
      >
        Call
        {PgCallPanel.dot && (
          <span
            data-testid="tutorial-call-dot"
            aria-hidden="true"
            className="size-1.5 shrink-0 animate-pulse-dot rounded-full bg-brand [animation-iteration-count:2]"
          />
        )}
      </Button>
      <span aria-hidden="true" className="mx-1 h-5 w-px bg-border-separator" />
    </span>
  );
};
