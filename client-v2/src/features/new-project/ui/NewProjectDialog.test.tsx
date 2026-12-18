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

import { ANCHOR_VERSION } from "@/shared/config/build-server";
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
import {
  PgExplorer,
  PgFramework,
  PgSettings,
  WORKSPACE_NAME_RULE,
  WORKSPACE_NAME_TAKEN,
  WorkspaceNameTakenError,
} from "@/utils";

// `utils/settings.ts` reads this boot-time global as the barrel loads
vi.hoisted(() => {
  vi.stubGlobal("GLOBAL_SETTINGS", { default: {} });
});
// The wasm packages are built separately and absent from a plain checkout
vi.mock("@/utils/package", () => ({ PgPackage: {} }));

import { closeNewProject, openNewProject } from "../model/dialog";
import NewProjectDialog from "./NewProjectDialog";

const frameworkOf = (name: FrameworkName) => ({
  name,
  icon: `/${name}.svg`,
  versions: [] as string[],
  unstableVersions: [] as string[],
  defaultOpenFile: "src/lib.rs",
  getDefaultFiles: vi.fn(),
  getTemplateFiles: vi.fn(),
});
const stubs = {
  anchor: frameworkOf("Anchor"),
  native: frameworkOf("Native"),
  PgExplorer: {
    createWorkspace: vi.fn(),
    storedWorkspaceNames: [] as string[],
  },
};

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
  // `PgSettings` defines its getters in `init`, which no test runs; the
  // dialog reads only this setting
  Object.assign(PgSettings, { experimental: { unstable: false } });
  PgFramework.all = [stubs.anchor, stubs.native] as never;
  vi.spyOn(PgExplorer, "createWorkspace").mockImplementation(
    stubs.PgExplorer.createWorkspace
  );
  vi.spyOn(PgExplorer, "storedWorkspaceNames", "get").mockImplementation(
    () => stubs.PgExplorer.storedWorkspaceNames
  );
  stubs.anchor.versions = [ANCHOR_VERSION];
  stubs.anchor.unstableVersions = [];
  stubs.native.unstableVersions = [];
  stubs.anchor.getTemplateFiles.mockReset().mockResolvedValue(ANCHOR_FILES);
  stubs.native.getDefaultFiles
    .mockReset()
    .mockResolvedValue({ files: NATIVE_FILES });
  stubs.PgExplorer.createWorkspace.mockReset().mockResolvedValue(undefined);
  stubs.PgExplorer.storedWorkspaceNames = [];
  on.created.mockReset();
  on.tutorials.mockReset();
  sent = memoryProvider();
  initTelemetry({ providers: [sent] });
  logged = memoryLogs();
  initLogger({ providers: [logged] });
});
afterEach(() => {
  act(() => closeNewProject());
  vi.restoreAllMocks();
  resetTelemetry();
  resetLogger();
});

/** Opens the dialog from `entry` and draws it */
const draw = (entry: "new_page") => {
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
    draw("new_page");

    await press();

    expect(stubs.anchor.getTemplateFiles).toHaveBeenCalledWith(ANCHOR_VERSION);
    expect(stubs.PgExplorer.createWorkspace).toHaveBeenCalledWith(
      "anchor-project",
      { files: ANCHOR_FILES, defaultOpenFile: "src/lib.rs" }
    );
    expect(events()).toEqual([
      ["new_project_dialog_opened", { entry: "new_page" }],
      ["new_project_started", { framework: "Anchor", version: ANCHOR_VERSION }],
    ]);
    expect(on.created).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });
});

describe("client-v2-layout: Creating a Native project", () => {
  it("names an unnamed project after Native and makes it from Native's files", async () => {
    draw("new_page");
    pick("Native");

    await press();

    expect(stubs.PgExplorer.createWorkspace).toHaveBeenCalledWith(
      "native-project",
      { files: NATIVE_FILES, defaultOpenFile: "src/lib.rs" }
    );
    expect(named("new_project_started")).toEqual([{ framework: "Native" }]);
  });
});

describe("client-v2-layout: A client project is measured", () => {
  it("makes a project with no program and sends no version", async () => {
    draw("new_page");
    pick("TypeScript client");

    await press();

    const [projectName, { files, defaultOpenFile }] =
      stubs.PgExplorer.createWorkspace.mock.calls[0];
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
    draw("new_page");

    fireEvent.click(screen.getByRole("button", { name: /^Follow a tutorial/ }));

    expect(named("new_project_tutorial_chosen")).toEqual([{}]);
    expect(on.tutorials).toHaveBeenCalledTimes(1);
    expect(stubs.PgExplorer.createWorkspace).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
  });
});

describe("client-v2-layout: A framework with two versions", () => {
  it("offers the newest first, chosen, and makes the project from the one picked", async () => {
    stubs.anchor.versions = ["1.0.0", "1.1.2", "1.1.2-rc.1"];
    const user = userEvent.setup();
    draw("new_page");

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

    expect(stubs.anchor.getTemplateFiles).toHaveBeenCalledWith("1.0.0");
  });
});

describe("client-v2-layout: Template versions with the unstable setting on", () => {
  beforeEach(() => {
    PgSettings.experimental.unstable = true;
    stubs.anchor.versions = ["1.1.2"];
    stubs.anchor.unstableVersions = ["0.29.0", "1.2.2", "0.32.3"];
    stubs.native.unstableVersions = ["5.1.0"];
    stubs.native.getTemplateFiles.mockReset().mockResolvedValue(NATIVE_FILES);
  });

  it("offers them with the stable versions, newest first, the newest chosen", async () => {
    const user = userEvent.setup();
    draw("new_page");

    const select = screen.getByRole("combobox", { name: "Version" });
    expect(select.textContent).toBe("1.2.2");
    await user.click(select);
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "1.2.2",
      "1.1.2",
      "0.32.3",
      "0.29.0",
    ]);
    await user.click(options[3]);
    await press();

    expect(stubs.anchor.getTemplateFiles).toHaveBeenCalledWith("0.29.0");
    expect(named("new_project_started")).toEqual([
      { framework: "Anchor", version: "0.29.0" },
    ]);
  });

  it("chooses the newest on the first open after the setting is turned on", () => {
    PgSettings.experimental.unstable = false;
    render(
      <NewProjectDialog
        onCreated={on.created}
        onFollowTutorial={on.tutorials}
      />
    );

    PgSettings.experimental.unstable = true;
    act(() => openNewProject("new_page"));

    expect(screen.getByRole("combobox", { name: "Version" }).textContent).toBe(
      "1.2.2"
    );
  });

  it("names Native's template version and makes the project from it", async () => {
    draw("new_page");
    pick("Native");

    expect(screen.getByText("Native 5.1.0")).toBeTruthy();
    await press();

    expect(stubs.native.getTemplateFiles).toHaveBeenCalledWith("5.1.0");
    expect(named("new_project_started")).toEqual([
      { framework: "Native", version: "5.1.0" },
    ]);
  });
});

describe("client-v2-layout: No template version with the unstable setting off", () => {
  it("offers only the stable versions, and none for Native", () => {
    PgSettings.experimental.unstable = false;
    stubs.anchor.unstableVersions = ["1.2.2"];
    stubs.native.unstableVersions = ["5.1.0"];
    draw("new_page");

    expect(screen.queryByRole("combobox", { name: "Version" })).toBeNull();
    expect(screen.getByText(`Anchor ${ANCHOR_VERSION}`)).toBeTruthy();
    pick("Native");
    expect(screen.queryByText(/^Native \d/)).toBeNull();
  });
});

describe("client-v2-layout: Closing without a project", () => {
  it("closes on Escape and makes nothing", () => {
    draw("new_page");

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(dialog()).toBeNull();
    expect(stubs.PgExplorer.createWorkspace).not.toHaveBeenCalled();
  });
});

it("offers every framework, then the client, and starts on Anchor", () => {
  draw("new_page");

  expect(screen.getAllByRole("radio")).toHaveLength(3);
  expect(
    screen.getByRole("radio", { name: /Anchor/ }).getAttribute("aria-checked")
  ).toBe("true");
});

const nameField = () => screen.getByLabelText("Project name");
const type = (value: string) =>
  fireEvent.change(nameField(), { target: { value } });

describe("client-v2-layout: An invalid name", () => {
  it("says the rule under the field, marks the field, makes nothing and counts no failure", async () => {
    draw("new_page");
    type("my.project");

    await press();

    const message = screen.getByRole("alert");
    expect(message.textContent).toBe(WORKSPACE_NAME_RULE);
    expect(nameField().getAttribute("aria-invalid")).toBe("true");
    expect(nameField().getAttribute("aria-describedby")).toBe(message.id);
    expect(stubs.PgExplorer.createWorkspace).not.toHaveBeenCalled();
    expect(named("new_project_start_failed")).toEqual([]);
  });
});

describe("client-v2-layout: A valid name", () => {
  it("shows no message and leaves the field unmarked", () => {
    draw("new_page");

    type("my-project");

    expect(screen.queryByRole("alert")).toBeNull();
    expect(nameField().hasAttribute("aria-invalid")).toBe(false);
  });
});

describe("client-v2-layout: An empty name", () => {
  it("shows the placeholder and drops the mark once a refused name is cleared", async () => {
    draw("new_page");
    type("my.project");
    await press();

    type("");

    expect(nameField().getAttribute("placeholder")).toBe("anchor-project");
    expect(nameField().hasAttribute("aria-invalid")).toBe(false);
  });
});

it("keeps a taken name refused after another start is picked", () => {
  stubs.PgExplorer.storedWorkspaceNames = ["mine"];
  draw("new_page");
  fireEvent.change(screen.getByLabelText("Project name"), {
    target: { value: "mine" },
  });
  expect(screen.queryByRole("alert")).not.toBeNull();

  pick("TypeScript client");

  expect(screen.getByRole("alert").textContent).toBe(WORKSPACE_NAME_TAKEN);
  expect(create()).toHaveProperty("disabled", true);
});

it("says a name taken meanwhile in the field and does not report it", async () => {
  stubs.PgExplorer.createWorkspace.mockRejectedValueOnce(
    new WorkspaceNameTakenError()
  );
  draw("new_page");

  await press();

  expect(screen.getByRole("alert").textContent).toBe(WORKSPACE_NAME_TAKEN);
  expect(logged.entries.filter((e) => e.report)).toEqual([]);
  expect(named("new_project_start_failed")).toEqual([
    { framework: "Anchor", version: ANCHOR_VERSION },
  ]);
});

it("shows a failed start, reports it and accepts a retry", async () => {
  stubs.PgExplorer.createWorkspace.mockRejectedValueOnce(
    new Error("disk full")
  );
  draw("new_page");

  await press();

  expect(screen.getByRole("alert").textContent).toBe("disk full");
  expect(logged.entries.map((e) => [e.ns, e.report])).toEqual([
    ["new-project:start", true],
  ]);
  expect(named("new_project_start_failed")).toHaveLength(1);
  expect(on.created).not.toHaveBeenCalled();

  await press();

  expect(stubs.PgExplorer.createWorkspace).toHaveBeenCalledTimes(2);
  expect(named("new_project_started")).toHaveLength(1);
});

it("makes one project for a double press", async () => {
  let release = () => {};
  stubs.anchor.getTemplateFiles.mockReturnValue(
    new Promise((resolve) => (release = () => resolve([])))
  );
  draw("new_page");

  fireEvent.click(create());
  fireEvent.click(create());
  await act(async () => release());

  expect(stubs.anchor.getTemplateFiles).toHaveBeenCalledTimes(1);
  expect(stubs.PgExplorer.createWorkspace).toHaveBeenCalledTimes(1);
});

describe("client-v2-layout: Follow a tutorial while a project is being made", () => {
  it("ignores the press and leaves the created project as the one outcome", async () => {
    let release = () => {};
    stubs.anchor.getTemplateFiles.mockReturnValue(
      new Promise((resolve) => (release = () => resolve([])))
    );
    draw("new_page");

    fireEvent.click(create());
    fireEvent.click(screen.getByRole("button", { name: /^Follow a tutorial/ }));
    await act(async () => release());

    expect(on.tutorials).not.toHaveBeenCalled();
    expect(named("new_project_tutorial_chosen")).toEqual([]);
    expect(on.created).toHaveBeenCalledTimes(1);
  });
});
