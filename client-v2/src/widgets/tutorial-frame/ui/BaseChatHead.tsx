import { RiArrowLeftSLine, RiMoreFill, RiMoreLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Menu } from "@solana/ui/menu";
import { useState } from "react";

import ShortcutsDialog from "./ShortcutsDialog";
import StartOverDialog from "./StartOverDialog";

const MoreIcon = icon(RiMoreLine, RiMoreFill);

export interface BaseChatHeadProps {
  /** The tutorial's name */
  name: string;
  /** Back to the Tutorials page */
  onBack: () => void;
  /**
   * Clears the tutorial's progress. Absent, "Start over…" shows disabled:
   * the conversation engine (`features/tutorial-conversation`) owns what
   * starting over resets, and the feed (task 3.3) is what runs it.
   */
  onStartOver?: () => Promise<void>;
  /** Steps passed so far, which Start over's question names */
  passed?: number;
  /** Shows ⌘ and ⌥ in Keyboard shortcuts */
  mac: boolean;
}

/**
 * The chat's head, 44 px, the line every column's head shares: back to
 * Tutorials, the tutorial's name, and ⋯ with "Start over…" and "Keyboard
 * shortcuts", as the prototype's `ChatColumn` lays it out.
 */
const BaseChatHead = ({
  name,
  onBack,
  onStartOver,
  passed,
  mac,
}: BaseChatHeadProps) => {
  const [startOver, setStartOver] = useState(false);
  const [keys, setKeys] = useState(false);
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-separator px-2xs">
      <Button
        variant="ghost"
        size="xs"
        className="text-subtle"
        startIcon={<RiArrowLeftSLine aria-hidden />}
        onClick={onBack}
      >
        Tutorials
      </Button>
      <h1 className="ms-xs min-w-0 flex-1 truncate type-body-sm text-strong">
        {name}
      </h1>
      <Menu.Root>
        <Menu.Trigger
          render={
            <Button
              variant="ghost"
              size="xs"
              aria-label="More"
              className="text-subtle"
              icon={<MoreIcon />}
            />
          }
        />
        <Menu.Portal>
          <Menu.Positioner align="end">
            <Menu.Popup className="min-w-48">
              <Menu.Item
                disabled={!onStartOver}
                onClick={() => setStartOver(true)}
              >
                Start over…
              </Menu.Item>
              <Menu.Item onClick={() => setKeys(true)}>
                Keyboard shortcuts
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {onStartOver && (
        <StartOverDialog
          open={startOver}
          onOpenChange={setStartOver}
          name={name}
          passed={passed}
          onConfirm={onStartOver}
        />
      )}
      <ShortcutsDialog open={keys} onOpenChange={setKeys} mac={mac} />
    </div>
  );
};

export default BaseChatHead;
