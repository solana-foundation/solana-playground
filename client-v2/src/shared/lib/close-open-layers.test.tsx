// closeOpenLayers against the design system's real popups (Base UI), as
// rendered: the in-source block checks the selectors on hand-built DOM, this
// checks that Base UI still renders what they look for and closes on the
// Escape sent.
import { Menu } from "@solana/ui/menu";
import { Popover } from "@solana/ui/popover";
import { Tooltip } from "@solana/ui/tooltip";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { closeOpenLayers } from "./close-open-layers";

/** Base UI's open positioners, the layers closeOpenLayers looks for */
const openLayers = () =>
  document.querySelectorAll(
    '[data-base-ui-portal] [role="presentation"][data-side][data-open]'
  );

describe("shared/lib/close-open-layers with Base UI", () => {
  it("closes an open DS popover and names its trigger", async () => {
    render(
      <Popover.Root defaultOpen>
        <Popover.Trigger>Details</Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner>
            <Popover.Popup>
              <button type="button">Inside</button>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    );
    expect(openLayers()).toHaveLength(1);
    screen.getByRole("button", { name: "Inside" }).focus();

    const trigger = await act(() => closeOpenLayers());

    expect(openLayers()).toHaveLength(0);
    expect(trigger).toBe(screen.getByRole("button", { name: "Details" }));
  });

  it("closes an open DS tooltip", async () => {
    render(
      <Tooltip.Provider>
        <Tooltip.Root defaultOpen>
          <Tooltip.Trigger>Copy</Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner>
              <Tooltip.Popup>Copy address</Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    );
    expect(openLayers()).toHaveLength(1);

    await act(() => closeOpenLayers());

    expect(openLayers()).toHaveLength(0);
  });

  it("closes a DS menu opened from its trigger", async () => {
    render(
      <Menu.Root>
        <Menu.Trigger>Project</Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner>
            <Menu.Popup>
              <Menu.Item>Rename</Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Project" }))
    );
    expect(openLayers()).toHaveLength(1);

    await act(() => closeOpenLayers());

    expect(openLayers()).toHaveLength(0);
  });
});
