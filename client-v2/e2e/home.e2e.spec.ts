import type { Page } from "@playwright/test";

import { DESK, PHONE } from "../src/test-utils/fixtures/viewports";
import {
  expect,
  home,
  homeRegion,
  LONG,
  projectMenu,
  projectRow,
  startProject,
  stubAiStatus,
  stubSignedOut,
  test,
} from "./fixtures";
import { lineOf, linesOn } from "./telemetry";
import { openPhoneMenu, waitForPhonePage } from "./viewports";

test.describe("on a desktop window", () => {
  test.use({ viewport: DESK });

  test("client-v2-layout: An empty install", async ({ page }) => {
    await page.goto("/");
    await expect(home(page)).toBeVisible();

    const region = homeRegion(page);
    await expect(
      region.getByRole("textbox", { name: "Ask the assistant" })
    ).toBeVisible();
    await expect(
      region.getByRole("button", { name: /^New project/ })
    ).toBeVisible();
    // The way into the tutorials is the list's "See all"
    await expect(region.getByRole("button", { name: "See all" })).toBeVisible();
    await expect(
      region.getByRole("button", { name: "Open a program" })
    ).toBeVisible();
    // The tutorial rows, the start's three: each is a button named by its
    // tutorial, in the Tutorials list
    await expect(
      region.getByRole("list", { name: "Tutorials" }).getByRole("button")
    ).toHaveCount(3);

    await expect(page.locator("[data-new-project]")).toHaveCount(0);
    await expect(page.locator(".monaco-editor")).toHaveCount(0);
  });

  test("client-v2-layout: Home keeps its bar", async ({ page }) => {
    await page.goto("/");
    await expect(home(page)).toBeVisible();
    await expect(page.locator('[data-slot="stage-bar"]')).toHaveText(/^Home/);
  });

  test("client-v2-layout: New project from Home", async ({ page }) => {
    await page.goto("/");
    await startProject(page, "home-new");

    // The project is open in the editor (at 1280 the tree waits in its
    // dropdown, closed)
    await expect(page.locator("#tabs")).toContainText("lib.rs", LONG);
    // The project switcher names the new project
    await expect(
      page.getByRole("button", { name: "home-new", exact: true })
    ).toBeVisible();
    // A file of it is open: a tab, and its text in the editor
    await expect(
      page.locator('#tabs [data-slot="editor-tab"][id^="/"]').first()
    ).toBeVisible();
    await expect(page.locator(".monaco-editor").first()).toBeVisible();
    await expect(
      page.locator(".monaco-editor .view-lines").first()
    ).not.toBeEmpty();
  });

  test("client-v2-layout: A tutorial from Home", async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await expect(home(page)).toBeVisible();

    await homeRegion(page)
      .getByRole("button", { name: "Hello Anchor", exact: true })
      .click();

    // Hello Anchor has a definition: opening it creates its workspace and
    // opens it on its code, with no About page
    await expect(page).toHaveURL(/\/tutorials\/hello-anchor\/1$/, LONG);
    await expect(home(page)).toBeHidden();
    await expect(page.locator(".monaco-editor .view-lines")).toBeVisible(LONG);
  });

  test("client-v2-layout: Tiles that open a page", async ({ page }) => {
    const lines = linesOn(page);
    await page.goto("/");
    await expect(home(page)).toBeVisible();

    await homeRegion(page)
      .getByRole("button", { name: "Open a program" })
      .click();

    await expect(
      page.getByRole("searchbox", { name: "Search programs" })
    ).toBeVisible();
    await expect(home(page)).toBeHidden();
    await expect(page.locator("[data-new-project]")).toHaveCount(0);
    await expect
      .poll(() => lineOf(lines, "catalog_shown"))
      .toContain("via: home");
  });

  test("client-v2-layout: The composer on Home", async ({ page }) => {
    await stubAiStatus(page, "own");
    await page.goto("/");
    await expect(home(page)).toBeVisible();

    const region = homeRegion(page);
    await region
      .getByRole("textbox", { name: "Ask the assistant" })
      .fill("What is a PDA?");
    await region.getByRole("button", { name: "Send" }).click();

    // No hosted model, so the question waits in the panel's composer under
    // the off row instead of being sent
    await expect(page.getByRole("dialog", { name: "Assistant" })).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Message the assistant" })
    ).toHaveValue("What is a PDA?");
  });

  test("client-v2-layout: Home says what a send needs", async ({ page }) => {
    // A deployment with a hosted model, to a signed-out user
    await stubAiStatus(page, "m");
    await stubSignedOut(page);
    await page.goto("/");
    await expect(home(page)).toBeVisible();

    const region = homeRegion(page);
    await expect(
      region.getByText("Add an API key to ask an AI model")
    ).toBeVisible();
    await expect(
      region.getByRole("textbox", { name: "Ask the assistant" })
    ).toBeEditable();

    // A deployment with no hosted model: the newer route answers first
    await stubAiStatus(page, "own");
    await page.reload();
    await expect(
      region.getByText("Add an API key to ask an AI model")
    ).toBeVisible();
  });

  test("client-v2-layout: Opening a tile", async ({ page }) => {
    const lines = linesOn(page);
    await page.goto("/");
    await expect(home(page)).toBeVisible();

    await homeRegion(page)
      .getByRole("button", { name: "Open a program" })
      .click();

    await expect
      .poll(() => lineOf(lines, "home_tile_opened"))
      .toContain("tile: programs");
  });
});

/** The navigation's Home item, apart from Home's own region of that name */
const navHome = (page: Page) =>
  page
    .locator('[data-slot="sidebar"]')
    // Exact: the logo is "Go to Home", in the same sidebar
    .getByRole("button", { name: "Home", exact: true });

/** Focus the editor without a click, which would move its cursor */
const focusEditor = (page: Page) =>
  page.locator(".monaco-editor textarea.inputarea").focus();

const firstLine = (page: Page) =>
  page.locator(".monaco-editor .view-line").first();

test.describe("from an open project", () => {
  test.use({ viewport: DESK });

  test("client-v2-layout: Home from an open project and back", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await startProject(page, "alpha");
    await expect(firstLine(page)).not.toBeEmpty(LONG);
    await focusEditor(page);
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("// kept ");
    await expect(firstLine(page)).toContainText("// kept");
    // The console open too: Home takes its node off the page, which its
    // terminal must not try to fit
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error" && m.text().includes("logger:global")) {
        errors.push(m.text());
      }
    });
    await page.locator(".monaco-editor textarea.inputarea").blur();
    await page.keyboard.press("ControlOrMeta+j");
    await expect(page.locator(".xterm").first()).toBeVisible();

    await navHome(page).click();
    await expect(home(page)).toBeVisible();
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.locator("[data-new-project]")).toHaveCount(0);

    // Past the terminal's resize throttle (200 ms)
    await page.waitForTimeout(500);
    expect(errors).toEqual([]);

    await projectRow(page, "alpha").click();
    await expect(home(page)).toBeHidden();
    await expect(page).toHaveURL(/\/$/);
    await expect(firstLine(page)).toContainText("// kept");
    // The cursor is where the typing left it
    await focusEditor(page);
    await page.keyboard.type("+");
    await expect(firstLine(page)).toContainText("// kept +");
    // And the history is the editor's own: undo takes the typing back
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(firstLine(page)).not.toContainText("// kept");
  });

  test("client-v2-layout: Home after the last project is deleted", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await startProject(page, "alpha");
    await expect(page.locator("#tabs")).toContainText("lib.rs", LONG);

    const menu = await projectMenu(page, "alpha");
    await menu.getByRole("menuitem", { name: "Delete alpha" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Delete project" })
      .click();

    await expect(home(page)).toBeVisible(LONG);
    await expect(page.locator("[data-new-project]")).toHaveCount(0);
    await expect(page.locator(".monaco-editor")).toHaveCount(0);

    await startProject(page, "beta");
    await expect(
      page.locator(".monaco-editor .view-lines").first()
    ).not.toBeEmpty(LONG);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE });

  test("client-v2-layout: Home on a phone", async ({ page }) => {
    await page.goto("/");
    await expect(home(page)).toBeVisible();

    const bar = page
      .getByRole("region", { name: "Work" })
      .getByTestId("phone-bar");
    await expect(bar).toContainText("Home");

    const region = homeRegion(page);
    await expect(
      region.getByRole("button", { name: /New Anchor project/ })
    ).toBeVisible();
    await expect(
      region.getByRole("button", { name: /^Follow the .* tutorial$/ })
    ).toBeVisible();
    await expect(
      region.getByRole("button", { name: "Browse tutorials" })
    ).toBeVisible();
    await expect(
      region.getByRole("textbox", { name: "Ask the assistant" })
    ).toBeVisible();

    await region.getByRole("button", { name: /New Anchor project/ }).click();

    await expect(page.getByTestId("phone-pager")).toBeVisible();
    // The Anchor starter's default file, open in the code view's editor
    await expect(
      page.getByRole("button", { name: "Files, lib.rs open" })
    ).toBeVisible();
    await expect(page.locator(".monaco-editor").first()).toBeVisible();
    await expect(home(page)).toBeHidden();
  });

  test("client-v2-layout: Home from an open project on a phone", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/");
    await homeRegion(page)
      .getByRole("button", { name: /New Anchor project/ })
      .click();
    await expect(firstLine(page)).not.toBeEmpty(LONG);
    await focusEditor(page);
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("// kept ");

    const work = page.getByRole("region", { name: "Work" });
    await openPhoneMenu(page);
    await page
      .getByRole("region", { name: "Navigation" })
      .getByRole("button", { name: "Home", exact: true })
      .click();
    // The menu gives way to Home on the work page
    await expect(home(page)).toBeInViewport();
    await expect(work.getByTestId("phone-bar")).toContainText("Home");
    await waitForPhonePage(page, "Work");

    await homeRegion(page)
      .getByRole("button", { name: /^Continue / })
      .click();
    await expect(home(page)).toBeHidden();
    await expect(firstLine(page)).toContainText("// kept");
  });
});
