import { Menu } from "@solana/ui/menu";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { GITHUB_LINKS } from "../lib/github-links";
import { BaseFeedbackMenuItems } from "./BaseFeedbackMenuItems";

const draw = (canShare: boolean, onShare = vi.fn(), onGithub = vi.fn()) => {
  render(
    <Menu.Root>
      <Menu.Trigger>Open</Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner>
          <Menu.Popup>
            <BaseFeedbackMenuItems
              canShare={canShare}
              onShare={onShare}
              onGithub={onGithub}
            />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
  return userEvent.click(screen.getByRole("button", { name: "Open" }));
};

const itemNames = async () =>
  (await screen.findAllByRole("menuitem")).map((item) =>
    item.textContent?.trim()
  );

it("offers Share feedback first where a send can succeed", async () => {
  await draw(true);
  expect(await itemNames()).toEqual(["Share feedback", "Report a bug"]);
});

it("offers only Report a bug where it cannot", async () => {
  await draw(false);
  expect(await itemNames()).toEqual(["Report a bug"]);
});

it("opens Report a bug on the issue list in a new tab", async () => {
  const onGithub = vi.fn();
  await draw(false, vi.fn(), onGithub);
  const item = await screen.findByRole("menuitem", { name: "Report a bug" });
  expect(item.getAttribute("href")).toBe(GITHUB_LINKS.bug);
  expect(item.getAttribute("target")).toBe("_blank");
  expect(item.getAttribute("rel")).toBe("noopener noreferrer");
  await userEvent.click(item);
  expect(onGithub).toHaveBeenCalledExactlyOnceWith("bug");
});

it("opens the form from Share feedback", async () => {
  const onShare = vi.fn();
  await draw(true, onShare);
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "Share feedback" })
  );
  expect(onShare).toHaveBeenCalledOnce();
});
