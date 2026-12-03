import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { BasePhoneHomeProps } from "./BasePhoneHome";
import BasePhoneHome from "./BasePhoneHome";

// The entity's entry reaches the store; these tests need only its row
// The DS composer measures its text with a `ResizeObserver`, which jsdom lacks
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => vi.stubGlobal("ResizeObserver", NoopResizeObserver));
afterEach(() => vi.unstubAllGlobals());

vi.mock("@/entities/tutorial", async () => ({
  TutorialRow: (await import("@/entities/tutorial/ui/TutorialRow")).default,
}));

const props = (): BasePhoneHomeProps => ({
  quickstarts: [
    {
      id: "continue",
      workspace: "counter",
      title: "Continue counter",
      description: "Your last project",
    },
    {
      id: "new",
      framework: "Anchor",
      title: "New Anchor project",
      description: "A working starter",
    },
    {
      id: "tutorial",
      name: "Hello Anchor",
      framework: "Anchor",
      title: "Hello Anchor",
      description: "Beginner tutorial",
    },
  ],
  tutorialCount: 16,
  programCount: 34,
  onQuickstart: vi.fn().mockResolvedValue(undefined),
  onBrowse: vi.fn(),
  onAsk: vi.fn(),
});
const draw = (p: BasePhoneHomeProps) => {
  render(<BasePhoneHome {...p} />);
  return within(screen.getByRole("region", { name: "Home" }));
};

it("asks the question and offers the assistant", () => {
  const home = draw(props());
  expect(
    home.getByRole("heading", { level: 1, name: "Where should we begin?" })
  ).toBeTruthy();
  expect(home.getByRole("textbox", { name: "Ask the assistant" })).toBeTruthy();
});

it("shows the quick starts in order, one strong line each, then Browse", () => {
  const home = draw(props());
  const nav = within(home.getByRole("navigation", { name: "Quick start" }));
  const buttons = nav.getAllByRole("button");
  expect(buttons.map((b) => b.textContent)).toEqual([
    "Continue counter",
    "New Anchor project",
    "Follow the Hello Anchor tutorial",
    "Browse tutorials",
  ]);
});

it("draws each row with a small icon and no description", () => {
  const home = draw(props());
  const nav = within(home.getByRole("navigation", { name: "Quick start" }));
  for (const row of nav.getAllByRole("button")) {
    expect(row.firstElementChild?.tagName.toLowerCase()).toBe("svg");
  }
  expect(nav.queryByText("Your last project")).toBeNull();
});

it("reports a pressed quick start by its id", async () => {
  const p = props();
  const home = draw(p);
  // Async: a quick start is an AsyncButton, which settles once its promise does
  await act(async () => {
    fireEvent.click(home.getByRole("button", { name: /New Anchor project/ }));
  });
  expect(p.onQuickstart).toHaveBeenCalledWith(p.quickstarts[1]);
});

it("disables a quick start while its promise runs", async () => {
  const p = props();
  let settle: () => void = () => {};
  p.onQuickstart = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        settle = resolve;
      })
  );
  const home = draw(p);
  const button = home.getByRole("button", { name: /Hello Anchor/ });
  fireEvent.click(button);
  expect((button as HTMLButtonElement).disabled).toBe(true);
  expect(button.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(button);
  expect(p.onQuickstart).toHaveBeenCalledTimes(1);
  await act(async () => settle());
  await vi.waitFor(() =>
    expect((button as HTMLButtonElement).disabled).toBe(false)
  );
});

it("opens Browse and the assistant", () => {
  const p = props();
  const home = draw(p);
  fireEvent.click(home.getByRole("button", { name: "Browse tutorials" }));
  expect(p.onBrowse).toHaveBeenCalledTimes(1);
  fireEvent.change(home.getByRole("textbox", { name: "Ask the assistant" }), {
    target: { value: "What is a PDA?" },
  });
  fireEvent.click(home.getByRole("button", { name: "Send" }));
  expect(p.onAsk).toHaveBeenCalledWith("What is a PDA?");
});
