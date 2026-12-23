import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { createElement, useContext, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KeybindsActive } from "@/shared/lib/keybinds-active";
import {
  initLogger,
  memoryProvider as logMemory,
  resetLogger,
} from "@/shared/lib/logger";
import { requireFor } from "@/test-utils/require-for";

// `usePanelRef` is replaced, so the tests can see which imperative calls the
// shell makes, and `Group` and `Panel` record their props; `Separator` is the
// library's own. Named one by one, so a new export of the library changes
// nothing here unseen. The refs ignore the library's own
// assignment to `current`, which would replace the spies.
const panelSpies = vi.hoisted(() => ({
  created: 0,
  groups: {} as Record<
    string,
    {
      defaultLayout?: unknown;
      onLayoutChanged?: (l: unknown, meta: unknown) => void;
    }
  >,
  panels: {} as Record<
    string,
    { minSize?: unknown; onResize?: (size: { inPixels: number }) => void }
  >,
  handles: [] as Array<{
    collapse: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    isCollapsed: ReturnType<typeof vi.fn>;
  }>,
}));
vi.mock("react-resizable-panels", async (importOriginal) => {
  const real = await importOriginal<typeof import("react-resizable-panels")>();
  return {
    // Records each panel's props by id, then renders the real panel
    Panel: (panelProps: {
      id?: string;
      minSize?: unknown;
      onResize?: (size: { inPixels: number }) => void;
    }) => {
      panelSpies.panels[panelProps.id ?? ""] = panelProps;
      return createElement(
        real.Panel,
        panelProps as React.ComponentProps<typeof real.Panel>
      );
    },
    Separator: real.Separator,
    // Records each group's layout props by id, then renders the real group
    Group: (groupProps: {
      id?: string;
      defaultLayout?: unknown;
      onLayoutChanged?: (l: unknown, meta: unknown) => void;
    }) => {
      panelSpies.groups[groupProps.id ?? ""] = groupProps;
      return createElement(
        real.Group,
        groupProps as React.ComponentProps<typeof real.Group>
      );
    },
    usePanelRef: () => {
      const index = useRef(-1);
      if (index.current < 0) index.current = panelSpies.created++;
      const handle = panelSpies.handles[index.current];
      return useRef({
        get current() {
          return handle;
        },
        set current(_ignored: unknown) {},
      }).current;
    },
  };
});

import { useSidebar } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";

import type { AssistantWide, BaseLayoutShellProps } from "./BaseLayoutShell";
import BaseLayoutShell, { PANEL_SIZES } from "./BaseLayoutShell";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
const desktopMatchMedia = (query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
});
beforeEach(() => {
  panelSpies.created = 0;
  panelSpies.groups = {};
  panelSpies.panels = {};
  // In the order the shell creates its panel refs: assistant, files, console
  panelSpies.handles = [0, 1, 2].map(() => ({
    collapse: vi.fn(),
    resize: vi.fn(),
    isCollapsed: vi.fn(() => false),
  }));
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  vi.stubGlobal("matchMedia", desktopMatchMedia);
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetLogger();
});

/** The panel handles by name, in the order the shell creates them */
const handles = () => {
  const [assistant, files, consolePanel] = panelSpies.handles;
  return { assistant, files, consolePanel };
};

/** The fields a test sets itself; the rest are the defaults below */
interface PropsChoice {
  nav?: BaseLayoutShellProps["nav"];
  files?: BaseLayoutShellProps["files"];
  navOpen?: boolean;
  assistantOpen?: boolean;
  assistantSheetOpen?: boolean;
  filesOpen?: boolean;
  consoleOpen?: boolean;
  horizontal?: BaseLayoutShellProps["horizontal"];
  work?: BaseLayoutShellProps["work"];
  stage?: ReactNode;
  console?: ReactNode;
  assistant?: BaseLayoutShellProps["assistant"];
  /** Home in place of the assistant and the work */
  home?: ReactNode;
  homeAssistantOpen?: boolean;
  /** Keep the stage and the console mounted under Home */
  keepWork?: boolean;
  /** A page in place of Home, or over the work */
  cover?: ReactNode;
}

const props = (
  viewport: BaseLayoutShellProps["viewport"],
  choice: PropsChoice = {}
): BaseLayoutShellProps => {
  return {
    viewport,
    navOpen: choice.navOpen ?? true,
    onNavOpenChange: vi.fn(),
    // One flag that follows the viewport: the panel on wide, the Sheet below
    assistantState: {
      open:
        viewport === "wide"
          ? choice.assistantOpen ?? true
          : choice.assistantSheetOpen ?? false,
      onOpenChange: vi.fn(),
    },
    filesState: {
      open: choice.filesOpen ?? true,
      onOpenChange: vi.fn(),
    },
    consoleState: {
      open: choice.consoleOpen ?? false,
      onOpenChange: vi.fn(),
    },
    horizontal: choice.horizontal,
    work: choice.work,
    vertical: undefined,
    onHorizontalLayout: vi.fn(),
    onWorkLayout: vi.fn(),
    onVerticalLayout: vi.fn(),
    nav: choice.nav ?? (() => <nav>nav slot</nav>),
    files: choice.files ?? (() => <aside>files slot</aside>),
    stageBar: <header>stage bar</header>,
    stageTabs: <nav>stage tabs</nav>,
    workHead: <div>work head</div>,
    stage: choice.stage ?? <main>stage slot</main>,
    console: choice.console ?? <div className="xterm">console slot</div>,
    assistant: choice.assistant ?? (() => <section>assistant slot</section>),
    home:
      choice.home === undefined
        ? undefined
        : {
            content: choice.home,
            assistant: {
              open: choice.homeAssistantOpen ?? false,
              onOpenChange: vi.fn(),
            },
          },
    keepWork: choice.keepWork,
    cover:
      choice.cover === undefined
        ? undefined
        : { bar: <header>page bar</header>, content: choice.cover },
    phone: {
      page: "work",
      onSwipe: vi.fn(),
      onGo: vi.fn(),
      view: "code",
      onView: vi.fn(),
      title: "my-program",
      file: null,
      filesOpen: false,
      onFilesOpenChange: vi.fn(),
      stageOn: "work",
      consoleOpen: false,
      onConsoleClose: vi.fn(),
    },
  };
};

it("should lay out the navigation, the assistant, then the work area on a wide screen", () => {
  render(<BaseLayoutShell {...props("wide")} />);
  const order = [
    "nav slot",
    "assistant slot",
    "stage bar",
    "files slot",
    "stage slot",
    "console slot",
  ].map((slot) => screen.getByText(slot));
  order.slice(1).forEach((element, index) => {
    expect(
      order[index].compareDocumentPosition(element) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
  expect(
    document.querySelectorAll('[data-slot="resizable-panel-group"]')
  ).toHaveLength(3);
  expect(document.querySelector('[data-slot="sidebar"]')).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Expand assistant" })).toBeNull();
});

it.each(["wide", "compact"] as const)(
  "draws the work head under the stage tabs, over the files column and the stage, on a %s window",
  (viewport) => {
    render(<BaseLayoutShell {...props(viewport)} />);
    const order = ["stage tabs", "work head", "files slot", "stage slot"].map(
      (slot) => screen.getByText(slot)
    );
    order.slice(1).forEach((element, index) => {
      expect(
        order[index].compareDocumentPosition(element) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });
    // Outside the files/center group, so opening the column moves nothing in it
    expect(
      screen.getByText("files slot").closest("#layout-work")
    ).not.toBeNull();
    expect(screen.getByText("work head").closest("#layout-work")).toBeNull();
  }
);

it("draws no work head on a phone", () => {
  render(<BaseLayoutShell {...props("phone")} />);
  expect(screen.queryByText("work head")).toBeNull();
});

it("draws no work head under Home", () => {
  render(<BaseLayoutShell {...props("wide", { home: <div>home</div> })} />);
  expect(screen.queryByText("work head")).toBeNull();
});

it("should hand the navigation the stock toggle and whether it is a rail", () => {
  const nav = vi.fn(() => null);
  const shell = props("wide", { navOpen: false });
  render(
    <BaseLayoutShell
      viewport={shell.viewport}
      navOpen={shell.navOpen}
      onNavOpenChange={shell.onNavOpenChange}
      assistantState={shell.assistantState}
      filesState={shell.filesState}
      consoleState={shell.consoleState}
      onHorizontalLayout={shell.onHorizontalLayout}
      onWorkLayout={shell.onWorkLayout}
      onVerticalLayout={shell.onVerticalLayout}
      nav={nav}
      files={shell.files}
      stageBar={shell.stageBar}
      stageTabs={shell.stageTabs}
      stage={shell.stage}
      console={shell.console}
      assistant={shell.assistant}
      phone={shell.phone}
    />
  );
  expect(nav).toHaveBeenLastCalledWith({
    collapsed: true,
    isMobile: false,
    toggle: expect.any(Function),
  });
});

it("should hand the files column no toggle in the work group, from 768 px up", () => {
  const files = vi.fn(() => null);
  const { rerender } = render(
    <BaseLayoutShell {...props("wide", { files })} />
  );
  expect(files).toHaveBeenLastCalledWith({ isMobile: false });
  files.mockClear();
  rerender(<BaseLayoutShell {...props("compact", { files })} />);
  expect(files).toHaveBeenLastCalledWith({ isMobile: false });
});

it("should keep a folded console mounted", () => {
  render(<BaseLayoutShell {...props("wide")} />);
  expect(document.querySelector(".xterm")).not.toBeNull();
});

it("should put the assistant in a closed Sheet below 1024 px, opened from the stage bar", () => {
  render(<BaseLayoutShell {...props("compact")} />);
  expect(screen.queryByText("assistant slot")).toBeNull();
  // No opener of the frame's own on the edge: the stage bar carries it
  expect(screen.queryByRole("button", { name: "Expand assistant" })).toBeNull();
  expect(
    document.querySelectorAll('[data-slot="resizable-panel-group"]')
  ).toHaveLength(3);
});

it("should show the assistant Sheet when it is open", () => {
  const open = props("compact");
  render(
    <BaseLayoutShell
      viewport={open.viewport}
      navOpen={open.navOpen}
      onNavOpenChange={open.onNavOpenChange}
      assistantState={{
        open: true,
        onOpenChange: open.assistantState.onOpenChange,
      }}
      filesState={open.filesState}
      consoleState={open.consoleState}
      onHorizontalLayout={open.onHorizontalLayout}
      onWorkLayout={open.onWorkLayout}
      onVerticalLayout={open.onVerticalLayout}
      nav={open.nav}
      files={open.files}
      stageBar={open.stageBar}
      stageTabs={open.stageTabs}
      stage={open.stage}
      console={open.console}
      assistant={open.assistant}
      phone={open.phone}
    />
  );
  expect(screen.getByText("assistant slot")).toBeTruthy();
});

it("should set the design system's sidebar widths", () => {
  render(<BaseLayoutShell {...props("wide")} />);
  const wrapper = requireFor("the sidebar wrapper")(
    document.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')
  );
  expect(wrapper.style.getPropertyValue("--sidebar-width")).toBe("17.5rem");
  expect(wrapper.style.getPropertyValue("--sidebar-width-icon")).toBe(
    "3.25rem"
  );
});

it("should draw the stage bar, then the stage tabs, over the work area", () => {
  render(<BaseLayoutShell {...props("wide")} />);
  const bar = screen.getByText("stage bar");
  const tabs = screen.getByText("stage tabs");
  expect(
    bar.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
});

describe("the flush frame", () => {
  it("has no inset on the provider and no gutter on the inset", () => {
    render(<BaseLayoutShell {...props("wide")} />);
    const wrapper = requireFor("the sidebar wrapper")(
      document.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')
    );
    expect(wrapper.style.padding).toBe("");
    const inset = requireFor("the sidebar inset")(
      document.querySelector('[data-slot="sidebar-inset"]')
    );
    expect(inset.className).not.toMatch(/\bmd:ml-2\b/);
    const sidebar = requireFor("the sidebar container")(
      document.querySelector<HTMLElement>('[data-slot="sidebar-container"]')
    );
    expect(sidebar.style.top).toBe("");
    expect(sidebar.style.bottom).toBe("");
  });

  it("draws the columns' handles as the stock 1 px line, but for the gap between the two cards", () => {
    render(<BaseLayoutShell {...props("wide")} />);
    const handlesFound = Array.from(
      document.querySelectorAll('[data-slot="resizable-handle"]')
    );
    expect(handlesFound.length).toBeGreaterThan(1);
    // The assistant's handle is the cards' gap: its line is not drawn
    expect(handlesFound[0].className).toMatch(/\bbg-transparent\b/);
    handlesFound.slice(1).forEach((handle) => {
      expect(handle.className).not.toMatch(/\bw-2\b/);
      expect(handle.className).not.toMatch(/\bbg-transparent\b/);
    });
  });

  it("draws no handle for a hidden files column, and an unseen one for a hidden assistant", () => {
    render(
      <BaseLayoutShell
        {...props("wide", { filesOpen: false, assistantOpen: false })}
      />
    );
    const handlesFound = document.querySelectorAll(
      '[data-slot="resizable-handle"]'
    );
    // The assistant's and the stage/console one; none beside the files column
    expect(handlesFound).toHaveLength(2);
    expect(handlesFound[0].className).toMatch(/\bbg-transparent\b/);
  });

  it("draws no right line on the navigation, which its fill sets apart", () => {
    render(<BaseLayoutShell {...props("wide")} />);
    const sidebar = requireFor("the sidebar container")(
      document.querySelector('[data-slot="sidebar-container"]')
    );
    // The same variant as the kit's own `border-r`, so it wins over it
    expect(sidebar.className).toMatch(/group-data-\[side=left\]:border-r-0/);
  });

  it("opens the columns at the prototype's widths at 1440", () => {
    // nav 280 · assistant 368 · files 240 · editor 600 (design.md 5.25)
    expect(PANEL_SIZES.assistant.default).toBe(368);
    expect(PANEL_SIZES.files.default).toBe(240);
  });

  it("hides the assistant and the files column to no width", () => {
    expect(PANEL_SIZES.assistant.folded).toBe(0);
    expect(PANEL_SIZES.files.folded).toBe(0);
    expect(PANEL_SIZES.handle).toBe(1);
  });
});

it("should keep the console mounted when the window crosses 1024 px", () => {
  const { rerender } = render(<BaseLayoutShell {...props("wide")} />);
  const before = screen.getByText("console slot");
  rerender(<BaseLayoutShell {...props("compact")} />);
  expect(screen.getByText("console slot")).toBe(before);
  expect(screen.queryByText("assistant slot")).toBeNull();
});

it("should mark the sidebar expanded or collapsed from navOpen", () => {
  const open = render(<BaseLayoutShell {...props("wide")} />);
  expect(
    requireFor("the sidebar")(
      document.querySelector('[data-slot="sidebar"]')
    ).getAttribute("data-state")
  ).toBe("expanded");
  open.unmount();
  render(<BaseLayoutShell {...props("wide", { navOpen: false })} />);
  expect(
    requireFor("the sidebar")(
      document.querySelector('[data-slot="sidebar"]')
    ).getAttribute("data-state")
  ).toBe("collapsed");
});

it("should report the Sheet closing", () => {
  const shell = props("compact", { assistantSheetOpen: true });
  render(<BaseLayoutShell {...shell} />);
  const sheet = requireFor("the sheet content")(
    document.querySelector('[data-slot="sheet-content"]')
  );
  fireEvent.keyDown(sheet, { key: "Escape" });
  expect(shell.assistantState.onOpenChange).toHaveBeenCalledWith(false);
});

it("should collapse the assistant panel when assistantOpen turns false", () => {
  const { assistant } = handles();
  const { rerender } = render(<BaseLayoutShell {...props("wide")} />);
  expect(assistant.collapse).not.toHaveBeenCalled();
  expect(assistant.resize).not.toHaveBeenCalled();
  rerender(<BaseLayoutShell {...props("wide", { assistantOpen: false })} />);
  expect(assistant.collapse).toHaveBeenCalledTimes(1);
});

it("should mount a folded assistant folded, and not report it open", () => {
  // Without a saved horizontal layout the panel starts at its folded size, so
  // nothing reads as the assistant having been opened
  const folded = props("wide", { assistantOpen: false });
  render(<BaseLayoutShell {...folded} />);
  expect(folded.assistantState.onOpenChange).not.toHaveBeenCalled();
  expect(panelSpies.groups["layout-horizontal"].defaultLayout).toBeUndefined();
});

it("should still fold the panel after a trip through the compact Sheet", () => {
  const { assistant } = handles();
  const { rerender } = render(<BaseLayoutShell {...props("wide")} />);
  rerender(<BaseLayoutShell {...props("compact")} />);
  rerender(
    <BaseLayoutShell {...props("compact", { assistantSheetOpen: true })} />
  );
  rerender(<BaseLayoutShell {...props("wide")} />);
  assistant.collapse.mockClear();
  assistant.resize.mockClear();
  // The next real toggle on wide is a toggle, not a viewport switch
  rerender(<BaseLayoutShell {...props("wide", { assistantOpen: false })} />);
  expect(assistant.collapse).toHaveBeenCalledTimes(1);
});

it("should still open a folded panel after a trip through the compact Sheet", () => {
  const { assistant } = handles();
  assistant.isCollapsed.mockReturnValue(true);
  const { rerender } = render(
    <BaseLayoutShell {...props("wide", { assistantOpen: false })} />
  );
  rerender(<BaseLayoutShell {...props("compact")} />);
  rerender(
    <BaseLayoutShell {...props("compact", { assistantSheetOpen: true })} />
  );
  rerender(<BaseLayoutShell {...props("compact")} />);
  rerender(<BaseLayoutShell {...props("wide", { assistantOpen: false })} />);
  assistant.resize.mockClear();
  rerender(<BaseLayoutShell {...props("wide", { assistantOpen: true })} />);
  expect(assistant.resize).toHaveBeenCalledWith(PANEL_SIZES.assistant.default);
});

it.each([
  ["assistant", "assistant", "wide", {}, PANEL_SIZES.assistant.default],
  [
    "console",
    "consolePanel",
    "wide",
    { consoleOpen: true },
    PANEL_SIZES.console.default,
  ],
  ["files column", "files", "compact", {}, PANEL_SIZES.files.default],
] as const)(
  "should open the %s that mounts folded with its flag open, at its default size",
  (_, handle, viewport, choice, size) => {
    // `expand()` would open a panel that mounted folded at its minimum
    const panel = handles()[handle];
    panel.isCollapsed.mockReturnValue(true);
    render(<BaseLayoutShell {...props(viewport, choice)} />);
    expect(panel.resize).toHaveBeenCalledTimes(1);
    expect(panel.resize).toHaveBeenCalledWith(size);
    expect(panel.collapse).not.toHaveBeenCalled();
  }
);

it("should do nothing when the console panel already matches consoleOpen", () => {
  const { consolePanel } = handles();
  consolePanel.isCollapsed.mockReturnValue(true);
  render(<BaseLayoutShell {...props("wide")} />);
  expect(consolePanel.collapse).not.toHaveBeenCalled();
  expect(consolePanel.resize).not.toHaveBeenCalled();
});

it("should not take or save a horizontal layout below 1024 px", () => {
  const compact = props("compact", {
    horizontal: { assistant: 30, work: 70 },
  });
  render(<BaseLayoutShell {...compact} />);
  const group = panelSpies.groups["layout-horizontal"];
  expect(group.defaultLayout).toBeUndefined();
  expect(group.onLayoutChanged).toBeUndefined();
});

it("should take and save the horizontal layout on a wide screen", () => {
  const wide = props("wide", { horizontal: { assistant: 30, work: 70 } });
  render(<BaseLayoutShell {...wide} />);
  const group = panelSpies.groups["layout-horizontal"];
  expect(group.defaultLayout).toEqual({ assistant: 30, work: 70 });
  requireFor("the group's onLayoutChanged")(group.onLayoutChanged)(
    { assistant: 40, work: 60 },
    { isUserInteraction: true }
  );
  expect(wide.onHorizontalLayout).toHaveBeenCalledWith({
    assistant: 40,
    work: 60,
  });
});

it("should not save a layout the library settled on its own", () => {
  // On mount and on a window resize the group reports its clamped layout;
  // saving that would pin the sizes of a window the user has since left
  const wide = props("wide");
  render(<BaseLayoutShell {...wide} />);
  requireFor("the onLayoutChanged of group layout-horizontal")(
    panelSpies.groups["layout-horizontal"].onLayoutChanged
  )({ assistant: 40, work: 60 }, { isUserInteraction: false });
  requireFor("the onLayoutChanged of group layout-work")(
    panelSpies.groups["layout-work"].onLayoutChanged
  )({ files: 20, center: 80 }, { isUserInteraction: false });
  requireFor("the onLayoutChanged of group layout-vertical")(
    panelSpies.groups["layout-vertical"].onLayoutChanged
  )({ stage: 60, console: 40 }, { isUserInteraction: false });
  expect(wide.onHorizontalLayout).not.toHaveBeenCalled();
  expect(wide.onWorkLayout).not.toHaveBeenCalled();
  expect(wide.onVerticalLayout).not.toHaveBeenCalled();
});

it("should save a vertical layout the user dragged", () => {
  const wide = props("wide");
  render(<BaseLayoutShell {...wide} />);
  requireFor("the onLayoutChanged of group layout-vertical")(
    panelSpies.groups["layout-vertical"].onLayoutChanged
  )({ stage: 60, console: 40 }, { isUserInteraction: true });
  expect(wide.onVerticalLayout).toHaveBeenCalledWith({
    stage: 60,
    console: 40,
  });
});

it("should not throw or report when a panel cannot yet say whether it is folded", () => {
  const logs = logMemory();
  initLogger({ providers: [logs] });
  panelSpies.handles.forEach((handle) =>
    handle.isCollapsed.mockImplementation(() => {
      throw new Error("Panel constraints not found for Panel console");
    })
  );
  const { rerender } = render(<BaseLayoutShell {...props("wide")} />);
  expect(() =>
    rerender(<BaseLayoutShell {...props("wide", { consoleOpen: true })} />)
  ).not.toThrow();
  panelSpies.handles.forEach((handle) => {
    expect(handle.resize).not.toHaveBeenCalled();
    expect(handle.collapse).not.toHaveBeenCalled();
  });
  expect(logs.entries.filter((entry) => entry.report)).toHaveLength(0);
});

/** The three groups' `onLayoutChanged`, as the library calls them */
const settled = (
  id: "layout-horizontal" | "layout-work" | "layout-vertical",
  layout: Record<string, number>,
  isUserInteraction: boolean
) =>
  act(() =>
    requireFor("the group's onLayoutChanged")(
      panelSpies.groups[id].onLayoutChanged
    )(layout, { isUserInteraction })
  );

it("should report a drag that folds the assistant, and save its layout", () => {
  const { assistant } = handles();
  const wide = props("wide");
  render(<BaseLayoutShell {...wide} />);
  assistant.isCollapsed.mockReturnValue(true);
  settled("layout-horizontal", { assistant: 2, work: 98 }, true);
  expect(wide.assistantState.onOpenChange).toHaveBeenCalledWith(false);
  expect(wide.onHorizontalLayout).toHaveBeenCalledTimes(1);
});

it("should report a drag that unfolds the console", () => {
  const { consolePanel } = handles();
  consolePanel.isCollapsed.mockReturnValue(true);
  const wide = props("wide");
  render(<BaseLayoutShell {...wide} />);
  consolePanel.isCollapsed.mockReturnValue(false);
  settled("layout-vertical", { stage: 70, console: 30 }, true);
  expect(wide.consoleState.onOpenChange).toHaveBeenCalledWith(true);
});

it("should put back, not report, an open panel the library folded on its own", () => {
  // A restored size below the library's fold point mounts the panel folded
  const { assistant } = handles();
  const wide = props("wide", { horizontal: { assistant: 12, work: 88 } });
  render(<BaseLayoutShell {...wide} />);
  assistant.isCollapsed.mockReturnValue(true);
  settled("layout-horizontal", { assistant: 2, work: 98 }, false);
  expect(wide.assistantState.onOpenChange).not.toHaveBeenCalled();
  expect(wide.onHorizontalLayout).not.toHaveBeenCalled();
  expect(assistant.resize).toHaveBeenCalledWith(PANEL_SIZES.assistant.default);
  // Only the first layout it settles: a later one is a window resize
  assistant.resize.mockClear();
  settled("layout-horizontal", { assistant: 2, work: 98 }, false);
  expect(assistant.resize).not.toHaveBeenCalled();
});

it("should report an error from isCollapsed other than the expected one, once", () => {
  const logs = logMemory();
  initLogger({ providers: [logs] });
  const { consolePanel } = handles();
  consolePanel.isCollapsed.mockImplementation(() => {
    throw new TypeError("broken");
  });
  const wide = props("wide");
  render(<BaseLayoutShell {...wide} />);
  settled("layout-vertical", { stage: 70, console: 30 }, true);
  settled("layout-vertical", { stage: 60, console: 40 }, true);
  const errors = logs.entries.filter((entry) => entry.level === "error");
  expect(errors).toHaveLength(1);
  expect(errors[0].report).toBe(true);
  expect(errors[0].error?.message).toBe("broken");
});

it("should take a hidden files column out of the group, and its handle", () => {
  const { rerender } = render(<BaseLayoutShell {...props("wide")} />);
  expect(document.querySelector("#files[data-panel]")).not.toBeNull();
  rerender(<BaseLayoutShell {...props("wide", { filesOpen: false })} />);
  // Not collapsed to 0 px: a 0 px panel stays in the library's layout, which
  // snapped it open when a drag of the assistant's edge reflowed the work area
  expect(document.querySelector("#files[data-panel]")).toBeNull();
  expect(
    document.querySelector(
      '[data-slot="resizable-handle"][aria-controls="files"]'
    )
  ).toBeNull();
});

it("should take and save the work layout the user dragged", () => {
  const wide = props("wide", { work: { files: 25, center: 75 } });
  render(<BaseLayoutShell {...wide} />);
  expect(panelSpies.groups["layout-work"].defaultLayout).toEqual({
    files: 25,
    center: 75,
  });
  settled("layout-work", { files: 30, center: 70 }, true);
  expect(wide.onWorkLayout).toHaveBeenCalledWith({ files: 30, center: 70 });
});

it("should report a drag that folds the files column", () => {
  const { files } = handles();
  const wide = props("wide");
  render(<BaseLayoutShell {...wide} />);
  files.isCollapsed.mockReturnValue(true);
  settled("layout-work", { files: 5, center: 95 }, true);
  expect(wide.filesState.onOpenChange).toHaveBeenCalledWith(false);
  expect(wide.onWorkLayout).toHaveBeenCalledTimes(1);
});

it("should size the work area to hold an open files column beside the stage", () => {
  render(<BaseLayoutShell {...props("wide")} />);
  // What each panel is given is what the constants say
  expect(panelSpies.panels["center"].minSize).toBe(PANEL_SIZES.stage.min);
  expect(panelSpies.panels["files"].minSize).toBe(PANEL_SIZES.files.min);
  const workMin = panelSpies.panels["work"].minSize as number;
  expect(workMin).toBe(PANEL_SIZES.work.min);
  // And the work area never takes less than an open files column at its
  // minimum, the handle and the stage at its minimum need
  expect(workMin).toBeGreaterThanOrEqual(
    PANEL_SIZES.files.min + PANEL_SIZES.handle + PANEL_SIZES.stage.min
  );
  // A column opens at a width it can be dragged from, and folds below that
  expect(PANEL_SIZES.files.default).toBeGreaterThanOrEqual(
    PANEL_SIZES.files.min
  );
  expect(PANEL_SIZES.files.folded).toBeLessThan(PANEL_SIZES.files.min);
});

it("should give each panel its own id", () => {
  render(<BaseLayoutShell {...props("wide")} />);
  const ids = Array.from(document.querySelectorAll("[data-panel]")).map(
    (panel) => panel.id
  );
  expect(new Set(ids).size).toBe(ids.length);
});

it("should put back, not report, a files column the library folded on its own", () => {
  // A restored size below the library's fold point mounts the column folded
  const { files } = handles();
  const wide = props("wide", { work: { files: 5, center: 95 } });
  render(<BaseLayoutShell {...wide} />);
  files.isCollapsed.mockReturnValue(true);
  settled("layout-work", { files: 2, center: 98 }, false);
  expect(wide.filesState.onOpenChange).not.toHaveBeenCalled();
  expect(wide.onWorkLayout).not.toHaveBeenCalled();
  expect(files.resize).toHaveBeenCalledWith(PANEL_SIZES.files.default);
  // Only the first layout it settles: a later one is a window resize
  files.resize.mockClear();
  settled("layout-work", { files: 2, center: 98 }, false);
  expect(files.resize).not.toHaveBeenCalled();
});

it("should settle the files column on its own, whichever group settled first", () => {
  // The assistant's first settle must not use up the files column's
  const { assistant, files } = handles();
  const wide = props("wide");
  render(<BaseLayoutShell {...wide} />);
  assistant.isCollapsed.mockReturnValue(true);
  settled("layout-horizontal", { assistant: 2, work: 98 }, false);
  files.isCollapsed.mockReturnValue(true);
  settled("layout-work", { files: 2, center: 98 }, false);
  expect(files.resize).toHaveBeenCalledWith(PANEL_SIZES.files.default);
});

it("should open a reopened files column at the width it was dragged to", () => {
  const { rerender } = render(<BaseLayoutShell {...props("wide")} />);
  // Dragged to 300 px while open
  act(() =>
    requireFor("the onResize of panel files")(
      panelSpies.panels["files"].onResize
    )({ inPixels: 300 })
  );
  rerender(<BaseLayoutShell {...props("wide", { filesOpen: false })} />);
  rerender(<BaseLayoutShell {...props("wide", { filesOpen: true })} />);
  expect(
    (panelSpies.panels["files"] as { defaultSize?: unknown }).defaultSize
  ).toBe(300);
});

it("keeps the stage and the console mounted, and the stage node the same, across widths", () => {
  const stageMounts = vi.fn();
  const consoleMounts = vi.fn();
  const Probe = ({
    onMount,
    label,
  }: {
    onMount: () => void;
    label: string;
  }) => {
    useEffect(() => {
      onMount();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div>{label}</div>;
  };
  const stage = <Probe onMount={stageMounts} label="the stage" />;
  const consoleSlot = <Probe onMount={consoleMounts} label="the console" />;
  const choice = (viewport: BaseLayoutShellProps["viewport"]) =>
    props(viewport, { stage, console: consoleSlot });
  const { rerender } = render(<BaseLayoutShell {...choice("wide")} />);
  const stageBefore = screen.getByText("the stage");
  const consoleBefore = screen.getByText("the console");
  const steps = [
    "compact",
    "wide",
    "phone",
    "compact",
    "phone",
    "wide",
  ] as const;
  for (const viewport of steps) {
    rerender(<BaseLayoutShell {...choice(viewport)} />);
    expect(screen.getByText("the stage")).toBe(stageBefore);
    expect(screen.getByText("the console")).toBe(consoleBefore);
  }
  expect(stageMounts).toHaveBeenCalledTimes(1);
  expect(consoleMounts).toHaveBeenCalledTimes(1);
});

it("gives the navigation the stock Sidebar's context on a phone", () => {
  const Reads = ({ label }: { label: string }) => {
    useSidebar();
    return <div>{label}</div>;
  };
  render(
    <BaseLayoutShell
      {...props("phone", {
        nav: () => <Reads label="nav reads" />,
      })}
    />
  );
  expect(screen.getByText("nav reads")).toBeTruthy();
});

it("renders the pager, not the sidebar frame, on a phone", () => {
  render(<BaseLayoutShell {...props("phone")} />);
  expect(document.querySelector('[data-slot="sidebar"]')).toBeNull();
  const navigation = screen.getByRole("region", { name: "Navigation" });
  expect(within(navigation).getByText("nav slot")).toBeTruthy();
  expect(screen.getByTestId("phone-pager")).toBeTruthy();
});

describe("widening the assistant", () => {
  /** The shell's assistant slot, recording what it was last handed */
  const lastOf = (seen: { last: AssistantWide | null }) =>
    requireFor("the widening handed to the assistant slot")(seen.last);

  const slot = () => {
    const seen: { last: AssistantWide | null } = { last: null };
    const assistant = (wide: AssistantWide) => {
      seen.last = wide;
      return <section>assistant slot</section>;
    };
    return { seen, assistant };
  };

  it("should size the panel to its maximum and back to the size it had", () => {
    const { assistant: panel } = handles();
    const { seen, assistant } = slot();
    render(<BaseLayoutShell {...props("wide", { assistant })} />);
    act(() =>
      requireFor("the assistant panel's onResize")(
        panelSpies.panels.assistant.onResize
      )({ inPixels: 400 })
    );
    expect(lastOf(seen).wide).toBe(false);
    expect(lastOf(seen).canWiden).toBe(true);
    // The column at the left, not a Sheet
    expect(lastOf(seen).inSheet).toBe(false);

    act(() => lastOf(seen).setWide(true));
    expect(panel.resize).toHaveBeenLastCalledWith(PANEL_SIZES.assistant.max);
    expect(lastOf(seen).wide).toBe(true);
    act(() =>
      requireFor("the assistant panel's onResize")(
        panelSpies.panels.assistant.onResize
      )({
        inPixels: PANEL_SIZES.assistant.max,
      })
    );

    act(() => lastOf(seen).setWide(false));
    expect(panel.resize).toHaveBeenLastCalledWith(400);
    expect(lastOf(seen).wide).toBe(false);
  });

  it("should say whether it changed the panel, so only a real change is measured", () => {
    const { seen, assistant } = slot();
    render(<BaseLayoutShell {...props("wide", { assistant })} />);
    let changed: boolean | undefined;
    act(() => {
      changed = lastOf(seen).setWide(true);
    });
    expect(changed).toBe(true);
    // Already wide: nothing to do
    act(() => {
      changed = lastOf(seen).setWide(true);
    });
    expect(changed).toBe(false);
  });

  it("should say it changed nothing while the panel has not registered", () => {
    panelSpies.handles[0] =
      undefined as unknown as typeof panelSpies.handles[0];
    const { seen, assistant } = slot();
    render(<BaseLayoutShell {...props("wide", { assistant })} />);
    let changed: boolean | undefined;
    act(() => {
      changed = lastOf(seen).setWide(true);
    });
    expect(changed).toBe(false);
  });

  it("should save nothing for the library's own layout after a widen", () => {
    const { seen, assistant } = slot();
    const wide = props("wide", { assistant });
    render(<BaseLayoutShell {...wide} />);
    act(() => lastOf(seen).setWide(true));
    act(() =>
      requireFor("the onLayoutChanged of group layout-horizontal")(
        panelSpies.groups["layout-horizontal"].onLayoutChanged
      )({ assistant: 40, work: 60 }, { isUserInteraction: false })
    );
    expect(wide.onHorizontalLayout).not.toHaveBeenCalled();
    expect(lastOf(seen).wide).toBe(true);
  });

  it("should stop being wide on a drag, and leave the dragged size alone", () => {
    const { assistant: panel } = handles();
    const { seen, assistant } = slot();
    const wide = props("wide", { assistant });
    render(<BaseLayoutShell {...wide} />);
    act(() => lastOf(seen).setWide(true));
    panel.resize.mockClear();
    act(() =>
      requireFor("the onLayoutChanged of group layout-horizontal")(
        panelSpies.groups["layout-horizontal"].onLayoutChanged
      )({ assistant: 30, work: 70 }, { isUserInteraction: true })
    );
    expect(lastOf(seen).wide).toBe(false);
    expect(panel.resize).not.toHaveBeenCalled();
    expect(wide.onHorizontalLayout).toHaveBeenCalledWith({
      assistant: 30,
      work: 70,
    });
  });

  it("should do nothing below 1024 px, where the assistant is a Sheet", () => {
    const { assistant: panel } = handles();
    const { seen, assistant } = slot();
    render(
      <BaseLayoutShell
        {...props("compact", { assistant, assistantSheetOpen: true })}
      />
    );
    act(() => lastOf(seen).setWide(true));
    expect(panel.resize).not.toHaveBeenCalled();
    expect(lastOf(seen).wide).toBe(false);
    expect(lastOf(seen).canWiden).toBe(false);
    expect(lastOf(seen).inSheet).toBe(true);
  });

  it("should do nothing while the panel is folded", () => {
    const { assistant: panel } = handles();
    panel.isCollapsed.mockReturnValue(true);
    const { seen, assistant } = slot();
    render(
      <BaseLayoutShell
        {...props("wide", { assistant, assistantOpen: false })}
      />
    );
    act(() => lastOf(seen).setWide(true));
    expect(panel.resize).not.toHaveBeenCalled();
    expect(lastOf(seen).wide).toBe(false);
  });

  it("should reopen a panel folded while wide at the size it had before", () => {
    const { assistant: panel } = handles();
    const { seen, assistant } = slot();
    const { rerender } = render(
      <BaseLayoutShell {...props("wide", { assistant })} />
    );
    act(() => lastOf(seen).setWide(true));
    act(() =>
      requireFor("the assistant panel's onResize")(
        panelSpies.panels.assistant.onResize
      )({
        inPixels: PANEL_SIZES.assistant.max,
      })
    );
    rerender(
      <BaseLayoutShell
        {...props("wide", { assistant, assistantOpen: false })}
      />
    );
    expect(panel.collapse).toHaveBeenCalledTimes(1);
    expect(lastOf(seen).wide).toBe(false);
    panel.isCollapsed.mockReturnValue(true);
    panel.resize.mockClear();
    rerender(<BaseLayoutShell {...props("wide", { assistant })} />);
    expect(panel.resize).toHaveBeenCalledWith(PANEL_SIZES.assistant.default);
  });

  it("should stop being wide when the window narrows to the Sheet", () => {
    const { seen, assistant } = slot();
    const { rerender } = render(
      <BaseLayoutShell {...props("wide", { assistant })} />
    );
    act(() => lastOf(seen).setWide(true));
    rerender(<BaseLayoutShell {...props("compact", { assistant })} />);
    rerender(<BaseLayoutShell {...props("wide", { assistant })} />);
    expect(lastOf(seen).wide).toBe(false);
  });

  it("should do nothing on a phone, where the assistant is a page of the pager", () => {
    const { assistant: panel } = handles();
    const { seen, assistant } = slot();
    render(<BaseLayoutShell {...props("phone", { assistant })} />);
    act(() => lastOf(seen).setWide(true));
    expect(panel.resize).not.toHaveBeenCalled();
    expect(lastOf(seen).wide).toBe(false);
    // A page, not the right Sheet
    expect(lastOf(seen).inSheet).toBe(false);
  });

  it("should not offer Widen under Home, where the assistant is its Sheet", () => {
    const { assistant: panel } = handles();
    const { seen, assistant } = slot();
    render(
      <BaseLayoutShell
        {...props("wide", {
          assistant,
          home: <div>home</div>,
          homeAssistantOpen: true,
        })}
      />
    );
    expect(lastOf(seen).canWiden).toBe(false);
    // Under Home the assistant is the right Sheet at every width
    expect(lastOf(seen).inSheet).toBe(true);
    act(() => lastOf(seen).setWide(true));
    expect(panel.resize).not.toHaveBeenCalled();
    expect(lastOf(seen).wide).toBe(false);
  });
});

describe("with Home", () => {
  /** Counts its mounts: under Home the stage and the console never mount */
  const Mounts = ({
    testId,
    onMount,
  }: {
    testId: string;
    onMount: () => void;
  }) => {
    useEffect(() => {
      onMount();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid={testId} />;
  };
  const withHome = (
    testViewport: BaseLayoutShellProps["viewport"],
    choice: { homeAssistantOpen?: boolean } = {}
  ) => {
    const mounts = { stage: vi.fn(), console: vi.fn() };
    const rendered = render(
      <BaseLayoutShell
        {...props(testViewport, {
          home: <div>home slot</div>,
          homeAssistantOpen: choice.homeAssistantOpen,
          stage: <Mounts testId="stage-probe" onMount={mounts.stage} />,
          console: <Mounts testId="console-probe" onMount={mounts.console} />,
        })}
      />
    );
    return { mounts, rendered };
  };
  const expectNoWork = (mounts: {
    stage: ReturnType<typeof vi.fn>;
    console: ReturnType<typeof vi.fn>;
  }) => {
    expect(screen.queryByTestId("stage-probe")).toBeNull();
    expect(screen.queryByTestId("console-probe")).toBeNull();
    expect(mounts.stage).not.toHaveBeenCalled();
    expect(mounts.console).not.toHaveBeenCalled();
  };

  it.each(["wide", "compact", "phone"] as const)(
    "mounts the stage and the console once when Home leaves (%s)",
    (viewport) => {
      const { mounts, rendered } = withHome(viewport);
      rendered.rerender(
        <BaseLayoutShell
          {...props(viewport, {
            stage: <Mounts testId="stage-probe" onMount={mounts.stage} />,
            console: <Mounts testId="console-probe" onMount={mounts.console} />,
          })}
        />
      );
      expect(screen.getByTestId("stage-probe")).toBeTruthy();
      expect(screen.getByTestId("console-probe")).toBeTruthy();
      expect(screen.queryByText("home slot")).toBeNull();
      expect(mounts.stage).toHaveBeenCalledTimes(1);
      expect(mounts.console).toHaveBeenCalledTimes(1);
    }
  );

  describe("going to Home and back", () => {
    const shell = (
      viewport: BaseLayoutShellProps["viewport"],
      mounts: { stage: () => void; console: () => void },
      choice: { home?: ReactNode; keepWork?: boolean }
    ) => (
      <BaseLayoutShell
        {...props(viewport, {
          home: choice.home,
          keepWork: choice.keepWork,
          stage: <Mounts testId="stage-probe" onMount={mounts.stage} />,
          console: <Mounts testId="console-probe" onMount={mounts.console} />,
        })}
      />
    );
    const there = (
      viewport: BaseLayoutShellProps["viewport"],
      keepWork: boolean
    ) => {
      const mounts = { stage: vi.fn(), console: vi.fn() };
      const rendered = render(shell(viewport, mounts, {}));
      rendered.rerender(
        shell(viewport, mounts, { home: <div>home slot</div>, keepWork })
      );
      return { mounts, rendered };
    };

    it.each(["wide", "compact", "phone"] as const)(
      "keeps the stage and the console mounted, off screen, with keepWork (%s)",
      (viewport) => {
        const { mounts, rendered } = there(viewport, true);
        expect(screen.getByText("home slot")).toBeTruthy();
        expect(screen.queryByTestId("stage-probe")).toBeNull();
        expect(screen.queryByTestId("console-probe")).toBeNull();

        rendered.rerender(shell(viewport, mounts, {}));
        expect(screen.getByTestId("stage-probe")).toBeTruthy();
        expect(screen.getByTestId("console-probe")).toBeTruthy();
        expect(mounts.stage).toHaveBeenCalledTimes(1);
        expect(mounts.console).toHaveBeenCalledTimes(1);
      }
    );

    it.each(["wide", "phone"] as const)(
      "turns the kept work's keybinds off under Home, and on again after (%s)",
      (viewport) => {
        const seen: boolean[] = [];
        const Keys = () => {
          seen.push(useContext(KeybindsActive));
          return null;
        };
        const tree = (home?: ReactNode) => (
          <BaseLayoutShell
            {...props(viewport, { home, keepWork: true, stage: <Keys /> })}
          />
        );
        const { rerender } = render(tree());
        expect(seen.at(-1)).toBe(true);
        rerender(tree(<div>home slot</div>));
        expect(seen.at(-1)).toBe(false);
        rerender(tree());
        expect(seen.at(-1)).toBe(true);
      }
    );

    it.each(["wide", "phone"] as const)(
      "mounts the work afresh without keepWork (%s)",
      (viewport) => {
        const { mounts, rendered } = there(viewport, false);
        rendered.rerender(shell(viewport, mounts, {}));
        expect(mounts.stage).toHaveBeenCalledTimes(2);
        expect(mounts.console).toHaveBeenCalledTimes(2);
      }
    );
  });

  it("lays out the work group without Home, as the frame's id says", () => {
    render(<BaseLayoutShell {...props("wide")} />);
    expect(document.getElementById("layout-horizontal")).not.toBeNull();
  });

  it("shows Home beside the navigation on a wide screen, under the column bar, with no stage, tabs, console or columns", () => {
    const { mounts } = withHome("wide");
    expect(screen.getByText("home slot")).toBeTruthy();
    expect(screen.getByText("nav slot")).toBeTruthy();
    expectNoWork(mounts);
    expect(document.getElementById("layout-horizontal")).toBeNull();
    expect(screen.queryByText("assistant slot")).toBeNull();
    expect(screen.queryByText("files slot")).toBeNull();
    expect(screen.queryByText("stage tabs")).toBeNull();
    const bar = screen.getByText("stage bar");
    expect(
      bar.compareDocumentPosition(screen.getByText("home slot")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("shows Home under the column bar between 768 and 1023 px, with no assistant Sheet of the work's", () => {
    const { mounts } = withHome("compact");
    expect(screen.getByText("home slot")).toBeTruthy();
    expect(screen.getByText("nav slot")).toBeTruthy();
    expect(screen.getByText("stage bar")).toBeTruthy();
    expect(screen.queryByText("stage tabs")).toBeNull();
    expectNoWork(mounts);
    expect(document.getElementById("layout-horizontal")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Assistant" })).toBeNull();
  });

  it.each(["wide", "compact", "phone"] as const)(
    "opens the assistant as a right Sheet on %s",
    (viewport) => {
      withHome(viewport, { homeAssistantOpen: true });
      const dialog = screen.getByRole("dialog", { name: "Assistant" });
      expect(within(dialog).getByText("assistant slot")).toBeTruthy();
    }
  );

  it("keeps the assistant Sheet closed until it is asked for", () => {
    withHome("wide");
    expect(screen.queryByRole("dialog", { name: "Assistant" })).toBeNull();
  });

  it("puts Home on the pager's work page on a phone, with no preview page", () => {
    const { mounts } = withHome("phone");
    const work = screen.getByRole("region", { name: "Work" });
    expect(within(work).getByText("home slot")).toBeTruthy();
    const bar = within(work).getByTestId("phone-bar");
    expect(within(bar).getByRole("button", { name: "Menu" })).toBeTruthy();
    expect(within(bar).queryByRole("radiogroup", { name: "Show" })).toBeNull();
    expect(
      within(bar).queryByRole("button", { name: "Preview the build" })
    ).toBeNull();
    expect(screen.queryByRole("region", { name: "Preview" })).toBeNull();
    expect(screen.getByRole("region", { name: "Navigation" })).toBeTruthy();
    expectNoWork(mounts);
  });
});

describe("with a page", () => {
  const Mounts = ({ onMount }: { onMount: () => void }) => {
    useEffect(() => {
      onMount();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="stage-probe" />;
  };

  it.each(["wide", "compact"] as const)(
    "covers the work with the page, the work still mounted and inert under it (%s)",
    (viewport) => {
      const mounted = vi.fn();
      const choice = { stage: <Mounts onMount={mounted} /> };
      const { rerender } = render(
        <BaseLayoutShell
          {...props(viewport, {
            stage: choice.stage,
            cover: <div>page slot</div>,
          })}
        />
      );
      const page = screen.getByText("page slot");
      expect(screen.getByText("page bar")).toBeTruthy();
      expect(page.closest("[inert]")).toBeNull();
      expect(
        screen.getByTestId("stage-probe").closest("[inert]")
      ).not.toBeNull();
      expect(screen.getByText("stage bar").closest("[inert]")).not.toBeNull();

      rerender(
        <BaseLayoutShell {...props(viewport, { stage: choice.stage })} />
      );
      expect(screen.queryByText("page slot")).toBeNull();
      expect(screen.getByTestId("stage-probe").closest("[inert]")).toBeNull();
      expect(mounted).toHaveBeenCalledTimes(1);
    }
  );

  it("stands in Home's place, under its own bar", () => {
    render(
      <BaseLayoutShell
        {...props("wide", {
          home: <div>home slot</div>,
          cover: <div>page slot</div>,
        })}
      />
    );
    expect(screen.getByText("page slot")).toBeTruthy();
    expect(screen.getByText("page bar")).toBeTruthy();
    expect(screen.queryByText("home slot")).toBeNull();
    expect(screen.queryByText("stage bar")).toBeNull();
  });

  it("puts the page on the pager's work page on a phone", () => {
    render(
      <BaseLayoutShell {...props("phone", { cover: <div>page slot</div> })} />
    );
    const work = screen.getByRole("region", { name: "Work" });
    expect(within(work).getByText("page slot")).toBeTruthy();
  });
});

describe("in a tutorial", () => {
  const tutorialNav = (
    // eslint-disable-next-line layers/curry-order -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
    fold: NonNullable<BaseLayoutShellProps["tutorial"]>["nav"]["fold"] = "rail"
  ): NonNullable<BaseLayoutShellProps["tutorial"]>["nav"] => ({
    fold,
    onOpenChange: vi.fn(),
    onClose: vi.fn(),
  });
  const inTutorial = (
    viewport: BaseLayoutShellProps["viewport"],
    // eslint-disable-next-line layers/curry-order -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
    nav = tutorialNav(),
    // eslint-disable-next-line layers/curry-order -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
    choice: PropsChoice = {}
    // eslint-disable-next-line max-params -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
  ): BaseLayoutShellProps => {
    const base = props(viewport, choice);
    return {
      viewport: base.viewport,
      navOpen: base.navOpen,
      onNavOpenChange: base.onNavOpenChange,
      assistantState: base.assistantState,
      filesState: base.filesState,
      consoleState: base.consoleState,
      horizontal: base.horizontal,
      work: base.work,
      vertical: base.vertical,
      onHorizontalLayout: base.onHorizontalLayout,
      onWorkLayout: base.onWorkLayout,
      onVerticalLayout: base.onVerticalLayout,
      nav: base.nav,
      files: base.files,
      stageBar: base.stageBar,
      stageTabs: base.stageTabs,
      stage: base.stage,
      console: base.console,
      assistant: base.assistant,
      home: base.home,
      keepWork: base.keepWork,
      cover: base.cover,
      phone: base.phone,
      tutorial: {
        chat: <section>chat slot</section>,
        nav,
        overNav: <div>hint slot</div>,
      },
    };
  };

  it("lays out the rail, the chat, then the stage over the console, with no stage bar, files or assistant", () => {
    render(<BaseLayoutShell {...inTutorial("wide")} />);
    const order = ["nav slot", "chat slot", "stage slot", "console slot"].map(
      (slot) => screen.getByText(slot)
    );
    order.slice(1).forEach((element, index) => {
      expect(
        order[index].compareDocumentPosition(element) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    });
    expect(screen.queryByText("stage bar")).toBeNull();
    expect(screen.queryByText("stage tabs")).toBeNull();
    expect(screen.queryByText("assistant slot")).toBeNull();
    expect(screen.getByText("hint slot")).toBeTruthy();
  });

  it("has no files column in the frame, whatever was saved: the workspace head holds the tree", () => {
    const files = vi.fn(() => <aside>files slot</aside>);
    const shell = inTutorial("wide", tutorialNav("rail"), {
      filesOpen: true,
      files,
    });
    render(<BaseLayoutShell {...shell} />);
    expect(screen.queryByText("files slot")).toBeNull();
    expect(files).not.toHaveBeenCalled();
    expect(panelSpies.panels.files).toBeUndefined();
  });

  it("brings the files column back on the way out of the frame", () => {
    const { rerender } = render(
      <BaseLayoutShell
        {...inTutorial("wide", tutorialNav(), { filesOpen: true })}
      />
    );
    rerender(<BaseLayoutShell {...props("wide", { filesOpen: true })} />);
    expect(screen.getByText("files slot")).toBeTruthy();
  });

  it("keeps today's layout below a wide window, which no source draws", () => {
    // eslint-disable-next-line unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
    const nav = vi.fn(() => null);
    render(
      <BaseLayoutShell
        {...inTutorial("compact", tutorialNav("rail"), { navOpen: true, nav })}
      />
    );
    expect(screen.queryByText("chat slot")).toBeNull();
    expect(screen.getByText("stage bar")).toBeTruthy();
    expect(nav).toHaveBeenLastCalledWith(
      expect.objectContaining({ collapsed: false })
    );
  });

  it("keeps the stage mounted on the way in and out", () => {
    const mounted = vi.fn();
    const Probe = () => {
      useEffect(() => {
        mounted();
      }, []);
      return <div>probe</div>;
    };
    const { rerender } = render(
      <BaseLayoutShell {...props("wide", { stage: <Probe /> })} />
    );
    rerender(
      <BaseLayoutShell
        {...inTutorial("wide", tutorialNav(), { stage: <Probe /> })}
      />
    );
    rerender(<BaseLayoutShell {...props("wide", { stage: <Probe /> })} />);
    expect(mounted).toHaveBeenCalledTimes(1);
  });

  it("takes the navigation's open state from the frame, not the saved layout", () => {
    // eslint-disable-next-line unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
    const nav = vi.fn(() => null);
    const shell = inTutorial("wide", tutorialNav("rail"), {
      navOpen: true,
      nav,
    });
    render(<BaseLayoutShell {...shell} />);
    expect(nav).toHaveBeenLastCalledWith(
      expect.objectContaining({ collapsed: true })
    );
  });

  it("reports the stock toggle to the frame, and writes nothing saved", () => {
    let toggle: (() => void) | undefined;
    const nav = vi.fn((stock: { toggle: () => void }) => {
      toggle = stock.toggle;
      // eslint-disable-next-line unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
      return null;
    });
    const frameNav = tutorialNav("rail");
    const shell = inTutorial("wide", frameNav, { nav });
    render(<BaseLayoutShell {...shell} />);
    act(() => toggle?.());
    expect(frameNav.onOpenChange).toHaveBeenCalledWith(true);
    expect(shell.onNavOpenChange).not.toHaveBeenCalled();
  });

  it("covers the chat with a scrim while the navigation is an overlay, which closes it", () => {
    const frameNav = tutorialNav("overlay");
    render(<BaseLayoutShell {...inTutorial("wide", frameNav)} />);
    fireEvent.click(screen.getByTestId("tutorial-nav-scrim"));
    expect(frameNav.onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the overlay's column at the rail's width beside the chat", () => {
    render(<BaseLayoutShell {...inTutorial("wide", tutorialNav("overlay"))} />);
    const wrapper = requireFor("the sidebar wrapper")(
      document.querySelector('[data-slot="sidebar-wrapper"]')
    );
    expect(wrapper.getAttribute("data-nav-overlay")).toBe("true");
  });

  it("draws no scrim while the navigation is pinned", () => {
    render(<BaseLayoutShell {...inTutorial("wide", tutorialNav("pinned"))} />);
    expect(screen.queryByTestId("tutorial-nav-scrim")).toBeNull();
  });

  it("closes the overlay on a pick in the navigation", () => {
    const frameNav = tutorialNav("overlay");
    render(
      <BaseLayoutShell
        {...inTutorial("wide", frameNav, {
          nav: () => <a href="#programs">Programs</a>,
        })}
      />
    );
    fireEvent.click(screen.getByText("Programs"));
    expect(frameNav.onClose).toHaveBeenCalledTimes(1);
  });

  it("closes the overlay on Escape and gives focus back", () => {
    const frameNav = tutorialNav();
    const { rerender } = render(
      <>
        <button>before</button>
        <BaseLayoutShell
          {...inTutorial("wide", frameNav, {
            nav: () => <a href="#programs">Programs</a>,
          })}
        />
      </>
    );
    const before = screen.getByText("before");
    before.focus();
    const open = tutorialNav("overlay");
    rerender(
      <>
        <button>before</button>
        <BaseLayoutShell
          {...inTutorial("wide", open, {
            nav: () => <a href="#programs">Programs</a>,
          })}
        />
      </>
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(open.onClose).toHaveBeenCalledTimes(1);
    rerender(
      <>
        <button>before</button>
        <BaseLayoutShell
          {...inTutorial("wide", frameNav, {
            nav: () => <a href="#programs">Programs</a>,
          })}
        />
      </>
    );
    expect(document.activeElement).toBe(before);
  });

  it("leaves the overlay open for a click in a menu the navigation portaled elsewhere", () => {
    const frameNav = tutorialNav("overlay");
    const Portaled = () => createPortal(<button>Rename</button>, document.body);
    render(
      <BaseLayoutShell
        {...inTutorial("wide", frameNav, { nav: () => <Portaled /> })}
      />
    );
    fireEvent.click(screen.getByText("Rename"));
    expect(frameNav.onClose).not.toHaveBeenCalled();
  });

  it("leaves the overlay open for a menu's trigger, which opens in place", () => {
    const frameNav = tutorialNav("overlay");
    render(
      <BaseLayoutShell
        {...inTutorial("wide", frameNav, {
          nav: () => <button aria-haspopup="menu">Account</button>,
        })}
      />
    );
    fireEvent.click(screen.getByText("Account"));
    expect(frameNav.onClose).not.toHaveBeenCalled();
  });

  it("keeps focus on the pin when the overlay is pinned", () => {
    const Pin = () => <button>Keep open</button>;
    const { rerender } = render(
      <>
        <button>before</button>
        <BaseLayoutShell
          {...inTutorial("wide", tutorialNav("rail"), { nav: () => <Pin /> })}
        />
      </>
    );
    screen.getByText("before").focus();
    rerender(
      <>
        <button>before</button>
        <BaseLayoutShell
          {...inTutorial("wide", tutorialNav("overlay"), {
            nav: () => <Pin />,
          })}
        />
      </>
    );
    screen.getByText("Keep open").focus();
    rerender(
      <>
        <button>before</button>
        <BaseLayoutShell
          {...inTutorial("wide", tutorialNav("pinned"), { nav: () => <Pin /> })}
        />
      </>
    );
    expect(document.activeElement).toBe(screen.getByText("Keep open"));
  });

  it("leaves Escape to a menu open over the navigation", () => {
    const frameNav = tutorialNav("overlay");
    render(
      <BaseLayoutShell
        {...inTutorial("wide", frameNav, {
          nav: () => (
            <div role="menu">
              <button>Rename</button>
            </div>
          ),
        })}
      />
    );
    fireEvent.keyDown(screen.getByText("Rename"), { key: "Escape" });
    expect(frameNav.onClose).not.toHaveBeenCalled();
  });

  it("follows the saved layout under a page, where the frame does not show", () => {
    // eslint-disable-next-line unicorn/no-null -- tutorial flow v2 predates this rule; cleanup tracked from SF#94
    const nav = vi.fn(() => null);
    render(
      <BaseLayoutShell
        {...inTutorial("wide", tutorialNav("rail"), {
          navOpen: true,
          nav,
          cover: <div>page slot</div>,
        })}
      />
    );
    expect(nav).toHaveBeenLastCalledWith(
      expect.objectContaining({ collapsed: false })
    );
    expect(screen.queryByText("hint slot")).toBeNull();
  });

  it("keeps the phone's pager, with no chat column", () => {
    render(<BaseLayoutShell {...inTutorial("phone")} />);
    expect(screen.queryByText("chat slot")).toBeNull();
    expect(screen.getByRole("region", { name: "Work" })).toBeTruthy();
  });

  // The tutorial's phone layout draws its drawer from the flag its bar
  // writes: the visit's (`phone.consoleOpen`) at phone width, the saved
  // layout's (`consoleState.open`) in the compact band
  it.each([
    ["phone", { phoneFlag: true, savedFlag: false }],
    ["compact", { phoneFlag: false, savedFlag: true }],
  ] as const)(
    "sizes the tutorial phone's console drawer by the flag of its width (%s)",
    (viewport, flags) => {
      const shell = inTutorial(viewport, tutorialNav(), {
        consoleOpen: flags.savedFlag,
      });
      shell.phone.consoleOpen = flags.phoneFlag;
      shell.tutorial = {
        chat: <section>chat slot</section>,
        nav: tutorialNav(),
        phone: {
          head: <header>tutorial head</header>,
          chat: <p>chat body</p>,
          space: "code",
          onSpace: vi.fn(),
        },
      };
      render(<BaseLayoutShell {...shell} />);
      const drawer = screen.getByRole("region", { name: "Code" })
        .lastElementChild as HTMLElement;
      // Open: no bar-height style, the open drawer's cap
      expect(drawer.style.height).toBe("");
      expect(drawer.className).toContain("max-h-[42dvh]");
    }
  );
});

describe("the docked project tree", () => {
  it("draws the unpin at the files column's top when it can undock", () => {
    const onUndockFiles = vi.fn();
    render(
      <TooltipProvider>
        <BaseLayoutShell {...props("wide")} onUndockFiles={onUndockFiles} />
      </TooltipProvider>
    );
    const files = requireFor("the files column")(
      screen.getByText("files slot").parentElement
    );
    fireEvent.click(
      within(files).getByRole("button", { name: "Undock the files" })
    );
    expect(onUndockFiles).toHaveBeenCalledTimes(1);
  });

  it("draws no unpin without a way to undock", () => {
    render(<BaseLayoutShell {...props("wide")} />);
    expect(
      screen.queryByRole("button", { name: "Undock the files" })
    ).toBeNull();
  });

  it("reports the code area's width, the files column and the stage together", () => {
    const observed: Array<{
      el: Element;
      cb: (entries: Array<{ contentRect: { width: number } }>) => void;
    }> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(
          private cb: (
            entries: Array<{ contentRect: { width: number } }>
          ) => void
        ) {}
        observe(el: Element) {
          observed.push({ el, cb: this.cb });
        }
        unobserve() {}
        disconnect() {}
      }
    );
    const onCodeWidth = vi.fn();
    render(<BaseLayoutShell {...props("wide")} onCodeWidth={onCodeWidth} />);
    // The shell's own observer, after the library's on the same element
    const work = observed.filter(({ el }) => el.id === "layout-work").at(-1);
    expect(work).toBeDefined();
    act(() => work?.cb([{ contentRect: { width: 1000 } }]));
    expect(onCodeWidth).toHaveBeenLastCalledWith(1000);
  });
});
