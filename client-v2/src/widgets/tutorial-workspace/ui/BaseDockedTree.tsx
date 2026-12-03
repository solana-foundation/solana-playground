import { RiUnpinFill, RiUnpinLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Tooltip } from "@solana/ui/tooltip";
import type { FC } from "react";

import { cn } from "@/shared/lib/utils";

import type { TreeRow } from "../model/tree";
import BaseFileTreeList from "./BaseFileTreeList";

const UnpinIcon = icon(RiUnpinLine, RiUnpinFill);

/** The docked tree's width, the editor giving way to it */
export const DOCKED_TREE_PX = 220;

export interface BaseDockedTreeProps {
  open: boolean;
  rows: TreeRow[];
  onPick: (path: string) => void;
  /** A doc page picked, by its Markdown file */
  onPickDoc: (file: string) => void;
  onUndock: () => void;
}

/**
 * "Undock the files", at the docked tree's top right: `UndockPin` of
 * `@/shared/lib/tree-dock` on the design system's parts, which the project's
 * tree keeps until it moves
 */
const UndockPin: FC<{ onUndock: () => void }> = ({ onUndock }) => (
  <div className="absolute top-1.5 end-1.5 z-10">
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <Button
            variant="ghost"
            size="xs"
            aria-label="Undock the files"
            icon={<UnpinIcon aria-hidden="true" />}
            onClick={onUndock}
            className="text-subtle"
          />
        }
      />
      <Tooltip.Portal>
        <Tooltip.Positioner side="bottom">
          <Tooltip.Popup>Undock</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  </div>
);

/**
 * The tree docked beside the editor (prototype `DockedTree`): laid out at
 * its width and clipped while it opens, so nothing rewraps. The unpin puts
 * it back in the popover.
 */
const BaseDockedTree: FC<BaseDockedTreeProps> = ({
  open,
  rows,
  onPick,
  onPickDoc,
  onUndock,
}) => (
  <div
    data-ds
    data-testid="tutorial-docked-tree"
    aria-hidden={!open || undefined}
    inert={!open}
    className={cn(
      "shrink-0 overflow-hidden border-separator bg-canvas motion-reduce:transition-none",
      open
        ? "[transition:width_var(--motion-collapse-in)]"
        : "[transition:width_var(--motion-collapse-out)]"
    )}
    style={{
      width: open ? DOCKED_TREE_PX : 0,
      borderRightWidth: open ? 1 : 0,
    }}
  >
    <div className="relative pt-1.5" style={{ width: DOCKED_TREE_PX - 1 }}>
      <UndockPin onUndock={onUndock} />
      <div className="px-2xs pb-xs">
        <BaseFileTreeList rows={rows} onPick={onPick} onPickDoc={onPickDoc} />
      </div>
    </div>
  </div>
);

export default BaseDockedTree;
