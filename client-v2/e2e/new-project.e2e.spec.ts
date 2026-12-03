import type { Page } from "@playwright/test";

import { requireFor } from "../src/test-utils/require-for";
import {
  currentProject,
  expect,
  home,
  LONG,
  newProjectPage,
  openGallery,
  PROGRAM,
  seedWorkspace,
  stubPrograms,
  test,
} from "./fixtures";
import { lineOf, linesOn, linesRead } from "./telemetry";
import {
  DESK,
  DOCK_DESK,
  openPhoneMenu,
  PHONE,
  waitForPhonePage,
} from "./viewports";

// These tests drive the project tree as its docked column, which needs a code
// area of 1100 px or more; the default window is too narrow and shows the
// dropdown instead
test.use({ viewport: DOCK_DESK });

/** One of the two lists' tabs, by its name */
const list = (page: Page, name: "Tutorials" | "Programs") =>
  newProjectPage(page).getByRole("tab", { name });

test("client-v2-layout: New project from the navigation", async ({
  seededPage: page,
}) => {
  const lines = linesOn(page);
  await openGallery(page);
  await expect(newProjectPage(page)).toBeVisible();
  // A page in the content area, under its own bar, and the item marked
  // current: no dialog
  await expect(
    page.getByRole("dialog", { name: "What do you want to build?" })
  ).toHaveCount(0);
  await expect(
    page
      .locator('[data-slot="sidebar"]')
      .getByRole("button", { name: "New project" })
  ).toHaveAttribute("aria-current", "page");
  await expect
    .poll(() => lineOf(lines, "catalog_shown"))
    .toContain("new-project");
});

test("client-v2-layout: New project lists only the ready tutorials", async ({
  seededPage: page,
}) => {
  await openGallery(page);
  await expect(newProjectPage(page)).toBeVisible();

  await expect(list(page, "Tutorials")).toHaveAttribute(
    "aria-selected",
    "true"
  );
  const cards = newProjectPage(page).getByRole("button", {
    name: /^(Open|Continue) /,
  });
  await expect(cards).toHaveCount(3);
  for (const name of ["Hello Anchor", "Lumberjack", "Zero Copy"]) {
    await expect(
      newProjectPage(page).getByRole("button", { name: `Open ${name}` })
    ).toBeVisible();
  }
  await expect(
    newProjectPage(page).getByRole("button", { name: "Open Hello Solana" })
  ).toHaveCount(0);
});

test("client-v2-layout: Starting an Anchor project from New project", async ({
  seededPage: page,
}) => {
  await openGallery(page);
  await expect(newProjectPage(page)).toBeVisible();
  await expect(
    newProjectPage(page).getByRole("radio", { name: /Anchor/ })
  ).toHaveAttribute("aria-checked", "true");

  await newProjectPage(page).getByLabel("Project name").fill("from-scratch");
  await newProjectPage(page)
    .getByRole("button", { name: /^Start/ })
    .click();

  await expect(newProjectPage(page)).toBeHidden(LONG);
  await expect(currentProject(page)).toHaveText("from-scratch", LONG);
});

test("client-v2-layout: New project's controls line up", async ({
  seededPage: page,
}) => {
  await page.setViewportSize(DESK);
  await openGallery(page);
  await expect(newProjectPage(page)).toBeVisible();

  const boxes = await Promise.all(
    [
      newProjectPage(page).getByRole("radiogroup").first(),
      newProjectPage(page).getByLabel("Project name"),
      newProjectPage(page).getByRole("button", { name: /^Start/ }),
    ].map(async (l) =>
      requireFor("a control's bounding box")(await l.boundingBox())
    )
  );
  const [, field, startBox] = boxes;
  // The picker is taller than the field, by design: each segment has a name
  // and a subtitle. The three share their edges, and the name field and Start
  // are one height
  expect(new Set(boxes.map((b) => Math.round(b.x))).size).toBe(1);
  expect(new Set(boxes.map((b) => Math.round(b.x + b.width))).size).toBe(1);
  expect(Math.round(field.height)).toBe(Math.round(startBox.height));
  // Framework, the name and Start are a row each, in that order, Start across
  // the form's width
  const middles = boxes.map((b) => Math.round(b.y + b.height / 2));
  const [framework, name, start] = middles;
  expect(framework).toBeLessThan(name);
  expect(name).toBeLessThan(start);
});

test("client-v2-layout: Opening a program from New project", async ({
  page,
}) => {
  await stubPrograms(page);
  await seedWorkspace(page);
  await openGallery(page);

  await list(page, "Programs").click();
  await expect(list(page, "Programs")).toHaveAttribute("aria-selected", "true");
  await newProjectPage(page)
    .getByRole("button", { name: `Open ${PROGRAM.name}` })
    .click();

  await expect(newProjectPage(page)).toBeHidden(LONG);
  await expect(page.locator("#root-dir")).toContainText("lib.rs", LONG);
});

test("client-v2-layout: Starting a project is measured", async ({
  seededPage: page,
}) => {
  const lines = linesOn(page);
  await openGallery(page);

  await list(page, "Programs").click();
  await list(page, "Tutorials").click();
  await newProjectPage(page)
    .getByRole("radio", { name: /Native/ })
    .click();
  await newProjectPage(page).getByLabel("Project name").fill("measured");
  await newProjectPage(page)
    .getByRole("button", { name: /^Start/ })
    .click();
  await expect(newProjectPage(page)).toBeHidden(LONG);

  await linesRead(lines);
  const switched = lines.filter((l) =>
    l.startsWith("[telemetry:event] catalog_tab_switched ")
  );
  expect(switched).toHaveLength(2);
  expect(switched[0]).toContain("programs");
  expect(switched[1]).toContain("tutorials");
  await expect
    .poll(() => lineOf(lines, "new_project_started"))
    .toContain("Native");
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE });

  // `seededPage` makes its project through the desktop Home's tile, which a
  // phone does not draw; New project needs no project open
  test("client-v2-layout: New project on a phone is a page", async ({
    page,
    browserName,
  }) => {
    test.fixme(
      browserName === "firefox",
      "On Firefox the Seahorse framework button's label is 3 px wider than the button (scrollWidth 106 > clientWidth 103), until HOO-2717 removes Seahorse from New project"
    );
    await page.goto("/");
    await expect(home(page)).toBeVisible(LONG);
    await openPhoneMenu(page);
    await page
      .getByRole("region", { name: "Navigation" })
      .getByRole("button", { name: "New project" })
      .click();
    await waitForPhonePage(page, "Work");

    await expect(newProjectPage(page)).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Work" })
        .getByRole("heading", { name: "New project", level: 1 })
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(PHONE.width);
    // Nothing inside the page runs off its side either, on either list: every
    // element's box stays inside the window (a description cut short with an
    // ellipsis is by design, and its box is still inside)
    const fits = () =>
      newProjectPage(page).evaluate(
        (d, width) =>
          [d]
            .concat(Array.from(d.querySelectorAll<HTMLElement>("*")))
            .every((el) => {
              const { left, right } = el.getBoundingClientRect();
              return left >= -1 && right <= width + 1;
            }),
        PHONE.width
      );
    expect(await fits()).toBe(true);

    const rows = newProjectPage(page)
      .getByRole("list", { name: "Tutorials" })
      .getByRole("listitem");
    await expect(rows.first()).toBeVisible();
    // A tutorial's row keeps its one button
    await expect(
      rows.first().getByRole("button", { name: /^Open / })
    ).toBeVisible();

    await list(page, "Programs").click();
    await expect(
      newProjectPage(page)
        .getByRole("list", { name: "Programs" })
        .getByRole("listitem")
        .first()
    ).toBeVisible();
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
