import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("@/entities/tutorial", async () => ({
  TutorialThumb: (await import("@/entities/tutorial/ui/TutorialRow"))
    .TutorialThumb,
}));

import type {
  BaseCatalogPageProps,
  CardOpen,
  CatalogCard,
  CatalogList,
} from "./BaseCatalogPage";
import BaseCatalogPage from "./BaseCatalogPage";

const card = (id: string, open?: CardOpen): CatalogCard => ({
  id,
  title: id,
  description: `About ${id}`,
  media: `/${id}.png`,
  tags: [{ label: "Native" }, { label: "SPL" }],
  open,
});
const ready = (...cards: CatalogCard[]): CatalogList => ({
  state: "ready",
  cards,
});

const draw = (props: Partial<BaseCatalogPageProps> = {}) => {
  const all: BaseCatalogPageProps = {
    label: "programs",
    query: props.query ?? "",
    onQuery: props.onQuery ?? vi.fn(),
    list: props.list ?? ready(card("spl-memo")),
    busy: props.busy ?? false,
    onOpen: props.onOpen ?? vi.fn(async () => {}),
  };
  return render(<BaseCatalogPage {...all} />);
};

const rowOf = (title: string) =>
  screen
    .getByRole("button", { name: `Open ${title}` })
    .closest("li") as HTMLElement;

it("titles the page and names its search field after it, reporting typing", () => {
  const onQuery = vi.fn();
  draw({ onQuery });

  expect(
    screen.getByRole("heading", { name: "Programs", level: 1 })
  ).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search programs" }), {
    target: { value: "memo" },
  });
  expect(onQuery).toHaveBeenCalledWith("memo");
});

it("draws a row per item with its description and its tags as badges", () => {
  draw({ list: ready(card("spl-memo"), card("spl-noop")) });

  expect(screen.getAllByRole("button", { name: /^Open / })).toHaveLength(2);
  const own = within(rowOf("spl-memo"));
  expect(own.getByText("About spl-memo")).toBeTruthy();
  expect(own.getByText("Native")).toBeTruthy();
  expect(own.getByText("SPL")).toBeTruthy();
});

it("opens the item from its row's title", () => {
  const onOpen = vi.fn(async () => {});
  draw({ onOpen });

  fireEvent.click(screen.getByRole("button", { name: "Open spl-memo" }));
  expect(onOpen).toHaveBeenCalledWith("spl-memo");
});

it("offers no second Open while one runs, from any row", () => {
  const onOpen = vi.fn(async () => {});
  draw({
    list: ready(
      card("spl-memo", { state: "running", text: "Downloading 1/3 files…" }),
      card("spl-noop")
    ),
    busy: true,
    onOpen,
  });

  for (const name of ["Open spl-memo", "Open spl-noop"]) {
    const button = screen.getByRole("button", { name }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
  }
  expect(onOpen).not.toHaveBeenCalled();
});

it("says so when nothing matches the query", () => {
  draw({ list: ready(), query: "zzz" });

  expect(screen.getByText("No programs match “zzz”.")).toBeTruthy();
});

it("empties the search from Clear search", () => {
  const onQuery = vi.fn();
  draw({ list: ready(), query: "zzz", onQuery });

  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(onQuery).toHaveBeenCalledWith("");
});

it("shows that the list is loading", () => {
  draw({ list: { state: "loading" } });

  expect(screen.getByText("Loading programs…")).toBeTruthy();
});

it("offers a retry when the list failed", () => {
  const onRetry = vi.fn();
  draw({ list: { state: "failed", message: "Could not load.", onRetry } });

  expect(screen.getByText("Could not load.")).toBeTruthy();
  expect(screen.queryByText("Loading programs…")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});

it("shows a row's own failure and progress inside that row only", () => {
  draw({
    list: ready(
      card("spl-memo", { state: "failed", message: "Rate limited" }),
      card("spl-noop", { state: "running", text: "Fetching files" })
    ),
  });

  const memo = within(rowOf("spl-memo"));
  const noop = within(rowOf("spl-noop"));
  expect(memo.getByRole("alert").textContent).toBe("Rate limited");
  expect(noop.queryByRole("alert")).toBeNull();
  expect(noop.getByText("Fetching files")).toBeTruthy();
});
