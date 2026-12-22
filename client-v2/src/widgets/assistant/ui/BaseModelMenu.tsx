import { RiPlugFill, RiPlugLine } from "@remixicon/react";
import { Button } from "@solana/ui/button";
import { icon } from "@solana/ui/icon";
import { Menu } from "@solana/ui/menu";

import type { ModelOption, ModelShown } from "../model/choice";
import { OverflowTooltip } from "./OverflowTooltip";

const PlugIcon = icon(RiPlugLine, RiPlugFill);

/**
 * The composer's model button: a ghost `sm` button in the chips' grey, 48 px
 * high on a phone, as + and Send beside it. `data-slot="composer-model"` names it for the tests and
 * the specs, which find it by it.
 */
const MODEL = "max-md:h-12 text-subtle";

/** Whether an option is the one the composer shows: the default by its provider, a keyed one by provider and model id */
const isShown = (model: ModelShown, option: ModelOption) => {
  if (model.kind === "default") return option.provider === "default";
  if (model.kind === "keyed") {
    return option.provider === model.provider && option.model === model.model;
  }
  return false;
};

/**
 * The composer's model button: opens the model menu, or Connect a model when
 * there is nothing to send to. At most 12rem wide, so a long model id ends in
 * "…" rather than pushing Effort and Send out of the box; the cut name shows
 * whole in a tooltip and in the menu.
 */
export function BaseModelMenu({
  model,
  options,
  onPick,
  onConnect,
  disabled,
}: {
  model: ModelShown;
  options: ModelOption[];
  onPick(o: ModelOption): void;
  onConnect(): void;
  disabled: boolean;
}) {
  if (model.kind === "checking") {
    // Takes the place of the label the probe is about to settle, so the
    // button does not first offer to connect and then rename itself
    return (
      <Button
        data-slot="composer-model"
        variant="ghost"
        size="sm"
        className={MODEL}
        disabled
        aria-label="Checking the model…"
      >
        <span aria-hidden="true">…</span>
      </Button>
    );
  }
  if (model.kind === "none") {
    return (
      // The one thing to do in the box while nothing is connected, so it
      // reads as a button: the strong text and a plug, not the chips' grey
      <Button
        data-slot="composer-model"
        variant="ghost"
        size="sm"
        className="max-md:h-12"
        startIcon={<PlugIcon aria-hidden />}
        onClick={onConnect}
        disabled={disabled}
      >
        Connect a model
      </Button>
    );
  }
  const current = options.findIndex((option) => isShown(model, option));
  return (
    <Menu.Root>
      {/* The menu's trigger renders the tooltip's: its open state is the one
          the button keeps */}
      <Menu.Trigger
        disabled={disabled}
        render={
          <OverflowTooltip label={model.label}>
            <Button
              data-slot="composer-model"
              variant="ghost"
              size="sm"
              disabled={disabled}
              // The DS button sets its label in a span of its own: that one
              // shrinks, so the name inside it can be cut
              className={`${MODEL} max-w-48 min-w-0 [&>span]:min-w-0 [&>span]:overflow-hidden`}
            >
              <span data-overflow="" className="block truncate">
                {model.label}
              </span>
            </Button>
          </OverflowTooltip>
        }
      />
      <Menu.Portal>
        <Menu.Positioner>
          <Menu.Popup className="max-w-[min(20rem,calc(100vw-2rem))] min-w-56">
            <Menu.RadioGroup
              value={current < 0 ? "" : String(current)}
              onValueChange={(index) => {
                const picked = options[Number(index)];
                if (picked) onPick(picked);
              }}
            >
              <Menu.GroupLabel>Model</Menu.GroupLabel>
              {options.map((option, index) => (
                <Menu.RadioItem
                  key={`${option.provider}:${option.model ?? ""}`}
                  value={String(index)}
                  closeOnClick
                >
                  <Menu.RadioItemIndicator />
                  {/* A model id has no spaces: it breaks anywhere rather than
                      widening the menu past the screen */}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5 [overflow-wrap:anywhere]">
                    <span>{option.label}</span>
                    {option.provider === "default" && (
                      <span className="type-body-xs text-subtle">
                        no key needed
                      </span>
                    )}
                  </span>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
            <Menu.Separator />
            <Menu.Item onClick={onConnect}>Connect with a key…</Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
