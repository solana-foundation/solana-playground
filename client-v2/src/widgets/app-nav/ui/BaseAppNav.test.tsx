import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { requireFor } from "@/test-utils/require-for";

import type { NavItem } from "../model/nav-item";
import BaseAppNav from "./BaseAppNav";

// The stock Sidebar reads the viewport through `matchMedia`, which jsdom lacks
beforeAll(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const draw = (collapsed: boolean, onOpen = vi.fn(), onToggle = vi.fn()) =>
  render(
    <TooltipProvider>
      <SidebarProvider>
        <BaseAppNav
          collapsed={collapsed}
          onToggle={onToggle}
          onOpen={onOpen}
          logo={<span>logo</span>}
          railLogo={<span>rail logo</span>}
          projects={<span>projects</span>}
          footer={<span>footer</span>}
          railFooter={<span>rail footer</span>}
          setup={<span>setup</span>}
        />
      </SidebarProvider>
    </TooltipProvider>
  );

/** What the open tooltip says: the design system draws it in its portal */
const tipText = () =>
  waitFor(() => {
    const text = document.querySelector("[data-base-ui-portal]")?.textContent;
    if (!text) throw new Error("no tooltip yet");
    return text;
  });

it("renders the four items and reports each pick", () => {
  const onOpen = vi.fn();
  draw(false, onOpen);
  const picks: [string, NavItem][] = [
    ["Home", "home"],
    ["New project", "new-project"],
    ["Tutorials", "tutorials"],
    ["Programs", "programs"],
  ];
  for (const [label, item] of picks) {
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(onOpen).toHaveBeenLastCalledWith(item);
  }
  expect(onOpen).toHaveBeenCalledTimes(4);
});

it("shows the logo, project list and footer when open, not the rail's", () => {
  draw(false);
  expect(screen.getByText("projects")).toBeTruthy();
  expect(screen.getByText("footer")).toBeTruthy();
  expect(screen.getByText("logo")).toBeTruthy();
  expect(screen.getByText("setup")).toBeTruthy();
  expect(screen.queryByText("rail footer")).toBeNull();
});

it("swaps the logo, project list and footer for the rail's when collapsed, keeping the items", () => {
  draw(true);
  expect(screen.queryByText("logo")).toBeNull();
  expect(screen.getByText("rail logo")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Go to Home" })).toBeNull();
  expect(screen.queryByText("projects")).toBeNull();
  expect(screen.queryByText("footer")).toBeNull();
  expect(screen.queryByText("setup")).toBeNull();
  expect(screen.getByText("rail footer")).toBeTruthy();
  for (const label of ["Home", "New project", "Tutorials", "Programs"]) {
    expect(screen.getByRole("button", { name: label })).toBeTruthy();
  }
});

it("names the toggle for what it will do", () => {
  const onToggle = vi.fn();
  draw(false, vi.fn(), onToggle);
  fireEvent.click(screen.getByRole("button", { name: "Collapse navigation" }));
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it("expands a collapsed navigation from the trimmed logo, with no collapse icon beside it", () => {
  const onToggle = vi.fn();
  draw(true, vi.fn(), onToggle);
  const expand = screen.getByRole("button", { name: "Expand navigation" });
  expect(expand.textContent).toBe("rail logo");
  expect(screen.getAllByRole("button", { name: /navigation/ })).toHaveLength(1);
  fireEvent.click(expand);
  expect(onToggle).toHaveBeenCalledTimes(1);
});

it("hands focus to the toggle that replaces the one pressed", () => {
  const nav = (collapsed: boolean) => (
    <TooltipProvider>
      <SidebarProvider>
        <BaseAppNav
          collapsed={collapsed}
          onToggle={vi.fn()}
          onOpen={vi.fn()}
          logo={<span>logo</span>}
          railLogo={<span>rail logo</span>}
          projects={undefined}
          footer={undefined}
          railFooter={undefined}
          setup={undefined}
        />
      </SidebarProvider>
    </TooltipProvider>
  );
  const { rerender } = render(nav(true));
  const expand = screen.getByRole("button", { name: "Expand navigation" });
  expand.focus();
  fireEvent.click(expand);
  rerender(nav(false));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Collapse navigation" })
  );
  fireEvent.click(screen.getByRole("button", { name: "Collapse navigation" }));
  rerender(nav(true));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Expand navigation" })
  );
});

it("takes no focus for a toggle pressed without it", () => {
  const nav = (collapsed: boolean) => (
    <TooltipProvider>
      <SidebarProvider>
        <BaseAppNav
          collapsed={collapsed}
          onToggle={vi.fn()}
          onOpen={vi.fn()}
          logo={<span>logo</span>}
          railLogo={<span>rail logo</span>}
          projects={undefined}
          footer={undefined}
          railFooter={undefined}
          setup={undefined}
        />
      </SidebarProvider>
    </TooltipProvider>
  );
  const { rerender } = render(nav(true));
  fireEvent.click(screen.getByRole("button", { name: "Expand navigation" }));
  rerender(nav(false));
  expect(document.activeElement).toBe(document.body);
});

it("on a phone, heads the menu with the logo and a close, not a collapse", () => {
  const onToggle = vi.fn();
  render(
    <TooltipProvider>
      <SidebarProvider>
        <BaseAppNav
          phone
          collapsed={false}
          onToggle={onToggle}
          onOpen={vi.fn()}
          logo={<span>logo</span>}
          railLogo={<span>rail logo</span>}
          projects={<span>projects</span>}
          footer={<span>footer</span>}
          railFooter={<span>rail footer</span>}
          setup={<span>setup</span>}
        />
      </SidebarProvider>
    </TooltipProvider>
  );
  expect(screen.getByText("logo")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Collapse navigation" })
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close the menu" }));
  expect(onToggle).toHaveBeenCalledOnce();
});

it("takes the logo to Home, in the column and at the head of the phone's menu", () => {
  const onOpen = vi.fn();
  draw(false, onOpen);
  fireEvent.click(screen.getByRole("button", { name: "Go to Home" }));
  expect(onOpen).toHaveBeenLastCalledWith("home");

  render(
    <TooltipProvider>
      <SidebarProvider>
        <BaseAppNav
          phone
          collapsed={false}
          onToggle={vi.fn()}
          onOpen={onOpen}
          logo={<span>phone logo</span>}
          railLogo={undefined}
          projects={undefined}
          footer={undefined}
          railFooter={undefined}
          setup={undefined}
        />
      </SidebarProvider>
    </TooltipProvider>
  );
  const phoneLogo = requireFor("the phone logo's button")(
    screen.getByText("phone logo").closest("button")
  );
  expect(phoneLogo.getAttribute("aria-label")).toBe("Go to Home");
  fireEvent.click(phoneLogo);
  expect(onOpen).toHaveBeenCalledTimes(2);
  expect(onOpen).toHaveBeenLastCalledWith("home");
});

it("draws the way to a computer only on a phone, in its own group above Get set up", () => {
  const nav = (phone: boolean) => (
    <TooltipProvider>
      <SidebarProvider>
        <BaseAppNav
          phone={phone}
          collapsed={false}
          onToggle={vi.fn()}
          onOpen={vi.fn()}
          logo={<span>logo</span>}
          railLogo={<span>rail logo</span>}
          projects={<span>projects</span>}
          handoff={<span>handoff</span>}
          footer={<span>footer</span>}
          railFooter={<span>rail footer</span>}
          setup={<span>setup</span>}
        />
      </SidebarProvider>
    </TooltipProvider>
  );
  const { rerender } = render(nav(true));
  const projects = screen.getByText("projects");
  const handoff = screen.getByText("handoff");
  const setup = screen.getByText("setup");
  // Not in the group the project list sits in, where it read as a project
  const group = (node: Element) => node.closest("[data-sidebar=group]");
  expect(group(handoff)).toBeTruthy();
  expect(group(handoff)).not.toBe(group(projects));
  expect(
    projects.compareDocumentPosition(handoff) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  expect(
    handoff.compareDocumentPosition(setup) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  rerender(nav(false));
  expect(screen.queryByText("handoff")).toBeNull();
});

it("puts the pin in the open head only", () => {
  const drawPinned = (collapsed: boolean) =>
    render(
      <TooltipProvider>
        <SidebarProvider>
          <BaseAppNav
            collapsed={collapsed}
            onToggle={vi.fn()}
            onOpen={vi.fn()}
            logo={<span>logo</span>}
            railLogo={<span>mark</span>}
            projects={<span>projects</span>}
            footer={<span>footer</span>}
            railFooter={<span>rail footer</span>}
            setup={<span>setup</span>}
            pin={<button type="button">Keep open</button>}
          />
        </SidebarProvider>
      </TooltipProvider>
    );
  const open = drawPinned(false);
  expect(screen.getByRole("button", { name: "Keep open" })).toBeTruthy();
  open.unmount();
  drawPinned(true);
  expect(screen.queryByRole("button", { name: "Keep open" })).toBeNull();
});

it("names the folding key in the fold buttons' tooltips", async () => {
  const user = userEvent.setup();
  const { unmount } = draw(false);
  await user.hover(screen.getByRole("button", { name: "Collapse navigation" }));
  expect(await tipText()).toBe("Collapse navigation (⌘B)");
  unmount();

  draw(true);
  await user.hover(screen.getByRole("button", { name: "Expand navigation" }));
  expect(await tipText()).toBe("Expand navigation (⌘B)");
});

it("shows each item's label in a tooltip on the rail", async () => {
  const user = userEvent.setup();
  draw(true);
  await user.hover(screen.getByRole("button", { name: "Tutorials" }));
  expect(await tipText()).toBe("Tutorials");
});
