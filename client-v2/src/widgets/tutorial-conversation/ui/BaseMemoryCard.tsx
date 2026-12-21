import {
  RiHardDrive2Fill,
  RiHardDrive2Line,
  RiRam2Fill,
  RiRam2Line,
} from "@remixicon/react";
import { icon } from "@solana/ui/icon";

import { shortKey } from "@/shared/lib/short-key";
import { cn } from "@/shared/lib/utils";

import { BLOCK, HEAP, KB } from "../model/account-card";

const HardDrive = icon(RiHardDrive2Line, RiHardDrive2Fill);
const MemoryStick = icon(RiRam2Line, RiRam2Fill);

const kb = (bytes: number) =>
  `${(bytes / KB).toLocaleString("en-US", { maximumFractionDigits: 1 })} KB`;

const LABEL =
  "flex items-center gap-xs type-body-xs text-subtle [&>svg]:size-3.5";
// Mono at 13, level with the 13px labels
const VALUE = "text-end type-mono-xs whitespace-nowrap tabular-nums";

/** The account's bytes as 10 KB blocks, the size realloc adds at a time */
const Blocks = ({ size, capacity }: { size: number; capacity: number }) => (
  <span aria-hidden="true" className="flex gap-0.5">
    {Array.from({ length: Math.ceil(capacity / BLOCK) }, (_, i) => (
      <span
        key={i}
        data-testid="memory-block"
        data-filled={(i + 1) * BLOCK <= size}
        className={cn(
          "h-1 flex-1 rounded-full [transition:background-color_var(--motion-value-in)] motion-reduce:transition-none",
          (i + 1) * BLOCK <= size ? "bg-green-strong" : "bg-emphasized"
        )}
      />
    ))}
  </span>
);

/**
 * What reading the account takes from the heap, on the account's own scale. A
 * tick marks where the 32 KB heap ends, so a copy too big for it runs past the
 * tick, red.
 */
const HeapBar = ({ used, capacity }: { used: number; capacity: number }) => {
  const pct = (n: number) => `${Math.min(100, (n / capacity) * 100)}%`;
  return (
    <span
      className="relative flex h-2.5 items-center"
      title="The heap ends at 32 KB"
    >
      <span
        aria-hidden="true"
        className="absolute inset-x-0 h-1 rounded-full bg-emphasized"
      />
      <span
        aria-hidden="true"
        className={cn(
          "absolute start-0 h-1 rounded-full [transition:width_var(--motion-value-in)] motion-reduce:transition-none",
          used > HEAP ? "bg-danger-strong" : "bg-track-strong"
        )}
        style={{ width: pct(used) }}
      />
      <span
        aria-hidden="true"
        className="absolute inset-y-0 w-px -translate-x-1/2 rounded-full bg-inverse"
        style={{ insetInlineStart: pct(HEAP) }}
      />
    </span>
  );
};

export interface BaseMemoryCardProps {
  address: string;
  size: number;
  capacity: number;
  /** What a read takes from the heap; none leaves the row out */
  heap?: number;
  /** Read in place: the zero copy map */
  zero: boolean;
  className?: string;
}

/**
 * An account as the runtime sees it: its size in 10 KB blocks and what reading
 * it takes from the 32 KB heap, both on one scale so the copy and the heap
 * compare by length.
 */
const BaseMemoryCard = ({
  address,
  size,
  capacity,
  heap,
  zero,
  className,
}: BaseMemoryCardProps) => {
  const isOver = heap !== undefined && heap > HEAP;
  return (
    <div className={cn("flex flex-col gap-xs", className)}>
      <div className="flex items-center gap-xs type-body-xs text-subtle">
        <span className="type-body-xs-strong text-strong">
          {zero ? "Big map · zero copy" : "Map account"}
        </span>
        <span className="min-w-0 truncate type-mono-xs" title={address}>
          {shortKey(address)}
        </span>
      </div>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-md gap-y-xs">
        <span className={LABEL}>
          <HardDrive aria-hidden="true" />
          Account
        </span>
        <Blocks size={size} capacity={capacity} />
        <span className={cn(VALUE, "text-strong")}>
          {kb(size)} / {kb(capacity)}
        </span>
        {heap !== undefined && (
          <>
            <span className={cn(LABEL, isOver && "[&>svg]:text-danger")}>
              <MemoryStick aria-hidden="true" />
              Heap
            </span>
            <HeapBar used={heap} capacity={capacity} />
            <span className={cn(VALUE, isOver ? "text-danger" : "text-strong")}>
              {zero ? "0 KB, in place" : `${kb(heap)} / 32 KB`}
            </span>
          </>
        )}
      </div>
    </div>
  );
};

export default BaseMemoryCard;
