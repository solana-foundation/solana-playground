import { Sidebar } from "@solana/ui/sidebar";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import BaseNavPin from "./BaseNavPin";

/** What the open tooltip says: the design system draws it in its portal */
const tipText = () =>
  waitFor(() => {
    const text = document.querySelector("[data-base-ui-portal]")?.textContent;
    if (!text) throw new Error("no tooltip yet");
    return text;
  });

it("shows what the pin does next in a tooltip, and asks for it on a press", async () => {
  const user = userEvent.setup();
  const onPinnedChange = vi.fn();
  render(
    <Sidebar.Root>
      <BaseNavPin pinned={false} onPinnedChange={onPinnedChange} />
    </Sidebar.Root>
  );
  const pin = screen.getByRole("button", { name: "Keep open" });
  await user.hover(pin);
  expect(await tipText()).toBe("Keep open");
  await user.click(pin);
  expect(onPinnedChange).toHaveBeenCalledWith(true);
});
