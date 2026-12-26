import type { Locator, Page } from "@playwright/test";

import { ANCHOR_VERSION } from "../src/shared/config/build-server";
import {
  DESK,
  DOCK_DESK,
  KEYBOARD_OPEN,
  PHONE,
  SHORT_DESK,
  SHORT_PHONE,
  ZOOMED_VIEW,
} from "../src/test-utils/fixtures/viewports";
import { requireFor } from "../src/test-utils/require-for";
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

// These tests drive the project tree as its docked column, which needs a code
// area of 1100 px or more; the default window is too narrow and shows the
// dropdown instead
test.use({ viewport: DOCK_DESK });

/** One of the two lists' tabs, by its name */
const list = (page: Page, name: "Tutorials" | "Programs") =>
  newProjectPage(page).getByRole("tab", { name });

/** A radio of the dialog's "Start" list, by its exact name */
const start = (page: Page, name: string) =>
  newProjectDialog(page).getByRole("radio", { name, exact: true });

test("client-v2-layout: Opening from the navigation", async ({
  seededPage: page,
}) => {
  const lines = linesOn(page);
  // The navigation shows the page; the page's own button opens the dialog
  await openNewProjectDialog(page);

  await expect(newProjectDialog(page)).toBeVisible();
  await expect
    .poll(() => lineOf(lines, "new_project_dialog_opened"))
    .toContain("new_page");
});

test("client-v2-layout: New project from the navigation", async ({
  seededPage: page,
}) => {
  const lines = linesOn(page);
  const item = page
    .locator('[data-slot="sidebar"]')
    .getByRole("button", { name: "New project" });
  await item.click();

  await expect(newProjectPage(page)).toBeVisible(LONG);
  await expect(item).toHaveAttribute("aria-current", "page");
  await expect(newProjectDialog(page)).toHaveCount(0);
  await expect.poll(() => lineOf(lines, "catalog_shown")).toContain("via: nav");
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

  await expect(
    newProjectDialog(page).getByText(`Anchor ${ANCHOR_VERSION}`)
  ).toBeVisible();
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

test("client-v2-layout: The message moves nothing", async ({
  seededPage: page,
}) => {
  await openNewProjectDialog(page);
  const dialog = newProjectDialog(page);
  // The opening zoom scales the box until it ends
  await dialog.evaluate((el) =>
    Promise.all(el.getAnimations().map((a) => a.finished))
  );
  const before = await dialog.boundingBox();

  await dialog
    .getByRole("textbox", { name: "Project name" })
    .fill("my.project");
  await dialog.getByRole("button", { name: "Create Anchor project" }).click();

  await expect(dialog.getByRole("alert")).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(before);
});

test("client-v2-layout: The dialog fits a short window", async ({
  seededPage: page,
}) => {
  await page.setViewportSize(SHORT_DESK);
  await openNewProjectDialog(page);
  const dialog = newProjectDialog(page);
  // The opening zoom scales the box until it ends
  await dialog.evaluate((el) =>
    Promise.all(el.getAnimations().map((a) => a.finished))
  );

  const create = dialog.getByRole("button", { name: "Create Anchor project" });
  for (const part of [
    dialog.getByRole("heading", { name: "New project" }),
    dialog.getByRole("button", { name: "Close" }),
    create,
  ]) {
    const box = await part.boundingBox();
    if (!box) throw new Error(`${part} is hidden`);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(SHORT_DESK.height);
  }
  // A trial click fails when another element covers Create
  await create.click({ trial: true });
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

test("client-v2-layout: Starting an Anchor project from New project", async ({
  seededPage: page,
}) => {
  await openNewProjectPage(page);
  await newProjectPage(page)
    .getByRole("button", { name: "New project", exact: true })
    .click();
  await expect(start(page, "Anchor")).toHaveAttribute("aria-checked", "true");
  const dialog = newProjectDialog(page);
  await dialog.getByLabel("Project name").fill("from-scratch");
  await dialog.getByRole("button", { name: "Create Anchor project" }).click();

  await expect(dialog).toBeHidden(LONG);
  await expect(newProjectPage(page)).toBeHidden(LONG);
  await expect(currentProject(page)).toHaveText("from-scratch", LONG);
});

test("client-v2-layout: New project's controls line up", async ({
  seededPage: page,
}) => {
  await page.setViewportSize(DESK);
  await openNewProjectPage(page);

  const shown = newProjectPage(page);
  const button = shown.getByRole("button", {
    name: "New project",
    exact: true,
  });
  // The button's own parent is the Start from scratch row
  const [row, title, newProject, importLabel] = await Promise.all(
    [
      button.locator(".."),
      shown.getByText("Start from scratch", { exact: true }),
      button,
      shown.getByText("Import from GitHub", { exact: true }),
    ].map(async (l) =>
      requireFor("a control's bounding box")(await l.boundingBox())
    )
  );
  await expect(button.locator("..")).toContainText("Start from scratch");
  const leftInset = title.x - row.x;
  const rightInset = row.x + row.width - (newProject.x + newProject.width);
  // At the end: the row's padding is the same on both sides
  expect(Math.abs(rightInset - leftInset)).toBeLessThanOrEqual(1);
  expect(
    Math.abs(newProject.y + newProject.height / 2 - (row.y + row.height / 2))
  ).toBeLessThanOrEqual(1);
  expect(newProject.y + newProject.height).toBeLessThan(importLabel.y);
});

test("client-v2-layout: New project lists only the ready tutorials", async ({
  seededPage: page,
}) => {
  await openNewProjectPage(page);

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

test("client-v2-layout: Opening a program from New project", async ({
  page,
}) => {
  await stubPrograms(page);
  await seedWorkspace(page);
  await openNewProjectPage(page);

  await list(page, "Programs").click();
  await expect(list(page, "Programs")).toHaveAttribute("aria-selected", "true");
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

  /** The part of the screen the user sees, as a `boundingBox` reports it */
  interface Visible {
    x: number;
    y: number;
    width: number;
    height: number;
  }

  // Desktop Chromium has no on-screen keyboard and no focus zoom: a stand-in
  // visual viewport moves as iOS Safari's does while the layout viewport stays
  const openWithStandInViewport = async (page: Page) => {
    await openNewProjectPage(page);
    await page.evaluate(({ width, height }) => {
      const visual = Object.assign(new EventTarget(), {
        width,
        height,
        offsetLeft: 0,
        offsetTop: 0,
      });
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        value: visual,
      });
    }, PHONE);
    await newProjectPage(page)
      .getByRole("button", { name: "New project", exact: true })
      .click();
    const dialog = newProjectDialog(page);
    // Opened before the view moves: Firefox keeps the open animation's last
    // frame when the dialog restyles on the tick it ends (HOO-3246), and a
    // real keyboard opens on a tap, after the dialog has opened
    await expect
      .poll(() => dialog.boundingBox())
      .toEqual({ x: 0, y: 0, width: PHONE.width, height: PHONE.height });
    return dialog;
  };

  const showOnly = (page: Page, visible: Visible) =>
    page.evaluate(({ x, y, width, height }) => {
      const visual = window.visualViewport;
      if (!visual) throw new Error("no stand-in visual viewport");
      Object.assign(visual, { width, height, offsetLeft: x, offsetTop: y });
      visual.dispatchEvent(new Event("resize"));
    }, visible);

  const boxOf = async (locator: Locator) => {
    const box = await locator.boundingBox();
    if (!box) throw new Error(`${locator} is hidden`);
    return box;
  };

  const expectInside = (visible: Visible, box: Visible) => {
    expect(box.x).toBeGreaterThanOrEqual(visible.x);
    expect(box.y).toBeGreaterThanOrEqual(visible.y);
    expect(box.x + box.width).toBeLessThanOrEqual(visible.x + visible.width);
    expect(box.y + box.height).toBeLessThanOrEqual(visible.y + visible.height);
  };

  test("client-v2-layout: Name and Create above the keyboard", async ({
    page,
  }) => {
    const dialog = await openWithStandInViewport(page);
    const field = dialog.getByRole("textbox", { name: "Project name" });
    const create = dialog.getByRole("button", {
      name: "Create Anchor project",
    });
    await field.focus();
    const visible = {
      x: 0,
      y: 120,
      width: KEYBOARD_OPEN.width,
      height: KEYBOARD_OPEN.height,
    };
    await showOnly(page, visible);

    await expect.poll(() => dialog.boundingBox()).toEqual(visible);
    const fieldBox = await boxOf(field);
    const createBox = await boxOf(create);
    expectInside(visible, fieldBox);
    expectInside(visible, createBox);
    const fieldBottom = fieldBox.y + fieldBox.height;
    // Directly under: only the message's line and the gaps lie between
    expect(createBox.y).toBeGreaterThan(fieldBottom);
    expect(createBox.y - fieldBottom).toBeLessThan(createBox.height);
  });

  test("client-v2-layout: Name and Create in a zoomed view", async ({
    page,
  }) => {
    const dialog = await openWithStandInViewport(page);
    const field = dialog.getByRole("textbox", { name: "Project name" });
    await field.focus();
    const visible = ZOOMED_VIEW;
    await showOnly(page, visible);

    await expect.poll(() => dialog.boundingBox()).toEqual(visible);
    expectInside(visible, await boxOf(field));
    expectInside(
      visible,
      await boxOf(dialog.getByRole("button", { name: "Create Anchor project" }))
    );
  });

  test("client-v2-layout: The starts scroll above Name and Create", async ({
    page,
  }) => {
    const dialog = await openWithStandInViewport(page);
    const visible = {
      x: 0,
      y: 0,
      width: SHORT_PHONE.width,
      height: SHORT_PHONE.height,
    };
    await showOnly(page, visible);
    await expect.poll(() => dialog.boundingBox()).toEqual(visible);

    const tutorial = dialog.getByRole("button", { name: /^Follow a tutorial/ });
    await tutorial.scrollIntoViewIfNeeded();
    await expect(tutorial).toBeInViewport();
    const anchor = start(page, "Anchor");
    await anchor.scrollIntoViewIfNeeded();
    // In view through every clipping ancestor, so a list squeezed to no height fails
    await expect(anchor).toBeInViewport({ ratio: 1 });
    expectInside(
      visible,
      await boxOf(dialog.getByRole("textbox", { name: "Project name" }))
    );
    expectInside(
      visible,
      await boxOf(dialog.getByRole("button", { name: "Create Anchor project" }))
    );
  });

  test("client-v2-layout: New project on a phone is a page", async ({
    page,
  }) => {
    await openNewProjectPage(page);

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
