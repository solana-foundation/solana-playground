import { Button } from "@solana/ui/button";
import { Menu } from "@solana/ui/menu";

import { EFFORT_LABELS } from "../../../views/sidebar/assistant/model/labels";
import type { Effort } from "../../../views/sidebar/assistant/model/types";
import type { EffortChoice } from "../model/choice";

/** The ring's radius in its 16 px box, and its length */
const R = 6;
const C = 2 * Math.PI * R;

/**
 * How hard the model thinks: a ring filled to the level, in the brand colour
 * over a faint track. The word hides when the box is narrow (the composer is
 * a `composer` container), the ring never does.
 */
const EffortRing = ({ value, max }: { value: number; max: number }) => (
  <svg
    viewBox="0 0 16 16"
    className="size-icon-sm -rotate-90"
    aria-hidden="true"
  >
    <circle
      cx="8"
      cy="8"
      r={R}
      fill="none"
      stroke="var(--surface-track-strong)"
      strokeWidth="2"
    />
    <circle
      cx="8"
      cy="8"
      r={R}
      fill="none"
      stroke="var(--content-brand)"
      strokeWidth="2"
      strokeLinecap="round"
      strokeDasharray={`${(C * value) / max} ${C}`}
    />
  </svg>
);

/** Picks how hard the model thinks, from the levels its provider offers */
export function BaseEffortMenu({
  effort,
  onChange,
  disabled,
}: {
  effort: EffortChoice;
  onChange(e: Effort): void;
  disabled: boolean;
}) {
  const { value, ladder } = effort;
  // A level the ladder lacks has no honest place on it, so show nothing
  if (!ladder.includes(value)) return null;
  const step = ladder.indexOf(value) + 1;
  const label = EFFORT_LABELS[value];
  return (
    <Menu.Root>
      <Menu.Trigger
        disabled={disabled}
        render={
          <Button
            data-slot="composer-effort"
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={`${label}: ${step} of ${ladder.length}`}
            startIcon={<EffortRing value={step} max={ladder.length} />}
            className="text-subtle max-md:h-12"
          >
            <span className="hidden @[300px]/composer:inline">{label}</span>
          </Button>
        }
      />
      <Menu.Portal>
        <Menu.Positioner>
          <Menu.Popup>
            <Menu.RadioGroup
              value={value}
              onValueChange={(next) => {
                const picked = ladder.find((level) => level === next);
                if (picked) onChange(picked);
              }}
            >
              {ladder.map((level) => (
                <Menu.RadioItem key={level} value={level} closeOnClick>
                  <Menu.RadioItemIndicator />
                  {EFFORT_LABELS[level]}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
