// Start: one project per press, closes the dialog, and stays usable after a
// failure that has nothing to do with the name.
import { act, fireEvent, render, screen } from "@testing-library/react";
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

const utils = vi.hoisted(() => ({
  ExplorerLimitError: class ExplorerLimitError extends Error {},
  WORKSPACE_NAME_TAKEN: "A project already has that name.",
  WorkspaceNameTakenError: class WorkspaceNameTakenError extends Error {
    readonly isPlain = true;
    constructor() {
      super("Already exists");
    }
  },
  getDefaultFiles: vi.fn(),
  PgExplorer: {
    isWorkspaceNameValid: (name: string) => !name.includes("("),
    createWorkspace: vi.fn(),
    storedWorkspaceNames: [] as string[] | undefined,
  },
  PgFramework: {
    // Seahorse first, as a framework that is not offered for a new project
    all: [
      { name: "Seahorse", icon: "/seahorse.png", circleImage: false },
      { name: "Anchor", icon: "/anchor.png", circleImage: false },
      { name: "Native", icon: "/native.png", circleImage: true },
    ],
    get: vi.fn(),
  },
  PgView: { setModal: vi.fn() },
}));
vi.mock("@/utils", () => utils);

import StartFromScratch from "./StartFromScratch";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let sent: ReturnType<typeof memoryProvider>;
let logged: ReturnType<typeof memoryLogs>;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  utils.getDefaultFiles.mockReset().mockResolvedValue({ files: [["a", "b"]] });
  utils.PgFramework.get.mockReset().mockReturnValue({
    getDefaultFiles: utils.getDefaultFiles,
    defaultOpenFile: "src/lib.rs",
  });
  utils.PgExplorer.createWorkspace.mockReset().mockResolvedValue(undefined);
  utils.PgExplorer.storedWorkspaceNames = [];
  utils.PgView.setModal.mockReset();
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
const start = () => screen.getByRole("button", { name: /^Start/ });
const nameField = () => screen.getByLabelText("Project name");

it("makes the project from the framework's starter and says so", async () => {
  const onStarted = vi.fn();
  render(<StartFromScratch onStarted={onStarted} />);
  fireEvent.change(nameField(), { target: { value: "vault" } });

  await act(async () => fireEvent.click(start()));

  expect(utils.PgFramework.get).toHaveBeenCalledWith("Anchor");
  expect(utils.PgExplorer.createWorkspace).toHaveBeenCalledWith("vault", {
    files: [["a", "b"]],
    defaultOpenFile: "src/lib.rs",
  });
  expect(onStarted).toHaveBeenCalledTimes(1);
  expect(named("new_project_started").map((e) => e.params)).toEqual([
    { framework: "Anchor" },
  ]);
});

it("offers every framework but Seahorse and starts on the first of them", () => {
  render(<StartFromScratch />);

  const group = screen.getByRole("radiogroup", { name: "Framework" });
  // Each option says its name, then what it is in one line
  const radios = Array.from(group.querySelectorAll('[role="radio"]'));
  expect(
    radios.map((radio) => radio.textContent?.startsWith("Anchor"))
  ).toEqual([true, false]);
  expect(
    radios.map((radio) => radio.textContent?.startsWith("Native"))
  ).toEqual([false, true]);
  expect(
    screen.getByRole("radio", { name: /Anchor/ }).getAttribute("aria-checked")
  ).toBe("true");
});

it("names an unnamed project after its framework", async () => {
  render(<StartFromScratch />);
  fireEvent.click(screen.getByRole("radio", { name: /Native/ }));

  await act(async () => fireEvent.click(start()));

  expect(utils.PgExplorer.createWorkspace.mock.calls[0][0]).toBe(
    "native-project"
  );
});

it("refuses an invalid name and makes nothing until it is edited", async () => {
  render(<StartFromScratch />);
  fireEvent.change(nameField(), { target: { value: "a (b)" } });

  await act(async () => fireEvent.click(start()));

  expect(screen.getByRole("alert").textContent).toBe(
    "Use letters, numbers, spaces, - or _."
  );
  expect(start()).toHaveProperty("disabled", true);
  expect(utils.PgExplorer.createWorkspace).not.toHaveBeenCalled();
  expect(named("new_project_start_failed")).toEqual([]);

  fireEvent.change(nameField(), { target: { value: "ab" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(start()).toHaveProperty("disabled", false);
});

it("says a taken name before Start is pressed and makes nothing", async () => {
  utils.PgExplorer.storedWorkspaceNames = ["vault"];
  render(<StartFromScratch />);
  fireEvent.change(nameField(), { target: { value: " vault " } });

  expect(screen.getByRole("alert").textContent).toBe(
    "A project already has that name."
  );
  expect(start()).toHaveProperty("disabled", true);
  await act(async () => fireEvent.click(start()));
  expect(utils.PgExplorer.createWorkspace).not.toHaveBeenCalled();

  fireEvent.change(nameField(), { target: { value: "vault 2" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(start()).toHaveProperty("disabled", false);
});

it("names an unnamed project past the framework's names already taken", async () => {
  utils.PgExplorer.storedWorkspaceNames = [
    "anchor-project",
    "anchor-project-2",
  ];
  render(<StartFromScratch />);
  // The default name is said to a screen reader; the field shows a prompt
  expect(nameField().getAttribute("aria-description")).toBe(
    "Left empty, the project is named anchor-project-3"
  );

  await act(async () => fireEvent.click(start()));

  expect(utils.PgExplorer.createWorkspace.mock.calls[0][0]).toBe(
    "anchor-project-3"
  );
});

it("says a name taken meanwhile in the field and does not report it", async () => {
  utils.PgExplorer.createWorkspace.mockRejectedValueOnce(
    new utils.WorkspaceNameTakenError()
  );
  const onRunning = vi.fn();
  const onFailed = vi.fn();
  render(<StartFromScratch onRunning={onRunning} onFailed={onFailed} />);
  fireEvent.change(nameField(), { target: { value: "vault" } });

  await act(async () => fireEvent.click(start()));

  expect(screen.getByRole("alert").textContent).toBe(
    "A project already has that name."
  );
  expect(start()).toHaveProperty("disabled", true);
  expect(logged.entries.filter((e) => e.report)).toEqual([]);
  // The page is no longer held, and a page already left still hears of it
  expect(onRunning.mock.calls).toEqual([[true], [false]]);
  expect(onFailed.mock.calls).toEqual([["A project already has that name."]]);
  expect(named("new_project_start_failed").map((e) => e.params)).toEqual([
    { framework: "Anchor" },
  ]);
});

it("makes one project for a double press", async () => {
  let release!: () => void;
  utils.getDefaultFiles.mockReturnValue(
    new Promise((resolve) => (release = () => resolve({ files: [] })))
  );
  render(<StartFromScratch />);

  fireEvent.click(start());
  fireEvent.click(start());
  expect(start().getAttribute("aria-busy")).toBe("true");

  await act(async () => release());

  expect(utils.getDefaultFiles).toHaveBeenCalledTimes(1);
  expect(utils.PgExplorer.createWorkspace).toHaveBeenCalledTimes(1);
});

it("makes one project when Enter is pressed while one is being made", async () => {
  let release!: () => void;
  utils.getDefaultFiles.mockReturnValue(
    new Promise((resolve) => (release = () => resolve({ files: [] })))
  );
  render(<StartFromScratch />);

  fireEvent.keyDown(nameField(), { key: "Enter" });
  fireEvent.keyDown(nameField(), { key: "Enter" });
  await act(async () => release());

  expect(utils.getDefaultFiles).toHaveBeenCalledTimes(1);
  expect(utils.PgExplorer.createWorkspace).toHaveBeenCalledTimes(1);
});

it("closes no dialog of its own: Home has none to close", async () => {
  render(<StartFromScratch />);

  await act(async () => fireEvent.click(start()));

  expect(utils.PgExplorer.createWorkspace).toHaveBeenCalledTimes(1);
  expect(utils.PgView.setModal).not.toHaveBeenCalled();
});

it("does not call a made project a failure when what follows it throws", async () => {
  const onStarted = vi.fn(() => {
    throw new Error("closing failed");
  });
  render(<StartFromScratch onStarted={onStarted} />);

  await act(async () => {
    expect(() => fireEvent.click(start())).not.toThrow();
  });

  expect(named("new_project_started")).toHaveLength(1);
  expect(named("new_project_start_failed")).toEqual([]);
  expect(screen.queryByText("closing failed")).toBeNull();
  expect(logged.entries.map((e) => [e.ns, e.report])).toEqual([
    ["new-project:start", true],
  ]);
});

it("shows a failed start, reports it and accepts a retry", async () => {
  utils.PgExplorer.createWorkspace.mockRejectedValueOnce(
    new Error("Workspace already exists")
  );
  render(<StartFromScratch />);

  await act(async () => fireEvent.click(start()));

  expect(screen.getByRole("alert").textContent).toBe(
    "Workspace already exists"
  );
  expect(utils.PgView.setModal).not.toHaveBeenCalled();
  expect(named("new_project_start_failed").map((e) => e.params)).toEqual([
    { framework: "Anchor" },
  ]);
  expect(logged.entries.map((e) => [e.ns, e.report])).toEqual([
    ["new-project:start", true],
  ]);
  expect(start()).toHaveProperty("disabled", false);

  await act(async () => fireEvent.click(start()));

  expect(utils.PgExplorer.createWorkspace).toHaveBeenCalledTimes(2);
  expect(named("new_project_started")).toHaveLength(1);
});

it("passes a failed start's message on, once it shows, and not a made one's", async () => {
  utils.PgExplorer.createWorkspace.mockRejectedValueOnce(
    new Error("Workspace already exists")
  );
  const onFailed = vi.fn();
  render(<StartFromScratch onFailed={onFailed} />);

  await act(async () => fireEvent.click(start()));
  expect(onFailed.mock.calls).toEqual([["Workspace already exists"]]);

  await act(async () => fireEvent.click(start()));
  expect(onFailed).toHaveBeenCalledTimes(1);
});

it("passes on a start that fails after it was left", async () => {
  let fail!: (e: unknown) => void;
  utils.PgExplorer.createWorkspace.mockReturnValueOnce(
    new Promise<void>((_, reject) => (fail = reject))
  );
  const onFailed = vi.fn();
  const { unmount } = render(<StartFromScratch onFailed={onFailed} />);
  await act(async () => fireEvent.click(start()));

  unmount();
  await act(async () => fail(new Error("Workspace already exists")));

  expect(onFailed.mock.calls).toEqual([["Workspace already exists"]]);
});
