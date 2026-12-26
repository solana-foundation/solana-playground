/* eslint-disable unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94 */
import {
  RiEqualizerFill,
  RiEqualizerLine,
  RiFilter3Fill,
  RiFilter3Line,
} from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Menu } from "@solana/ui/menu";

import type { FrameworkFilter as Filter } from "../lib/levels";
import { FRAMEWORKS } from "../lib/levels";

const FilterIcon = icon(RiFilter3Line, RiFilter3Fill);
const SlidersIcon = icon(RiEqualizerLine, RiEqualizerFill);

export interface FrameworkFilterProps {
  value: Filter;
  onChange: (value: Filter) => void;
}

/**
 * The framework filter beside the search, as the tutorial-v2 prototype
 * boxes it (`desktop/TutorialList.tsx`, `FilterButton`): a square of the
 * field's height with the list glyph, and a dot while a framework is picked.
 * A phone draws the sliders glyph instead.
 */
const FrameworkFilter = ({ value, onChange }: FrameworkFilterProps) => {
  const on = value !== "all";
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={on ? `Framework: ${value}` : "Filter by framework"}
        render={
          <Button
            variant="tertiary"
            size="sm"
            className="relative"
            icon={
              <>
                <FilterIcon aria-hidden="true" className="max-md:hidden" />
                <SlidersIcon
                  aria-hidden="true"
                  className="hidden max-md:block"
                />
                {on ? (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary"
                  />
                ) : null}
              </>
            }
          />
        }
      />
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={6}>
          <Menu.Popup className="w-44">
            <Menu.RadioGroup
              value={value}
              onValueChange={(v) => onChange(v as Filter)}
            >
              <Menu.GroupLabel>Framework</Menu.GroupLabel>
              {FRAMEWORKS.map((f) => (
                <Menu.RadioItem key={f.value} value={f.value} closeOnClick>
                  {f.label}
                  <Menu.RadioItemIndicator />
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};

export default FrameworkFilter;
