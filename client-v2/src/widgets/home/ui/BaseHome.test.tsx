import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { TutorialProgress } from "@/entities/tutorial";

import type { BaseHomeProps, HomeTutorial } from "./BaseHome";
import BaseHome from "./BaseHome";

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

const tutorial = (name: string): HomeTutorial => ({
  name,
  description: `${name} description`,
  level: "Beginner",
  framework: "Anchor",
});
const props = (start: BaseHomeProps["start"]): BaseHomeProps => ({
  tutorials: ["Hello Anchor", "B", "C", "D", "E", "F"].map(tutorial),
  programCount: 34,
  onTile: vi.fn(),
  onTutorial: vi.fn().mockResolvedValue(undefined),
  tutorialError: undefined,
  onAllTutorials: vi.fn(),
  onAsk: vi.fn(),
  start,
});
const draw = (p: BaseHomeProps) => {
  render(<BaseHome {...p} />);
  return within(screen.getByRole("region", { name: "Home" }));
};

it("asks the question and offers the assistant", () => {
  const home = draw(props(undefined));
  expect(
    home.getByRole("heading", { level: 1, name: "Where should we begin?" })
  ).toBeTruthy();
  expect(home.getByRole("textbox", { name: "Ask the assistant" })).toBeTruthy();
});

it("shows the two tiles with what each opens", () => {
  const home = draw(props(undefined));
  expect(home.getByRole("button", { name: "New project" })).toBeTruthy();
  expect(home.getByRole("button", { name: "Open a program" })).toBeTruthy();
  expect(home.queryByRole("button", { name: "Follow a tutorial" })).toBeNull();
  expect(home.getByText("Anchor or Native")).toBeTruthy();
  expect(home.getByText("34 real programs")).toBeTruthy();
});

it("shows an ellipsis while the program count loads", () => {
  const p = props(undefined);
  p.programCount = null;
  const home = draw(p);
  expect(home.getByText("… real programs")).toBeTruthy();
});

/** The tutorials' list, under its heading */
const tutorialList = (home: ReturnType<typeof draw>) =>
  within(home.getByRole("list", { name: "Tutorials" }));

it("shows four of the tutorials and links to all of them", () => {
  const p = props(undefined);
  const home = draw(p);
  expect(tutorialList(home).getAllByRole("button").length).toBe(4);
  expect(tutorialList(home).queryByRole("button", { name: "E" })).toBeNull();
  fireEvent.click(home.getByRole("button", { name: "See all" }));
  expect(p.onAllTutorials).toHaveBeenCalledTimes(1);
});

/** The DS card a title button sits in */
const cardOf = (title: HTMLElement) =>
  title.closest<HTMLElement>("[data-tutorial-row]");

it("draws a tutorial's image with the lesson's icon", () => {
  const home = draw(props(undefined));
  const card = cardOf(home.getByRole("button", { name: "Hello Anchor" }));
  const thumb = card?.firstElementChild as HTMLElement | null;
  expect(thumb?.getAttribute("aria-hidden")).toBe("true");
  expect(thumb?.querySelector("svg")).not.toBeNull();
});

it("writes a tutorial's level and framework as badges", () => {
  const home = draw(props(undefined));
  const card = cardOf(home.getByRole("button", { name: "Hello Anchor" }));
  // Two badges under the description, not one line of text
  expect(within(card as HTMLElement).getByText("Beginner")).toBeTruthy();
  expect(within(card as HTMLElement).getByText("Anchor")).toBeTruthy();
});

it("writes the level alone for a tutorial with no framework", () => {
  const p = props(undefined);
  p.tutorials = [
    {
      name: "Bare",
      description: "Bare description",
      level: "Beginner",
      framework: undefined,
    },
  ];
  const home = draw(p);
  const card = cardOf(home.getByRole("button", { name: "Bare" }));
  expect(within(card as HTMLElement).getByText("Beginner")).toBeTruthy();
  expect(within(card as HTMLElement).queryByText("Anchor")).toBeNull();
});

it("draws the tiles' icons bare, with no tile behind them", () => {
  const home = draw(props(undefined));
  for (const name of ["New project", "Open a program"]) {
    const card = home
      .getByRole("button", { name })
      .closest<HTMLElement>("[data-variant][data-orientation]");
    const glyph = card?.firstElementChild;
    expect(glyph?.getAttribute("data-slot")).toBe("brand-icon");
  }
});

it("opens the New project page from its tile", () => {
  const p = props(undefined);
  const home = draw(p);
  const tile = home.getByRole("button", { name: "New project" });
  expect(tile.hasAttribute("aria-expanded")).toBe(false);
  fireEvent.click(tile);
  expect(p.onTile).toHaveBeenCalledWith("new-project");
});

it("reports the other tile", () => {
  const p = props(undefined);
  const home = draw(p);
  fireEvent.click(home.getByRole("button", { name: "Open a program" }));
  expect(p.onTile).toHaveBeenCalledWith("programs");
});

it("opens a tutorial by name from its row", async () => {
  const p = props(undefined);
  const home = draw(p);
  await act(async () => {
    fireEvent.click(
      tutorialList(home).getByRole("button", { name: "Hello Anchor" })
    );
  });
  expect(p.onTutorial).toHaveBeenCalledWith("Hello Anchor");
});

it("hands the typed question to the assistant on Send, and clears the box", () => {
  const p = props(undefined);
  const home = draw(p);
  fireEvent.change(home.getByRole("textbox", { name: "Ask the assistant" }), {
    target: { value: "What is a PDA?" },
  });
  fireEvent.click(home.getByRole("button", { name: "Send" }));
  expect(p.onAsk).toHaveBeenCalledWith("What is a PDA?");
  expect(
    (
      home.getByRole("textbox", {
        name: "Ask the assistant",
      }) as HTMLTextAreaElement
    ).value
  ).toBe("");
});

it("sends nothing from an empty box", () => {
  const p = props(undefined);
  const home = draw(p);
  fireEvent.click(home.getByRole("button", { name: "Send" }));
  expect(p.onAsk).not.toHaveBeenCalled();
});

it("says beside Send what a send needs while no model can answer", () => {
  const p: BaseHomeProps = {
    tutorials: props(undefined).tutorials,
    programCount: 34,
    onTile: vi.fn(),
    onTutorial: vi.fn().mockResolvedValue(undefined),
    tutorialError: undefined,
    onAllTutorials: vi.fn(),
    onAsk: vi.fn(),
    start: undefined,
    sendHint: "Sign in or add a key to send",
  };
  const home = draw(p);
  // `sendHint` is the signal; the one line beside Send says what to do
  expect(home.getByText("Add an API key to ask an AI model")).toBeTruthy();
  // The box still takes the question: the panel asks for the sign-in
  fireEvent.change(home.getByRole("textbox", { name: "Ask the assistant" }), {
    target: { value: "What is a PDA?" },
  });
  fireEvent.click(home.getByRole("button", { name: "Send" }));
  expect(p.onAsk).toHaveBeenCalledWith("What is a PDA?");
});

it("lays out the 736 px column on the design system, a section gap apart", () => {
  draw(props(undefined));
  const home = screen.getByRole("region", { name: "Home" });
  expect(home.closest("[data-ds]")?.className).toMatch(/\bbg-page\b/);
  // min(50rem, 100%) less 2rem a side
  expect(home.className).toMatch(/\bmax-w-\[50rem\]/);
  expect(home.className).toMatch(/\bpx-3xl\b/);
  expect(home.className).toContain("gap-(--layout-app-section-y)");
});

it("offers the example on a first visit, below the tiles", async () => {
  const onRun = vi.fn().mockResolvedValue(undefined);
  const home = draw(props({ kind: "example", onRun }));
  const example = within(home.getByRole("region", { name: "Try an example" }));
  expect(
    example.getByRole("heading", { level: 2, name: "Unsure where to start?" })
  ).toBeTruthy();
  expect(
    example.getByText(
      "This program saves a number in an account and writes it to the logs."
    )
  ).toBeTruthy();
  const run = example.getByRole("button", { name: "Run it" });
  const ask = home.getByRole("textbox", { name: "Ask the assistant" });
  // The composer leads: Tab reaches it before Run it
  expect(
    ask.compareDocumentPosition(run) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  fireEvent.click(run);
  // A second press while the first runs does nothing
  fireEvent.click(run);
  await waitFor(() => expect(onRun).toHaveBeenCalledTimes(1));
  expect(
    home.queryByRole("region", { name: "Pick up where you left off" })
  ).toBeNull();
});

it("lists recent work on a return visit, and opens a row", async () => {
  const onOpen = vi.fn().mockResolvedValue(undefined);
  const entries = [
    { name: "a", kind: "project" as const, current: true },
    { name: "Hello Anchor", kind: "tutorial" as const, current: false },
  ];
  const progressOf = (): TutorialProgress => ({
    state: "started",
    page: 2,
    pages: 4,
  });
  const home = draw(props({ kind: "recent", entries, progressOf, onOpen }));
  expect(home.queryByRole("region", { name: "Try an example" })).toBeNull();
  const recent = within(
    home.getByRole("region", { name: "Pick up where you left off" })
  );
  expect(recent.getByText("Open now")).toBeTruthy();
  expect(recent.getByText("Project")).toBeTruthy();
  expect(recent.getByText("Tutorial · 2 of 4")).toBeTruthy();
  fireEvent.click(recent.getByRole("button", { name: "Open Hello Anchor" }));
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(entries[1]));
});

it("shows neither section when there is nothing to offer", () => {
  const home = draw(props(undefined));
  expect(home.queryByRole("region", { name: "Try an example" })).toBeNull();
  expect(
    home.queryByRole("region", { name: "Pick up where you left off" })
  ).toBeNull();
});

it("offers to check the account again once the automatic re-reads are spent", async () => {
  const onRetry = vi.fn().mockResolvedValue(undefined);
  const home = draw(props({ kind: "retry", onRetry }));
  expect(home.getByRole("status").textContent).toContain(
    "We could not check your account"
  );
  expect(home.queryByRole("region", { name: "Try an example" })).toBeNull();
  fireEvent.click(home.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
});
