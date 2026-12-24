import {
  RiFlashlightFill,
  RiFlashlightLine,
  RiTreeFill,
  RiTreeLine,
} from "@remixicon/react";
import { icon } from "@solana/ui/icon";

import { shortKey } from "@/shared/lib/short-key";
import { cn } from "@/shared/lib/utils";

const Zap = icon(RiFlashlightLine, RiFlashlightFill);
const TreePine = icon(RiTreeLine, RiTreeFill);

/** m:ss, for the time until the next energy */
export const clock = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export interface BasePlayerCardProps {
  address: string;
  energy: number;
  max: number;
  wood: number;
  /** ms until the next energy comes back, while one is on its way */
  nextMs?: number;
  className?: string;
}

/**
 * The player account as a game's screen would draw it: its address, the energy
 * as a thin meter with the number beside it, and the wood. It has no box of its
 * own: it sits inside the card that acted on it.
 */
const BasePlayerCard = ({
  address,
  energy,
  max,
  wood,
  nextMs,
  className,
}: BasePlayerCardProps) => {
  const isEmpty = energy === 0;
  return (
    <div className={className}>
      <div className="flex items-center gap-xs type-body-xs text-subtle">
        <span className="text-strong">Player account</span>
        <span className="min-w-0 truncate type-mono-xs" title={address}>
          {shortKey(address)}
        </span>
      </div>
      <div className="mt-xs flex flex-wrap items-center gap-x-xl gap-y-xs">
        <div
          role="img"
          className="flex items-center gap-xs"
          aria-label={`${energy} of ${max} energy`}
        >
          <Zap
            aria-hidden="true"
            className={cn("size-3.5", isEmpty ? "text-danger" : "text-green")}
          />
          <span aria-hidden="true" className="flex gap-0.5">
            {Array.from({ length: max }, (_, i) => (
              <span
                key={i}
                className={cn(
                  "h-1 w-3 rounded-full [transition:background-color_var(--motion-value-in)] motion-reduce:transition-none",
                  i < energy ? "bg-green-strong" : "bg-emphasized"
                )}
              />
            ))}
          </span>
          <span
            className={cn(
              "type-mono-xs tabular-nums",
              isEmpty ? "text-danger" : "text-strong"
            )}
          >
            {energy}/{max}
          </span>
        </div>
        <div className="flex items-center gap-2xs">
          <TreePine aria-hidden="true" className="size-3.5 text-subtle" />
          <span className="type-mono-xs text-strong tabular-nums">{wood}</span>
          <span className="type-body-xs text-subtle">wood</span>
        </div>
      </div>
      {nextMs !== undefined && (
        <p className="mt-xs type-body-xs text-subtle tabular-nums">
          Next energy in{" "}
          <span className="type-mono-xs text-strong">{clock(nextMs)}</span>
          <span className="text-muted">
            {" "}
            · worked out by the client, no transaction
          </span>
        </p>
      )}
    </div>
  );
};

export default BasePlayerCard;
