import { RiStopCircleFill, RiStopCircleLine } from "@remixicon/react";
import { icon } from "@solana/ui/icon";

import type { Act } from "@/entities/tutorial";

const CircleStop = icon(RiStopCircleLine, RiStopCircleFill);

/** Each act's head once the learner stopped it (HOO-2822) */
export const STOPPED_TITLE: Record<Act, string> = {
  airdrop: "Airdrop stopped",
  build: "Build stopped",
  deploy: "Deploy stopped",
  buildDeploy: "Build and deploy stopped",
  run: "Run stopped",
  call: "Call stopped",
};

export interface BaseStoppedCardProps {
  act: Act;
}

/**
 * An act the learner stopped: one quiet row, no "failed", no error line and
 * nothing to explain. Nothing went wrong, so the card asks nothing of the
 * learner; the act's own "again" card under it is the way on (HOO-2822).
 */
const BaseStoppedCard = ({ act }: BaseStoppedCardProps) => (
  <div
    role="status"
    className="flex h-9 items-center gap-xs overflow-hidden rounded-control border border-default bg-elevated px-md"
  >
    <CircleStop
      aria-hidden="true"
      className="size-icon-sm shrink-0 text-subtle"
    />
    <span className="type-label-sm whitespace-nowrap text-strong">
      {STOPPED_TITLE[act]}
    </span>
  </div>
);

export default BaseStoppedCard;
