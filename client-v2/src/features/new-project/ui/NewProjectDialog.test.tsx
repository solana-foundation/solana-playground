import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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
  const framework = (name: string) => ({
    name,
    icon: `/${name}.svg`,
    versions: [] as string[],
    defaultOpenFile: "src/lib.rs",
    getDefaultFiles: vi.fn(),
    getTemplateFiles: vi.fn(),
  });
  const anchor = framework("Anchor");
  const native = framework("Native");
  const seahorse = framework("Seahorse");
  return {
    anchor,
    native,
    seahorse,
    ExplorerLimitError: class ExplorerLimitError extends Error {},
    WORKSPACE_NAME_TAKEN: "A project already has that name.",
    WorkspaceNameTakenError: class WorkspaceNameTakenError extends Error {},
    PgExplorer: {
      isWorkspaceNameValid: (name: string) => !name.includes("."),
      createWorkspace: vi.fn(),
      storedWorkspaceNames: [] as string[] | undefined,
    },
    PgFramework: {
      all: [seahorse, anchor, native], // Seahorse first: a dialog that offered it would start on it
      get: (name: string) => (name === "Anchor" ? anchor : native),
    },
  };
});
vi.mock("@/utils", () => utils);

import { closeNewProject, openNewProject } from "../model/dialog";
import NewProjectDialog from "./NewProjectDialog";

// Radix Select calls these while opening; jsdom implements none of them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

const ANCHOR_FILES = [["src/lib.rs", "// anchor"]];
const NATIVE_FILES = [["src/lib.rs", "// native"]];

let sent: ReturnType<typeof memoryProvider>;
let logged: ReturnType<typeof memoryLogs>;
const on = { created: vi.fn(), tutorials: vi.fn() };
beforeEach(() => {
  utils.anchor.versions = ["1.1.2"];
  utils.anchor.getTemplateFiles.mockReset().mockResolvedValue(ANCHOR_FILES);
  utils.native.getDefaultFiles
    .mockReset()
    .mockResolvedValue({ files: NATIVE_FILES });
  utils.PgExplorer.createWorkspace.mockReset().mockResolvedValue(undefined);
  utils.PgExplorer.storedWorkspaceNames = [];
  on.created.mockReset();
  on.tutorials.mockReset();
  sent = memoryProvider();
  initTelemetry({ providers: [sent] });
  logged = memoryLogs();
  initLogger({ providers: [logged] });
});
afterEach(() => {
  act(() => closeNewProject());
  resetTelemetry();
  resetLogger();
});

/** Opens the dialog from `entry` and draws it */
const draw = (entry: "nav" | "home" | "new_page") => {
  render(
    <NewProjectDialog onCreated={on.created} onFollowTutorial={on.tutorials} />
  );
  act(() => openNewProject(entry));
};

const events = () => sent.events.map((e) => [e.name, e.params]);
const named = (name: string) =>
  sent.events.filter((e) => e.name === name).map((e) => e.params);
const pick = (start: string) =>
  fireEvent.click(screen.getByRole("radio", { name: start }));
const create = () => screen.getByRole("button", { name: /^Create / });
const press = async () => act(async () => fireEvent.click(create()));
const dialog = () => screen.queryByRole("dialog", { name: "New project" });

describe("client-v2-layout: Creating an Anchor project is measured", () => {
  it("makes the project from the chosen version and sends the open, then the start", async () => {
    draw("nav");

    await press();

    expect(utils.anchor.getTemplateFiles).toHaveBeenCalledWith("1.1.2");
    expect(utils.PgExplorer.createWorkspace).toHaveBeenCalledWith(
      "anchor-project",
      { files: ANCHOR_FILES, defaultOpenFile: "src/lib.rs" }
    );
    expect(events()).toEqual([
      ["new_project_dialog_opened", { entry: "nav" }],
      ["new_project_started", { framework: "Anchor", version: "1.1.2" }],
    ]);
    expect(on.created).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });
});

describe("client-v2-layout: Creating a Native project", () => {
  it("names an unnamed project after Native and makes it from Native's files", async () => {
    draw("nav");
    pick("Native");

    await press();

    expect(utils.PgExplorer.createWorkspace).toHaveBeenCalledWith(
      "native-project",
      { files: NATIVE_FILES, defaultOpenFile: "src/lib.rs" }
    );
    expect(named("new_project_started")).toEqual([{ framework: "Native" }]);
  });
});

describe("client-v2-layout: A client project is measured", () => {
  it("makes a project with no program and sends no version", async () => {
    draw("nav");
    pick("TypeScript client");

    await press();

    const [projectName, { files, defaultOpenFile }] =
      utils.PgExplorer.createWorkspace.mock.calls[0];
    expect(projectName).toBe("typescript-client-project");
    expect(files.map(([path]: [string]) => path)).toEqual(["client/client.ts"]);
    expect(defaultOpenFile).toBe("client/client.ts");
    expect(named("new_project_started")).toEqual([
      { framework: "TypeScript client" },
    ]);
  });
});

describe("client-v2-layout: Following a tutorial is measured", () => {
  it("closes, opens the Tutorials page and makes nothing", () => {
    draw("nav");

    fireEvent.click(screen.getByRole("button", { name: /^Follow a tutorial/ }));

    expect(named("new_project_tutorial_chosen")).toEqual([{}]);
    expect(on.tutorials).toHaveBeenCalledTimes(1);
    expect(utils.PgExplorer.createWorkspace).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });
});

describe("client-v2-layout: A framework with two versions", () => {
  it("offers the newest first, chosen, and makes the project from the one picked", async () => {
    utils.anchor.versions = ["1.0.0", "1.1.2", "1.1.2-rc.1"];
    const user = userEvent.setup();
    draw("nav");

    const select = screen.getByRole("combobox", { name: "Version" });
    expect(select.textContent).toBe("1.1.2");
    await user.click(select);
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "1.1.2",
      "1.1.2-rc.1",
      "1.0.0",
    ]);
    await user.click(options[2]);
    await press();

    expect(utils.anchor.getTemplateFiles).toHaveBeenCalledWith("1.0.0");
  });
});

describe("client-v2-layout: Closing without a project", () => {
  it("closes on Escape and makes nothing", () => {
    draw("nav");

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(dialog()).toBeNull();
    expect(utils.PgExplorer.createWorkspace).not.toHaveBeenCalled();
  });
});

it("offers every framework but Seahorse, then the client, and starts on Anchor", () => {
  draw("nav");

  expect(screen.getAllByRole("radio")).toHaveLength(3);
  expect(screen.queryByRole("radio", { name: /Seahorse/ })).toBeNull();
  expect(
    screen.getByRole("radio", { name: /Anchor/ }).getAttribute("aria-checked")
  ).toBe("true");
});

it("refuses an invalid name, makes nothing and counts no failure", async () => {
  draw("nav");
  fireEvent.change(screen.getByLabelText("Project name"), {
    target: { value: "my.project" },
  });

  await press();

  expect(screen.getByRole("alert").textContent).toBe(
    "Use letters, numbers, spaces, - or _."
  );
  expect(utils.PgExplorer.createWorkspace).not.toHaveBeenCalled();
  expect(named("new_project_start_failed")).toEqual([]);
});

it("keeps a taken name refused after another start is picked", () => {
  utils.PgExplorer.storedWorkspaceNames = ["mine"];
  draw("nav");
  fireEvent.change(screen.getByLabelText("Project name"), {
    target: { value: "mine" },
  });
  expect(screen.queryByRole("alert")).not.toBeNull();

  pick("TypeScript client");

  expect(screen.getByRole("alert").textContent).toBe(
    "A project already has that name."
  );
  expect(create()).toHaveProperty("disabled", true);
});

it("says a name taken meanwhile in the field and does not report it", async () => {
  utils.PgExplorer.createWorkspace.mockRejectedValueOnce(
    new utils.WorkspaceNameTakenError()
  );
  draw("nav");

  await press();

  expect(screen.getByRole("alert").textContent).toBe(
    "A project already has that name."
  );
  expect(logged.entries.filter((e) => e.report)).toEqual([]);
  expect(named("new_project_start_failed")).toEqual([
    { framework: "Anchor", version: "1.1.2" },
  ]);
});

it("shows a failed start, reports it and accepts a retry", async () => {
  utils.PgExplorer.createWorkspace.mockRejectedValueOnce(
    new Error("disk full")
  );
  draw("nav");

  await press();

  expect(screen.getByRole("alert").textContent).toBe("disk full");
  expect(logged.entries.map((e) => [e.ns, e.report])).toEqual([
    ["new-project:start", true],
  ]);
  expect(named("new_project_start_failed")).toHaveLength(1);
  expect(on.created).not.toHaveBeenCalled();

  await press();

  expect(utils.PgExplorer.createWorkspace).toHaveBeenCalledTimes(2);
  expect(named("new_project_started")).toHaveLength(1);
});

it("makes one project for a double press", async () => {
  let release = () => {};
  utils.anchor.getTemplateFiles.mockReturnValue(
    new Promise((resolve) => (release = () => resolve([])))
  );
  draw("nav");

  fireEvent.click(create());
  fireEvent.click(create());
  await act(async () => release());

  expect(utils.anchor.getTemplateFiles).toHaveBeenCalledTimes(1);
  expect(utils.PgExplorer.createWorkspace).toHaveBeenCalledTimes(1);
});

describe("client-v2-layout: Follow a tutorial while a project is being made", () => {
  it("ignores the press and leaves the created project as the one outcome", async () => {
    let release = () => {};
    utils.anchor.getTemplateFiles.mockReturnValue(
      new Promise((resolve) => (release = () => resolve([])))
    );
    draw("nav");

    fireEvent.click(create());
    fireEvent.click(screen.getByRole("button", { name: /^Follow a tutorial/ }));
    await act(async () => release());

    expect(on.tutorials).not.toHaveBeenCalled();
    expect(named("new_project_tutorial_chosen")).toEqual([]);
    expect(on.created).toHaveBeenCalledTimes(1);
  });
});
