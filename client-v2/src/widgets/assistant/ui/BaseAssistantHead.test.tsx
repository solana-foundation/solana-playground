import type { RemixiconComponentType } from "@remixicon/react";
import { RiLayoutRightLine, RiSideBarLine } from "@remixicon/react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/shared/ui/tooltip";
import { requireFor } from "@/test-utils/require-for";
import { findPopupText, queryPopupText } from "@/test-utils/tooltip";

import type { AiOffReason } from "../model/ai-off";
import type { HeadLabel } from "../model/head-label";
import type { DeleteKey } from "./BaseAssistantHead";
import { BaseAssistantHead } from "./BaseAssistantHead";

/** The path a Remix glyph draws, to tell which icon a button shows */
const glyphOf = (Glyph: RemixiconComponentType) =>
  renderToStaticMarkup(<Glyph />).match(/ d="([^"]+)"/)?.[1];

interface HeadChoice {
  wide?: boolean;
  canWiden?: boolean;
  side?: "left" | "right";
  /** What the caller's `focusPicked` does; takes focus by default */
  focusPicked?: () => boolean;
  deleteKey?: DeleteKey;
  label?: HeadLabel;
  off?: AiOffReason;
}

const HOSTED: HeadLabel = {
  kind: "model",
  lead: "Assistant · ",
  model: "GLM 5.3 Flash",
  tail: " · hosted",
};

const LONG = "deepseek/deepseek-chat-v3.1-terminus-instruct:free";

const KEYED_LONG: HeadLabel = {
  kind: "model",
  lead: "",
  model: LONG,
  tail: " · your OpenRouter key",
};

/** jsdom lays nothing out, so whether the head's model name is cut is stated */
const cutName = (cut: boolean) => {
  const text = screen.getByText(LONG);
  Object.defineProperty(text, "scrollWidth", { value: cut ? 300 : 100 });
  Object.defineProperty(text, "clientWidth", { value: 100 });
  return text;
};

const setup = (choice: HeadChoice = {}) => {
  const onSources = vi.fn();
  const onConnect = vi.fn();
  const focusPicked = vi.fn(() => choice.focusPicked?.() ?? true);
  const onWiden = vi.fn();
  const onHide = vi.fn();
  const onDeleteKey = vi.fn();
  render(
    <TooltipProvider>
      <BaseAssistantHead
        label={choice.label ?? HOSTED}
        off={choice.off}
        onSources={onSources}
        onConnect={onConnect}
        connectLabel="Connect a model…"
        focusPicked={focusPicked}
        wide={choice.wide ?? false}
        onWiden={onWiden}
        onHide={onHide}
        canWiden={choice.canWiden ?? true}
        side={choice.side ?? "left"}
        deleteKey={choice.deleteKey ?? "none"}
        onDeleteKey={onDeleteKey}
      />
    </TooltipProvider>
  );
  return {
    onSources,
    onConnect,
    focusPicked,
    onWiden,
    onHide,
    onDeleteKey,
    user: userEvent.setup(),
  };
};

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const more = () => screen.getByRole("button", { name: "More" });

describe("BaseAssistantHead", () => {
  beforeEach(() => vi.stubGlobal("ResizeObserver", NoopResizeObserver));
  afterEach(() => vi.unstubAllGlobals());

  it("reads the model in use", () => {
    setup();
    expect(
      screen.getByRole("heading", {
        name: "Assistant · GLM 5.3 Flash · hosted",
      })
    ).toBeTruthy();
  });

  it("reads Assistant alone with no model", () => {
    setup({ label: { kind: "plain", text: "Assistant" } });
    expect(screen.getByRole("heading", { name: "Assistant" })).toBeTruthy();
  });

  it("cuts only the model's name, keeping the words around it whole", () => {
    setup({
      label: KEYED_LONG,
    });
    expect(screen.getByText(LONG).className).toContain("truncate");
    expect(screen.getByText(LONG).hasAttribute("data-overflow")).toBe(true);
    expect(screen.getByText("· your OpenRouter key").className).toContain(
      "shrink-0"
    );
  });

  it("shows a cut model name whole in a tooltip on hover", async () => {
    const { user } = setup({
      label: KEYED_LONG,
    });
    await user.hover(cutName(true));
    expect(await findPopupText(LONG)).toBeTruthy();
  });

  it("shows no tooltip for a model name that fits", async () => {
    const { user } = setup({ label: KEYED_LONG });
    await user.hover(cutName(false));
    expect(queryPopupText(LONG)).toBeUndefined();
  });

  it("lists the three items under More, Clear conversation disabled", async () => {
    const { user } = setup();
    await user.click(more());
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Sources and tools",
      "Connect a model…",
      "Clear conversation",
    ]);
    expect(
      (
        await screen.findByRole("menuitem", { name: "Clear conversation" })
      ).getAttribute("aria-disabled")
    ).toBe("true");
  });

  it("says why Clear conversation is disabled", async () => {
    const { user } = setup();
    await user.click(more());
    const item = await screen.findByRole("menuitem", {
      name: "Clear conversation",
    });
    // The item takes no pointer events while disabled; its wrapper does
    await user.hover(requireFor("the item's row")(item.parentElement));
    expect(await findPopupText("Coming soon")).toBeTruthy();
  });

  it("offers Delete my key only while a key is held, and forgets it", async () => {
    const { user, onDeleteKey } = setup({ deleteKey: "ready" });
    await user.click(more());
    expect(
      (await screen.findAllByRole("menuitem")).map((item) => item.textContent)
    ).toEqual([
      "Sources and tools",
      "Connect a model…",
      "Delete my key",
      "Clear conversation",
    ]);
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete my key" })
    );
    expect(onDeleteKey).toHaveBeenCalledTimes(1);
  });

  it("keeps Delete my key disabled during a turn, and says why", async () => {
    const { user, onDeleteKey } = setup({ deleteKey: "busy" });
    await user.click(more());
    const item = await screen.findByRole("menuitem", { name: "Delete my key" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    // The item takes no pointer events while disabled; its wrapper does
    await user.hover(requireFor("the item's row")(item.parentElement));
    expect(await findPopupText("Finish this turn first")).toBeTruthy();
    expect(onDeleteKey).not.toHaveBeenCalled();
  });

  it("opens Sources and tools and Connect a model from their items", async () => {
    const { user, onSources, onConnect } = setup();
    await user.click(more());
    await user.click(
      await screen.findByRole("menuitem", { name: /Sources and tools/ })
    );
    expect(onSources).toHaveBeenCalledTimes(1);
    await user.click(more());
    await user.click(
      await screen.findByRole("menuitem", { name: /Connect a model/ })
    );
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("hands focus to the picked view once the menu has closed", async () => {
    const field = document.createElement("input");
    document.body.append(field);
    try {
      // The view Connect a model opened takes focus, as the widget's does
      const { user, focusPicked } = setup({
        focusPicked: () => {
          field.focus();
          return true;
        },
      });
      await user.click(more());
      await user.click(
        await screen.findByRole("menuitem", { name: /Connect a model/ })
      );
      expect(screen.queryByRole("menu")).toBeNull();
      expect(focusPicked).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(field);
    } finally {
      field.remove();
    }
  });

  it("gives focus back to More when the picked view takes none", async () => {
    const { user } = setup({ focusPicked: () => false });
    await user.click(more());
    await screen.findByRole("menu");
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more()));
  });

  it("gives focus back to More when the menu is dismissed", async () => {
    const { user, focusPicked } = setup();
    await user.click(more());
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(focusPicked).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(more()));
  });

  it("has no letter shortcuts: S and K pick nothing, open or closed", async () => {
    const { user, onSources, onConnect } = setup();
    await user.click(more());
    // No hint is drawn beside the items
    expect(screen.queryByText("S")).toBeNull();
    expect(screen.queryByText("K")).toBeNull();
    await user.keyboard("k");
    expect(onConnect).not.toHaveBeenCalled();
    expect(onSources).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    more().focus();
    await user.keyboard("sk");
    expect(onSources).not.toHaveBeenCalled();
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("widens, and its label follows wide", async () => {
    const { user, onWiden } = setup();
    await user.click(
      screen.getByRole("button", { name: "Widen the assistant" })
    );
    expect(onWiden).toHaveBeenCalledTimes(1);
  });

  it("offers to narrow once wide", () => {
    setup({ wide: true });
    expect(
      screen.getByRole("button", { name: "Narrow the assistant" })
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Widen the assistant" })
    ).toBeNull();
  });

  it("offers no Widen where it cannot widen", () => {
    setup({ canWiden: false });
    expect(screen.queryByRole("button", { name: /Widen|Narrow/ })).toBeNull();
  });

  it("points Collapse at the edge the assistant goes to", () => {
    setup();
    const icon = () =>
      screen
        .getByRole("button", { name: "Collapse assistant" })
        .querySelector("svg path")
        ?.getAttribute("d");
    expect(icon()).toBe(glyphOf(RiSideBarLine));
    cleanup();
    setup({ side: "right" });
    expect(icon()).toBe(glyphOf(RiLayoutRightLine));
  });

  it("hides as Collapse assistant", async () => {
    const { user, onHide } = setup();
    await user.click(
      screen.getByRole("button", { name: "Collapse assistant" })
    );
    expect(onHide).toHaveBeenCalledTimes(1);
  });
});

it("is the frame's 44 px column bar", () => {
  setup();
  const head = requireFor("the heading's bar")(
    screen.getByRole("heading", { name: "Assistant · GLM 5.3 Flash · hosted" })
      .parentElement
  );
  expect(head.className).toMatch(/\bh-11\b/);
  expect(head.className).toMatch(/\bborder-b\b/);
});

it("keeps its icon buttons 44 px on a phone", () => {
  setup();
  expect(
    screen.getByRole("button", { name: "Collapse assistant" }).className
  ).toContain("max-md:size-11");
});

describe("BaseAssistantHead, the off status", () => {
  const status = () => document.getElementById("assistant-status");

  it("shows no status while the assistant can answer", () => {
    setup();
    expect(status()).toBeNull();
  });

  it("says Off with no hosted key or nobody signed in", () => {
    setup({ off: "no-key" });
    expect(status()?.textContent).toBe("Off");
  });

  it("says Off to a signed-out user", () => {
    setup({ off: "signed-out" });
    expect(status()?.textContent).toBe("Off");
  });

  it("says Not responding where the model could not be reached, with a red dot", () => {
    setup({ off: "unreachable" });
    expect(status()?.textContent).toBe("Not responding");
    expect(
      status()
        ?.querySelector('[data-slot="status-dot"]')
        ?.getAttribute("data-variant")
    ).toBe("error");
  });
});
