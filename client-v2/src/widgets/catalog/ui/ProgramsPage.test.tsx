import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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

const utils = vi.hoisted(() => {
  class ImportCancelledError extends Error {}
  return {
    ImportCancelledError,
    PgGithub: { import: vi.fn() },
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

import { PROGRAMS_URL } from "@/entities/program";

import { catalogPage } from "../model/catalog-page";
import ProgramsPage from "./ProgramsPage";

const program = (name: string, categories: string[]) => ({
  name,
  description: `About ${name}`,
  repo: `https://github.com/x/${name}`,
  icon: `/${name}.png`,
  framework: "Anchor",
  categories,
});
const LISTING = [
  program("drift-v2", ["DeFi"]),
  program("mpl-bubblegum", ["NFT"]),
];

let sent: ReturnType<typeof memoryProvider>;
let logged: ReturnType<typeof memoryLogs>;
beforeEach(() => {
  listing.mockReset().mockResolvedValue(LISTING);
  utils.PgGithub.import.mockReset().mockResolvedValue(undefined);
  sent = memoryProvider();
  initTelemetry({ providers: [sent] });
  logged = memoryLogs();
  initLogger({ providers: [logged] });
});
afterEach(() => {
  catalogPage.close();
  resetTelemetry();
  resetLogger();
});

const named = (name: string) => sent.events.filter((e) => e.name === name);

it("lists the programs the registry returns", async () => {
  render(<ProgramsPage />);

  expect(
    await screen.findByRole("button", { name: "Open drift-v2" })
  ).toBeTruthy();
  expect(listing).toHaveBeenCalledWith(PROGRAMS_URL);
  expect(screen.getAllByText("Anchor").length).toBeGreaterThan(0);
  expect(screen.getByText("NFT")).toBeTruthy();
});

it("finds a program by its category", async () => {
  render(<ProgramsPage />);
  await screen.findByRole("button", { name: "Open drift-v2" });
  fireEvent.change(screen.getByRole("searchbox", { name: "Search programs" }), {
    target: { value: "nft" },
  });

  expect(screen.queryByRole("button", { name: "Open drift-v2" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Open mpl-bubblegum" })
  ).toBeTruthy();
});

it("reports a list it cannot read and recovers on Try again", async () => {
  listing
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(LISTING);
  render(<ProgramsPage />);

  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("button", { name: "Open drift-v2" })
  ).toBeTruthy();
  expect(logged.entries.map((e) => [e.ns, e.report])).toEqual([
    ["catalog:programs", true],
  ]);
});

it("shows Try again for a listing it cannot read, and reports it", async () => {
  listing.mockResolvedValue({ error: "upstream" });
  render(<ProgramsPage />);

  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(logged.entries.map((e) => [e.ns, e.report])).toEqual([
    ["catalog:programs", true],
  ]);
});

it("client-v2-tutorials: The Firewall denies the listing", async () => {
  vi.mocked(globalThis.fetch).mockResolvedValueOnce({
    ok: false,
    status: 403,
    headers: new Headers({ "x-vercel-mitigated": "deny", server: "Vercel" }),
    json: async () => {
      throw new SyntaxError(`Unexpected token '<', "<!DOCTYPE "...`);
    },
  } as unknown as Response);
  render(<ProgramsPage />);

  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(logged.entries.map((e) => [e.ns, e.level, e.report])).toEqual([
    ["catalog:programs", "warn", false],
  ]);
  expect(
    named("catalog_programs_refused_mitigated").map((e) => e.params)
  ).toEqual([{ mitigated: "deny", edge_server: "vercel" }]);
  expect(listing).not.toHaveBeenCalled();
});

it("client-v2-tutorials: The edge refuses the listing unmarked", async () => {
  vi.mocked(globalThis.fetch).mockResolvedValueOnce({
    ok: false,
    status: 429,
    headers: new Headers(),
    json: async () => {
      throw new SyntaxError(`Unexpected token '<', "<!DOCTYPE "...`);
    },
  } as unknown as Response);
  render(<ProgramsPage />);

  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(named("catalog_programs_refused_plain").map((e) => e.params)).toEqual([
    { mitigated: "none", edge_server: "none" },
  ]);
  expect(named("catalog_programs_refused_mitigated")).toEqual([]);
});

it("shows Try again for a listing whose connection dropped, and only warns of it", async () => {
  vi.mocked(globalThis.fetch).mockRejectedValueOnce(
    new TypeError("Failed to fetch")
  );
  render(<ProgramsPage />);

  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(logged.entries.map((e) => [e.ns, e.level, e.report])).toEqual([
    ["catalog:programs", "warn", false],
  ]);
});

it("refuses a second Open while an import runs", async () => {
  utils.PgGithub.import.mockReturnValue(new Promise<void>(() => {}));
  render(<ProgramsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open drift-v2" }));

  fireEvent.click(screen.getByRole("button", { name: "Open mpl-bubblegum" }));
  fireEvent.click(screen.getByRole("button", { name: "Open drift-v2" }));
  expect(utils.PgGithub.import).toHaveBeenCalledTimes(1);
  expect(
    (
      screen.getByRole("button", {
        name: "Open mpl-bubblegum",
      }) as HTMLButtonElement
    ).disabled
  ).toBe(true);
});

it("imports a program with its progress on the card, and reports it", async () => {
  let progress: (p: {
    loaded: number;
    total: number | null;
  }) => void = () => {};
  let finish: () => void = () => {};
  utils.PgGithub.import.mockImplementation(
    (_repo: string, onProgress: typeof progress) => {
      progress = onProgress;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    }
  );
  catalogPage.open("programs", "nav");
  render(<ProgramsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open drift-v2" }));

  act(() => progress({ loaded: 3, total: 10 }));
  expect(await screen.findByText("Downloading 3/10 files…")).toBeTruthy();
  finish();
  await waitFor(() => expect(named("catalog_item_opened")).toHaveLength(1));
  expect(utils.PgGithub.import.mock.calls[0][0]).toBe(LISTING[0].repo);
  // The project it opened takes the page's place
  expect(catalogPage.current()).toBeNull();
  expect(screen.queryByText("Downloading 3/10 files…")).toBeNull();
});

it("treats a cancelled import as no failure, and stays", async () => {
  utils.PgGithub.import.mockRejectedValue(new utils.ImportCancelledError());
  catalogPage.open("programs", "nav");
  sent.events.length = 0;
  render(<ProgramsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open drift-v2" }));

  await waitFor(() => expect(utils.PgGithub.import).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(sent.events.filter((e) => e.name !== "catalog_searched")).toEqual([]);
  expect(logged.entries).toEqual([]);
  expect(catalogPage.current()).toBe("programs");
});

it("shows a failed import on its card, reports it and stays", async () => {
  utils.PgGithub.import.mockRejectedValue(new Error("Rate limited"));
  catalogPage.open("programs", "nav");
  render(<ProgramsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open drift-v2" }));

  expect((await screen.findByRole("alert")).textContent).toBe("Rate limited");
  expect(named("catalog_open_failed")[0].params).toEqual({ page: "programs" });
  expect(named("catalog_item_opened")).toEqual([]);
  expect(logged.entries.map((e) => [e.ns, e.level, e.report])).toEqual([
    ["catalog:open", "error", true],
  ]);
  expect(catalogPage.current()).toBe("programs");
  // Failed, the Open is offered again
  expect(
    (screen.getByRole("button", { name: "Open drift-v2" }) as HTMLButtonElement)
      .disabled
  ).toBe(false);
});

it("shows a program over the size limit on its card in words, and never reports it", async () => {
  // As `PgExplorer` refuses it: an `ExplorerLimitError`, a plain refusal
  const refusal = Object.assign(
    new Error("src/processor.rs is 165 KB. A file can be at most 128 KB."),
    { name: "ExplorerLimitError", isPlain: true }
  );
  utils.PgGithub.import.mockRejectedValue(refusal);
  catalogPage.open("programs", "nav");
  render(<ProgramsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Open drift-v2" }));

  expect((await screen.findByRole("alert")).textContent).toBe(
    "src/processor.rs is 165 KB. A file can be at most 128 KB."
  );
  expect(named("catalog_open_failed")[0].params).toEqual({ page: "programs" });
  expect(logged.entries.map((e) => [e.ns, e.level, e.report])).toEqual([
    ["catalog:open", "warn", false],
  ]);
  expect(catalogPage.current()).toBe("programs");
});
