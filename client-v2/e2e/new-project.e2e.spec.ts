import type { Page } from "@playwright/test";

import {
  currentProject,
  expect,
  home,
  LONG,
  newProjectDialog,
  newProjectPage,
  openNewProjectDialog,
  openNewProjectPage,
  PROGRAM,
  seedWorkspace,
  stubPrograms,
  test,
} from "./fixtures";
import { lineOf, linesOn, linesRead } from "./telemetry";
import { DOCK_DESK, PHONE } from "./viewports";

// These tests drive the project tree as its docked column, which needs a code
// area of 1100 px or more; the default window is too narrow and shows the
// dropdown instead
test.use({ viewport: DOCK_DESK });

/** One of the two lists, by its name (its count follows the name) */
const list = (page: Page, name: "Tutorials" | "Programs") =>
  newProjectPage(page).getByRole("radio", { name: new RegExp(`^${name}`) });

/** A radio of the dialog's "Start" list, by its exact name */
const start = (page: Page, name: string) =>
  newProjectDialog(page).getByRole("radio", { name, exact: true });

test("client-v2-layout: Opening from the navigation", async ({
  seededPage: page,
}) => {
  const lines = linesOn(page);
  await openNewProjectDialog(page);

  await expect(newProjectDialog(page)).toBeVisible();
  // A dialog over the work: no page opens behind it
  await expect(newProjectPage(page)).toHaveCount(0);
  await expect
    .poll(() => lineOf(lines, "new_project_dialog_opened"))
    .toContain("nav");
});

test("client-v2-layout: The three starts", async ({ seededPage: page }) => {
  await openNewProjectDialog(page);

  const group = newProjectDialog(page).getByRole("radiogroup", {
    name: "Start",
  });
  await expect(group.getByRole("radio")).toHaveCount(3);
  for (const [i, name] of ["Anchor", "Native", "TypeScript client"].entries()) {
    await expect(group.getByRole("radio").nth(i)).toHaveAccessibleName(name);
  }
  await expect(start(page, "Anchor")).toHaveAttribute("aria-checked", "true");
  await expect(
    newProjectDialog(page).getByRole("button", {
      name: "Create Anchor project",
    })
  ).toBeVisible();
});

test("client-v2-layout: Anchor's one version", async ({ seededPage: page }) => {
  await openNewProjectDialog(page);

  await expect(newProjectDialog(page).getByText("Anchor 1.1.2")).toBeVisible();
  await expect(
    newProjectDialog(page).getByRole("combobox", { name: "Version" })
  ).toHaveCount(0);
});

test("client-v2-layout: Creating a Native project", async ({
  seededPage: page,
}) => {
  await openNewProjectDialog(page);
  await start(page, "Native").click();
  await newProjectDialog(page)
    .getByRole("button", { name: "Create Native project" })
    .click();

  await expect(newProjectDialog(page)).toBeHidden(LONG);
  await expect(currentProject(page)).toHaveText("native-project", LONG);
});

test("client-v2-layout: Creating a TypeScript client", async ({
  seededPage: page,
}) => {
  await openNewProjectDialog(page);
  await start(page, "TypeScript client").click();
  await newProjectDialog(page)
    .getByRole("button", { name: "Create TypeScript client project" })
    .click();

  await expect(newProjectDialog(page)).toBeHidden(LONG);
  await expect(currentProject(page)).toHaveText(
    "typescript-client-project",
    LONG
  );
  await expect(
    page.getByText("Client project", { exact: true }).first()
  ).toBeVisible(LONG);
});

test("client-v2-layout: Following a tutorial", async ({ seededPage: page }) => {
  await openNewProjectDialog(page);
  await newProjectDialog(page)
    .getByRole("button", { name: /^Follow a tutorial/ })
    .click();

  await expect(newProjectDialog(page)).toBeHidden();
  await expect(page).toHaveURL(/\/tutorials\/?$/);
  await expect(
    page.getByRole("searchbox", { name: "Search tutorials" })
  ).toBeVisible();
});

test("client-v2-layout: Closing without a project", async ({
  seededPage: page,
}) => {
  await openNewProjectDialog(page);
  await page.keyboard.press("Escape");

  await expect(newProjectDialog(page)).toBeHidden();
  await expect(currentProject(page)).toHaveText("e2e-project");
});

test("client-v2-layout: The /new page", async ({ seededPage: page }) => {
  await openNewProjectPage(page);

  const shown = newProjectPage(page);
  await expect(
    shown.getByRole("button", { name: "New project", exact: true })
  ).toBeVisible();
  await expect(shown.getByLabel("Import from GitHub")).toBeVisible();
  await expect(list(page, "Tutorials")).toBeVisible();
  await expect(list(page, "Programs")).toBeVisible();
  await expect(
    shown.getByRole("radiogroup", { name: "Framework" })
  ).toHaveCount(0);

  await shown.getByRole("button", { name: "New project", exact: true }).click();
  await expect(newProjectDialog(page)).toBeVisible();
});

test("client-v2-layout: New project lists only the ready tutorials", async ({
  seededPage: page,
}) => {
  await openNewProjectPage(page);

  await expect(list(page, "Tutorials")).toHaveText("Tutorials3");
  for (const name of ["Hello Anchor", "Lumberjack", "Zero Copy"]) {
    await expect(
      newProjectPage(page).getByRole("button", { name: `Open ${name}` })
    ).toBeVisible();
  }
  await expect(
    newProjectPage(page).getByRole("button", { name: "Open Hello Solana" })
  ).toHaveCount(0);
});

test("client-v2-layout: Opening a program from New project", async ({
  page,
}) => {
  await stubPrograms(page);
  await seedWorkspace(page);
  await openNewProjectPage(page);

  await list(page, "Programs").click();
  await expect(list(page, "Programs")).toHaveText("Programs1");
  await newProjectPage(page)
    .getByRole("button", { name: `Open ${PROGRAM.name}` })
    .click();

  await expect(newProjectPage(page)).toBeHidden(LONG);
  await expect(page.locator("#root-dir")).toContainText("lib.rs", LONG);
});

test("client-v2-layout: Switching lists is measured", async ({
  seededPage: page,
}) => {
  const lines = linesOn(page);
  await openNewProjectPage(page);

  await list(page, "Programs").click();
  await list(page, "Tutorials").click();

  await linesRead(lines);
  const switched = lines.filter((l) =>
    l.startsWith("[telemetry:event] catalog_tab_switched ")
  );
  expect(switched).toHaveLength(2);
  expect(switched[0]).toContain("programs");
  expect(switched[1]).toContain("tutorials");
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE });

  // `seededPage` makes its project through the desktop Home's tile, which a
  // phone does not draw; New project needs no project open
  test("the New project dialog fills a phone's screen", async ({ page }) => {
    await page.goto("/");
    await expect(home(page)).toBeVisible(LONG);
    await openNewProjectPage(page);
    await newProjectPage(page)
      .getByRole("button", { name: "New project", exact: true })
      .click();

    // Polled: the dialog grows into place as it opens
    await expect
      .poll(() => newProjectDialog(page).boundingBox())
      .toMatchObject({ x: 0, y: 0, width: PHONE.width, height: PHONE.height });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(PHONE.width);
  });

  test("client-v2-layout: New project on a phone is a page", async ({
    page,
  }) => {
    await openNewProjectPage(page);

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(PHONE.width);
    // Nothing inside the page runs off its side either, on either list
    const fits = () =>
      newProjectPage(page).evaluate((d) =>
        [d]
          .concat(Array.from(d.querySelectorAll("*")))
          .every(
            (el) => el.scrollWidth <= el.clientWidth + 1 || el.clientWidth === 0
          )
      );
    expect(await fits()).toBe(true);

    const cards = newProjectPage(page).locator('[data-slot="action-card"]');
    await expect(cards.first()).toBeVisible();
    // A tutorial's card keeps its one button, drawn as the corner square
    await expect(cards.first().locator("[data-card-corner]")).toBeVisible();

    await list(page, "Programs").click();
    await expect(cards.first()).toBeVisible();
    expect(await fits()).toBe(true);
  });
});

test("client-v2-layout: New project by link", async ({ page }) => {
  const lines = linesOn(page);
  await page.goto("/new");

  await expect(newProjectPage(page)).toBeVisible(LONG);
  // The page keeps its own path while it shows, as `/tutorials` does
  await expect(page).toHaveURL(/\/new\/?$/);
  await expect
    .poll(() => lineOf(lines, "catalog_shown"))
    .toContain("via: link");

  // Home in the navigation is the way back
  await page
    .locator('[data-slot="sidebar"]')
    // Exact: the logo is "Go to Home", in the same sidebar
    .getByRole("button", { name: "Home", exact: true })
    .click();
  await expect(newProjectPage(page)).toBeHidden();
  await expect(home(page)).toBeVisible();
  await expect(page).toHaveURL(/\/home$/);
});
