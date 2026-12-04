import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ImportFromUrlProps } from "@/features/new-project";
import {
  initLogger,
  memoryProvider as memoryLogs,
  resetLogger,
} from "@/shared/lib/logger";
import {
  initTelemetry,
  memoryProvider,
  resetTelemetry,
} from "@/shared/lib/telemetry";
import { requireFor } from "@/test-utils/require-for";

const utils = vi.hoisted(() => {
  class ImportCancelledError extends Error {}
  return {
    ImportCancelledError,
    PgGithub: { import: vi.fn() },
    PgTutorial: {
      all: [
        {
          name: "Hello Anchor",
          description: "Hello world with Anchor",
          thumbnail: "/hello.png",
          level: "Beginner",
          framework: "Anchor",
          authors: [{ name: "acheron" }],
          pageCount: 6,
        },
      ],
      open: vi.fn(),
    },
    PgView: { setToast: vi.fn() },
  };
});
vi.mock("@/utils", () => utils);
/** The program registry's body, by URL: `fetch` answers `/programs/programs.json` with it */
const listing = vi.hoisted(() => vi.fn());
const realFetch = globalThis.fetch;
// Each test, since the config resets every mock before one
beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    input === "/programs/programs.json"
      ? ({
          ok: true,
          status: 200,
          json: async () => listing(input),
        } as Response)
      : realFetch(input, init)
  );
});
// Each tutorial's progress, by name: new unless a test says otherwise
const progress = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/entities/tutorial", async () => ({
  startTutorials: (await import("@/entities/tutorial/model/start-ladder"))
    .startTutorials,
  TutorialCover: (await import("@/entities/tutorial/ui/art/TutorialCover"))
    .default,
  useTutorialProgress: () => (name: string) =>
    progress.get(name) ?? { state: "new" },
}));
// What New project gave Start from scratch for a failure, kept past unmount
const scratch = vi.hoisted(() => ({
  onFailed: undefined as ((message: string) => void) | undefined,
}));
vi.mock("@/features/new-project", () => ({
  // Stands in for Start from scratch: it waits on `held`, says when it runs
  StartFromScratch: ({
    held,
    onRunning,
    onFailed,
  }: {
    held: boolean;
    onRunning: (running: boolean) => void;
    onFailed: (message: string) => void;
  }) => {
    scratch.onFailed = onFailed;
    return (
      <button
        type="button"
        data-testid="scratch"
        disabled={held}
        onClick={() => onRunning(true)}
      >
        Start
      </button>
    );
  },
  // Stands in for Import from GitHub, which has tests of its own: it waits on
  // `held`, says when it runs, and keeps what New project gave it
  ImportFromUrl: (props: ImportFromUrlProps) => {
    linkCard.props = props;
    return (
      <button
        type="button"
        data-testid="import"
        disabled={props.held}
        onClick={() => props.onRunning?.(true)}
      >
        Import
      </button>
    );
  },
}));
// What New project gave Import from GitHub, kept past unmount
const linkCard = vi.hoisted(() => ({
  props: undefined as ImportFromUrlProps | undefined,
}));
const mockImportLink = vi.hoisted(() => vi.fn());
vi.mock("../model/link-import", () => ({ importLink: mockImportLink }));

import { catalogPage } from "../model/catalog-page";
import type { CatalogPage } from "../model/telemetry";
import { useNewProject } from "../model/use-new-project";
import NewProjectView from "./NewProject";

/** Closes the page New project is, as `NewProjectPage` gives it */
const close = vi.fn();

/** The page's component: it holds the state, as `NewProjectPage` does */
const NewProject = ({ initialTab }: { initialTab?: CatalogPage }) => (
  <NewProjectView project={useNewProject(close, initialTab)} />
);

const PROGRAM = {
  name: "drift",
  description: "Perps",
  repo: "https://github.com/x/drift",
  icon: "/drift.png",
  framework: "Anchor",
  categories: ["DeFi"],
};

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let sent: ReturnType<typeof memoryProvider>;
let logged: ReturnType<typeof memoryLogs>;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  listing.mockReset().mockResolvedValue([PROGRAM]);
  utils.PgGithub.import.mockReset().mockResolvedValue(undefined);
  utils.PgTutorial.open.mockReset().mockResolvedValue(undefined);
  close.mockReset();
  progress.clear();
  utils.PgView.setToast.mockReset();
  sent = memoryProvider();
  initTelemetry({ providers: [sent] });
  logged = memoryLogs();
  initLogger({ providers: [logged] });
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetTelemetry();
  resetLogger();
});

const named = (name: string) => sent.events.filter((e) => e.name === name);
const choice = (name: RegExp) => screen.getByRole("radio", { name });

it("holds Start from scratch, the two lists with their counts, and the tutorials", async () => {
  render(<NewProject />);

  expect(screen.getByTestId("scratch")).toBeTruthy();
  expect(choice(/Tutorials/).textContent).toBe("Tutorials1");
  expect(choice(/Programs/).textContent).toBe("Programs…");
  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs1"));
  expect(choice(/Tutorials/).getAttribute("aria-checked")).toBe("true");
  expect(
    screen.getByRole("button", { name: "Open Hello Anchor" })
  ).toBeTruthy();
  expect(
    screen.getByRole("searchbox", { name: "Search tutorials" })
  ).toBeTruthy();
});

it("draws each tutorial as the tutorial card, with its level and framework", async () => {
  render(<NewProject />);

  const open = screen.getByRole("button", { name: "Open Hello Anchor" });
  const card = requireFor("the tutorial card")(
    open.closest<HTMLElement>('[data-slot="action-card"]')
  );
  expect(within(card).getByText("Beginner · Anchor")).toBeTruthy();
  expect(within(card).queryByText(/\d+ of \d+/)).toBeNull();
  expect(within(card).getAllByRole("button")).toEqual([open]);
  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs1"));
});

it("offers only the start ladder's tutorials, and counts only those", async () => {
  utils.PgTutorial.all.push(
    {
      name: "Hello Solana",
      description: "Hello world without a framework",
      thumbnail: "/solana.png",
      level: "Beginner",
      framework: "Native",
      authors: [{ name: "acheron" }],
      pageCount: 4,
    },
    {
      name: "Lumberjack",
      description: "A game on Solana",
      thumbnail: "/lumberjack.png",
      level: "Intermediate",
      framework: "Anchor",
      authors: [{ name: "Jonas Hahn" }],
      pageCount: 5,
    }
  );
  render(<NewProject />);

  expect(choice(/Tutorials/).textContent).toBe("Tutorials2");
  expect(
    screen.getByRole("button", { name: "Open Hello Anchor" })
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open Lumberjack" })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Open Hello Solana" })
  ).toBeNull();
  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs1"));
  utils.PgTutorial.all.pop();
  utils.PgTutorial.all.pop();
});

it("shows a failed tutorial Open on its own card and frees the others", async () => {
  utils.PgTutorial.all.push({
    name: "Lumberjack",
    description: "A game on Solana",
    thumbnail: "/lumberjack.png",
    level: "Intermediate",
    framework: "Anchor",
    authors: [{ name: "Jonas Hahn" }],
    pageCount: 5,
  });
  utils.PgTutorial.open.mockRejectedValueOnce(new Error("gone"));
  render(<NewProject />);

  const anchor = screen.getByRole("button", { name: "Open Hello Anchor" });
  await act(async () => fireEvent.click(anchor));

  const card = (b: HTMLElement) =>
    requireFor("the tutorial card")(
      b.closest<HTMLElement>('[data-slot="action-card"]')
    );
  expect(within(card(anchor)).getByRole("alert").textContent).toBe("gone");
  const other = screen.getByRole("button", { name: "Open Lumberjack" });
  expect(within(card(other)).queryByRole("alert")).toBeNull();
  expect(other).toHaveProperty("disabled", false);
  expect(close).not.toHaveBeenCalled();
  expect(utils.PgView.setToast).not.toHaveBeenCalled();
  utils.PgTutorial.all.pop();
});

it("continues a started tutorial from the page it is on", async () => {
  progress.set("Hello Anchor", { state: "started", page: 2, pages: 6 });
  render(<NewProject />);

  expect(
    screen.getByRole("button", { name: "Continue Hello Anchor" })
  ).toBeTruthy();
  expect(screen.getByText("2 of 6")).toBeTruthy();
  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs1"));
});

it("keeps the programs' own card, with its Open button", async () => {
  render(<NewProject initialTab="programs" />);

  const open = await screen.findByRole("button", { name: "Open drift" });
  expect(open.textContent).toBe("Open");
});

it("switches to the programs and measures the switch", async () => {
  render(<NewProject />);

  fireEvent.click(choice(/Programs/));

  expect(
    await screen.findByRole("button", { name: "Open drift" })
  ).toBeTruthy();
  expect(
    screen.getByRole("searchbox", { name: "Search programs" })
  ).toBeTruthy();
  expect(named("catalog_tab_switched").map((e) => e.params)).toEqual([
    { tab: "programs" },
  ]);
});

it("opens on the tab it is given", async () => {
  render(<NewProject initialTab="programs" />);

  expect(
    await screen.findByRole("button", { name: "Open drift" })
  ).toBeTruthy();
  expect(named("catalog_tab_switched")).toEqual([]);
});

it("counts programs it could not read as ? and offers Try again", async () => {
  listing
    .mockReset()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([PROGRAM]);
  render(<NewProject initialTab="programs" />);

  const alert = await screen.findByRole("alert");
  expect(choice(/Programs/).textContent).toBe("Programs?");
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("button", { name: "Open drift" })
  ).toBeTruthy();
});

it("closes the page once a card opens, and only then", async () => {
  render(<NewProject />);
  const open = screen.getByRole("button", { name: "Open Hello Anchor" });

  utils.PgTutorial.open.mockRejectedValueOnce(new Error("gone"));
  await act(async () => fireEvent.click(open));
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByText("gone")).toBeTruthy();

  await act(async () => fireEvent.click(open));
  expect(close).toHaveBeenCalledTimes(1);
});

it("keeps a failed program list off the Tutorials list", async () => {
  listing.mockReset().mockRejectedValue(new Error("offline"));
  render(<NewProject />);

  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs?"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Open Hello Anchor" })
  ).toBeTruthy();
});

/** A promise and what settles it, for an Open held mid-way */
const held = () => {
  let release!: () => void;
  let fail!: (e: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release, fail };
};

it("holds the other list's Opens and Start while one Open runs", async () => {
  const open = held();
  utils.PgTutorial.open.mockReturnValueOnce(open.promise);
  render(<NewProject />);
  fireEvent.click(screen.getByRole("button", { name: "Open Hello Anchor" }));

  fireEvent.click(choice(/Programs/));
  const drift = await screen.findByRole("button", { name: "Open drift" });
  expect(drift).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "drift" }));
  expect(screen.getByTestId("scratch")).toHaveProperty("disabled", true);
  expect(screen.getByTestId("import")).toHaveProperty("disabled", true);
  expect(utils.PgGithub.import).not.toHaveBeenCalled();

  await act(async () => open.release());
  expect(close).toHaveBeenCalledTimes(1);
});

it("holds every card while Start makes a project", async () => {
  render(<NewProject />);

  fireEvent.click(screen.getByTestId("scratch"));

  expect(
    screen.getByRole("button", { name: "Open Hello Anchor" })
  ).toHaveProperty("disabled", true);
  expect(screen.getByTestId("import")).toHaveProperty("disabled", true);
  // The program count lands after the listing's fetch, past the last assertion
  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs1"));
});

it("keeps the page for a cancelled import, and says nothing", async () => {
  utils.PgGithub.import.mockRejectedValueOnce(new utils.ImportCancelledError());
  render(<NewProject initialTab="programs" />);

  const drift = await screen.findByRole("button", { name: "Open drift" });
  await act(async () => fireEvent.click(drift));

  expect(close).not.toHaveBeenCalled();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("shows a failed import on its card and keeps the page", async () => {
  utils.PgGithub.import.mockRejectedValueOnce(new Error("Rate limited"));
  render(<NewProject initialTab="programs" />);

  const drift = await screen.findByRole("button", { name: "Open drift" });
  await act(async () => fireEvent.click(drift));

  expect(screen.getByRole("alert").textContent).toBe("Rate limited");
  expect(close).not.toHaveBeenCalled();
});

it("keeps one query for both lists and counts each list whole", async () => {
  render(<NewProject />);
  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs1"));

  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search tutorials" }),
    {
      target: { value: "zzz" },
    }
  );
  fireEvent.click(choice(/Programs/));

  expect(
    screen.getByRole("searchbox", { name: "Search programs" })
  ).toHaveProperty("value", "zzz");
  expect(choice(/Tutorials/).textContent).toBe("Tutorials1");
  expect(choice(/Programs/).textContent).toBe("Programs1");
});

it("toasts an Open that fails after the page was left", async () => {
  const open = held();
  utils.PgTutorial.open.mockReturnValueOnce(open.promise);
  const { unmount } = render(<NewProject />);
  fireEvent.click(screen.getByRole("button", { name: "Open Hello Anchor" }));

  unmount();
  await act(async () => open.fail(new Error("gone")));

  expect(utils.PgView.setToast).toHaveBeenCalledTimes(1);
});

it("leaves a reopened page open when an Open from the earlier visit ends", async () => {
  const open = held();
  utils.PgTutorial.open.mockReturnValueOnce(open.promise);
  const { unmount } = render(<NewProject />);
  fireEvent.click(screen.getByRole("button", { name: "Open Hello Anchor" }));

  // Left, then opened again while the first Open still runs
  unmount();
  catalogPage.close();
  catalogPage.open("new-project", "nav");
  render(<NewProject />);
  await act(async () => open.release());

  expect(close).not.toHaveBeenCalled();
});

it("closes the page when an Open ends after it remounted in the same visit", async () => {
  const open = held();
  utils.PgTutorial.open.mockReturnValueOnce(open.promise);
  const { unmount } = render(<NewProject />);
  fireEvent.click(screen.getByRole("button", { name: "Open Hello Anchor" }));

  // The project switch under the page remounts it; the visit goes on
  unmount();
  render(<NewProject />);
  await act(async () => open.release());

  expect(close).toHaveBeenCalledTimes(1);
});

it("toasts an Open that fails while its list is not the one shown", async () => {
  const open = held();
  utils.PgTutorial.open.mockReturnValueOnce(open.promise);
  render(<NewProject />);
  fireEvent.click(screen.getByRole("button", { name: "Open Hello Anchor" }));

  fireEvent.click(choice(/Programs/));
  await screen.findByRole("button", { name: "Open drift" });
  await act(async () => open.fail(new Error("gone")));

  expect(utils.PgView.setToast).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
});

it("toasts a Start that fails after the page was left, and only then", async () => {
  const { unmount } = render(<NewProject />);
  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs1"));

  act(() => scratch.onFailed?.("Workspace already exists"));
  expect(utils.PgView.setToast).not.toHaveBeenCalled();

  unmount();
  scratch.onFailed?.("Workspace already exists");
  expect(utils.PgView.setToast).toHaveBeenCalledTimes(1);
});

it("hands Import from GitHub the link import", () => {
  render(<NewProject />);
  expect(linkCard.props?.importLink).toBe(mockImportLink);
});

it("holds Start and every card while an import runs", async () => {
  render(<NewProject />);

  fireEvent.click(screen.getByTestId("import"));

  expect(screen.getByTestId("scratch")).toHaveProperty("disabled", true);
  const open = screen.getByRole("button", { name: "Open Hello Anchor" });
  expect(open).toHaveProperty("disabled", true);
  fireEvent.click(open);
  expect(utils.PgTutorial.open).not.toHaveBeenCalled();

  act(() => linkCard.props?.onRunning?.(false));
  expect(screen.getByTestId("scratch")).toHaveProperty("disabled", false);
  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs1"));
});

it("closes the page once the import opens the project", () => {
  render(<NewProject />);
  expect(close).not.toHaveBeenCalled();

  act(() => linkCard.props?.onImported?.());

  expect(close).toHaveBeenCalledTimes(1);
});

it("toasts an import that fails after the page was left, and only then", async () => {
  const { unmount } = render(<NewProject />);
  await waitFor(() => expect(choice(/Programs/).textContent).toBe("Programs1"));

  act(() => linkCard.props?.onFailed?.("GitHub's hourly request limit"));
  expect(utils.PgView.setToast).not.toHaveBeenCalled();

  unmount();
  linkCard.props?.onFailed?.("GitHub's hourly request limit");
  expect(utils.PgView.setToast).toHaveBeenCalledTimes(1);
  expect(utils.PgView.setToast.mock.calls[0][1]).toEqual({
    options: { name: "new-project-import-failed" },
  });
});
