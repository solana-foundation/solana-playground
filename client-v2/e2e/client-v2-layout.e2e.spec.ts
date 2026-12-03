import type { Page } from "@playwright/test";

import { Endpoint } from "../src/entities/cluster/model/endpoint";
import { requireFor } from "../src/test-utils/require-for";
import {
  consoleTrigger,
  currentProject,
  editorTookFocus,
  expect,
  filesDropdown,
  filesToggle,
  HELP_TAIL,
  home,
  json,
  leaveEditor,
  newProjectPage,
  projectRow,
  reloadAndBoot,
  runInTerminal,
  seedWorkspace,
  stubSignedIn,
  test,
} from "./fixtures";
import { lineOf, linesOn, linesRead } from "./telemetry";
import {
  DESK,
  DOCK_DESK,
  openPhoneMenu,
  openPhonePreview,
  PHONE,
  TABLET,
  waitForPhonePage,
  WIDE_DESK,
} from "./viewports";

// These tests drive the project tree as its docked column, which needs a code
// area of 1100 px or more; the default window is too narrow and shows the
// dropdown instead
test.use({ viewport: DOCK_DESK });

/**
 * The one event line with this name: waits for it, then a moment more, so a
 * second copy sent by the same gesture (a key, then the drag it causes) fails
 * the test instead of passing unread
 */
const onlyLineOf = async (page: Page, lines: string[], name: string) => {
  await expect.poll(() => lineOf(lines, name)).toBeTruthy();
  await page.waitForTimeout(300);
  await linesRead(lines);
  const all = lines.filter((line) =>
    line.startsWith(`[telemetry:event] ${name} `)
  );
  expect(all).toHaveLength(1);
  return all[0];
};

const assistantPanel = (page: Page) => page.locator("#assistant[data-panel]");
const consoleHandle = (page: Page) => consoleTrigger(page);
// A separator controls the panel before it: the assistant's is right of it
const assistantHandle = (page: Page) =>
  page.locator('[data-slot="resizable-handle"][aria-controls="assistant"]');

const consolePanel = (page: Page) => page.locator("#console[data-panel]");
const filesPanel = (page: Page) => page.locator("#files[data-panel]");
const stagePanel = (page: Page) => page.locator("#stage[data-panel]");
/** The stock Sidebar's column, which holds the navigation */
const navColumn = (page: Page) =>
  page.locator('[data-slot="sidebar-container"]');
const nav = (page: Page) => page.locator('[data-slot="sidebar"]');
/** The footer's account row, or the rail's "Account", whatever the session */
const account = (page: Page) =>
  nav(page)
    .locator('[data-slot="sidebar-footer"]')
    .getByRole("button", { name: /^Account/ });
// The separator that resizes the console is the one controlling the stage
const consoleSeparator = (page: Page) =>
  page.locator('[data-slot="resizable-handle"][aria-controls="stage"]');

const widthOf = (page: Page) =>
  assistantPanel(page).evaluate((el) => el.getBoundingClientRect().width);
const heightOf = (page: Page) =>
  consolePanel(page).evaluate((el) => el.getBoundingClientRect().height);

/** Drags a separator by (dx, dy) from its centre */
const drag = async (
  page: Page,
  separator: ReturnType<typeof assistantHandle>,
  dx: number,
  dy: number
) => {
  const box = requireFor("the bounding box of separator")(
    await separator.boundingBox()
  );
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
};

/**
 * A project open at 1280, then the window at `size`. The editor focuses itself
 * when it opens the first file; that is waited for before the resize, so it
 * cannot land later, over a page the test opened. The resize keeps the same
 * editor (it is not mounted again): below 768 px moving it into the pager
 * drops that focus to the document, and nothing takes it back; at a wider
 * width it keeps it.
 */
const seedThenResize = async (
  page: Page,
  size: { width: number; height: number }
) => {
  await page.setViewportSize(DESK);
  await seedWorkspace(page);
  await editorTookFocus(page);
  await page.setViewportSize(size);
};

test("client-v2-layout: A resized assistant and an open console", async ({
  seededPage: page,
}) => {
  const before = await widthOf(page);
  const box = requireFor("the bounding box of assistantHandle")(
    await assistantHandle(page).boundingBox()
  );
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const widened = await widthOf(page);
  expect(widened).toBeGreaterThan(before + 80);

  await consoleHandle(page).click();
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "true");
  const shorter = await heightOf(page);
  await drag(page, consoleSeparator(page), 0, -100);
  const taller = await heightOf(page);
  expect(taller).toBeGreaterThan(shorter + 60);

  await page.reload();
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(async () => Math.abs((await widthOf(page)) - widened))
    .toBeLessThan(4);
  await expect
    .poll(async () => Math.abs((await heightOf(page)) - taller))
    .toBeLessThan(4);
});

test("a dragged assistant folded by its button stays folded after a reload", async ({
  seededPage: page,
}) => {
  await drag(page, assistantHandle(page), 120, 0);
  await page.getByRole("button", { name: "Collapse assistant" }).click();
  await expect.poll(() => widthOf(page)).toBeLessThan(40);

  await page.reload();
  await expect(
    page.getByRole("button", { name: "Expand assistant" })
  ).toBeVisible();
  await expect.poll(() => widthOf(page)).toBeLessThan(40);

  await page.getByRole("button", { name: "Expand assistant" }).click();
  await expect.poll(() => widthOf(page)).toBeGreaterThan(270);
});

test("a dragged console folded by its handle stays folded after a reload", async ({
  seededPage: page,
}) => {
  await consoleHandle(page).click();
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "true");
  await drag(page, consoleSeparator(page), 0, -100);
  await consoleHandle(page).click();
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => heightOf(page)).toBeLessThan(40);

  await page.reload();
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => heightOf(page)).toBeLessThan(40);

  await consoleHandle(page).click();
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => heightOf(page)).toBeGreaterThan(110);
});

const savedLayout = (page: Page) =>
  page.evaluate(() => localStorage.getItem("layout"));

test("a visit that moves nothing leaves the saved layout alone", async ({
  seededPage: page,
}) => {
  // A layout this version reads and uses, with sizes the panels' own mount
  // would report differently, so a write on mount would change the string
  const saved = JSON.stringify({
    v: 2,
    open: { nav: true, files: true, assistant: true, console: true },
    h: { assistant: 34, work: 66 },
    w: { files: 30, center: 70 },
    vert: { stage: 61, console: 39 },
  });
  await page.evaluate((value) => localStorage.setItem("layout", value), saved);
  await page.reload();
  await expect(assistantPanel(page)).toBeVisible();
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "true");
  await page.waitForTimeout(300);
  expect(await savedLayout(page)).toBe(saved);
});

test("a window resize does not pin the panels' sizes", async ({
  seededPage: page,
}) => {
  await page.setViewportSize(WIDE_DESK);
  await page.reload();
  await expect(assistantPanel(page)).toBeVisible();
  // The suite's profile holds open flags and no sizes (`playwright.config`)
  const before = await savedLayout(page);
  expect(JSON.parse(before ?? "{}")).not.toHaveProperty("h");

  await page.setViewportSize({ width: 1920, height: 900 });
  await expect.poll(() => widthOf(page)).toBeGreaterThan(300);
  await page.setViewportSize(WIDE_DESK);
  await page.waitForTimeout(300);
  expect(await savedLayout(page)).toBe(before);
});

test("a restored width the library would fold opens the assistant, and changes nothing", async ({
  seededPage: page,
}) => {
  // 10% of a 1440 px window's group is below the assistant's fold point, so
  // the library mounts it folded; the saved flag says open, and decides
  const lines = linesOn(page);
  const saved = JSON.stringify({
    v: 2,
    open: { nav: true, files: true, assistant: true, console: false },
    h: { assistant: 10, work: 90 },
  });
  await page.setViewportSize(WIDE_DESK);
  await page.evaluate((value) => localStorage.setItem("layout", value), saved);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Collapse assistant" })
  ).toBeVisible();
  await expect.poll(() => widthOf(page)).toBeGreaterThan(270);
  await page.waitForTimeout(300);
  await linesRead(lines);
  expect(lineOf(lines, "layout_panel_toggled")).toBeUndefined();
  expect(await savedLayout(page)).toBe(saved);
});

test("the assistant keeps its width when the window widens", async ({
  seededPage: page,
}) => {
  // Measured where the page was seeded, before the window moves
  await expect(assistantPanel(page)).toBeVisible();
  const before = await widthOf(page);
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect
    .poll(async () => Math.abs((await widthOf(page)) - before))
    .toBeLessThan(2);
});

test("Widen sizes the assistant to its maximum for the visit, and saves nothing", async ({
  seededPage: page,
}) => {
  await expect(assistantPanel(page)).toBeVisible();
  const before = await widthOf(page);
  const saved = await savedLayout(page);
  await page.getByRole("button", { name: "Widen the assistant" }).click();
  await expect
    .poll(async () => Math.abs((await widthOf(page)) - 560))
    .toBeLessThan(2);
  await page.waitForTimeout(300);
  expect(await savedLayout(page)).toBe(saved);

  await page.getByRole("button", { name: "Narrow the assistant" }).click();
  await expect
    .poll(async () => Math.abs((await widthOf(page)) - before))
    .toBeLessThan(2);

  // Not saved, so a reload opens at the width the assistant had before
  await page.getByRole("button", { name: "Widen the assistant" }).click();
  await expect.poll(() => widthOf(page)).toBeGreaterThan(before + 100);
  await page.reload();
  await expect(assistantPanel(page)).toBeVisible();
  await expect
    .poll(async () => Math.abs((await widthOf(page)) - before))
    .toBeLessThan(2);
});

test("client-v2-layout: An unreadable saved layout", async ({
  seededPage: page,
}) => {
  await page.evaluate(() => localStorage.setItem("layout", "{"));
  await page.reload();
  // A first visit's layout: the tree docked, which this spec's 1920 px
  // window has room for
  await expect(filesPanel(page).locator("#root-dir")).toBeVisible();
  await expect(filesToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".monaco-editor")).toBeVisible();
});

test("client-v2-layout: Folding the console", async ({ seededPage: page }) => {
  await consoleHandle(page).click();
  await runInTerminal(page, "echo-marker");
  await expect(page.locator(".xterm-rows")).toContainText("echo-marker");

  await consoleHandle(page).click();
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".xterm")).toHaveCount(1);

  await consoleHandle(page).click();
  await expect(page.locator(".xterm-rows")).toContainText("echo-marker");
});

// The terminal was a grid item as wide as its own content, so when the stage
// narrowed after it mounted (as it does while the layout settles on load) it
// overhung the console and shrank one scrollbar per throttled fit, 15 fits on
// a load here. On the runner a `help` sent in that window once printed with
// the view left at the top of the buffer (HOO-2370); that xterm step is not
// reproduced, so this guards the overhang, the condition it ran in
test("the terminal never overhangs the console while it opens and runs a command", async ({
  page,
}) => {
  // How far the terminal reaches past the console, every frame from the load
  await page.addInitScript(() => {
    const w = window as unknown as { overhang: number; samples: number };
    w.overhang = 0;
    w.samples = 0;
    const sample = () => {
      const terminal = document.querySelector(".xterm");
      const well = document.querySelector(
        '[data-slot="console-drawer-content"]'
      );
      if (terminal && well) {
        w.samples++;
        w.overhang = Math.max(
          w.overhang,
          terminal.getBoundingClientRect().width -
            well.getBoundingClientRect().width
        );
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await seedWorkspace(page);

  // Typed and sent while the drawer is still opening: no wait for it
  await consoleHandle(page).click();
  await page.getByLabel("Terminal input").first().focus();
  await page.keyboard.type("help");
  await page.keyboard.press("Enter");
  await expect(page.locator(".xterm-rows")).toContainText(HELP_TAIL);

  const { overhang, samples } = await page.evaluate(() => {
    const w = window as unknown as { overhang: number; samples: number };
    return { overhang: w.overhang, samples: w.samples };
  });
  // A renamed selector would measure nothing and pass
  expect(samples).toBeGreaterThan(0);
  expect(overhang).toBeLessThanOrEqual(0);
});

// React's StrictMode runs an effect twice in dev; opening the terminal on
// both runs printed the welcome twice and left `$ $` as the prompt
test("client-v2-layout: The terminal greets once", async ({
  seededPage: page,
}) => {
  // xterm renders only the rows in view, so the console is made tall enough
  // to hold a doubled greeting: a second copy must be on screen to be counted
  await page.setViewportSize({ width: 1280, height: 1200 });
  await consoleHandle(page).click();
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "true");
  await drag(page, consoleSeparator(page), 0, -600);
  const rows = page.locator(".xterm-rows");
  await expect(rows).toContainText("Type help to see commands");
  await expect
    .poll(() =>
      page
        .locator(".xterm-viewport")
        .evaluate((el) => el.scrollHeight - el.clientHeight)
    )
    .toBeLessThanOrEqual(0);

  const lines = await rows.evaluate((el) =>
    Array.from(el.children, (row) =>
      (row.textContent ?? "").replace(/\u00a0/g, " ").trimEnd()
    ).filter((line) => line !== "")
  );
  expect(
    lines.filter((line) => line.includes("Output from Build"))
  ).toHaveLength(1);
  expect(lines.at(-1)).toBe("$");
});

test("client-v2-layout: Folding the project panel", async ({
  seededPage: page,
}) => {
  const files = filesPanel(page);
  await expect(files).toHaveJSProperty("offsetWidth", 240);
  await leaveEditor(page);
  // ⌘E undocks a docked tree: the column is out of the layout and takes no
  // width
  await page.keyboard.press("ControlOrMeta+e");
  await expect(files).toHaveCount(0);
  // Undocked is kept over a reload
  await reloadAndBoot(page);
  await expect(files).toHaveCount(0);
  // "Files" then opens the dropdown, whose pin docks the tree again
  await filesToggle(page).click();
  await expect(filesDropdown(page).locator("#root-dir")).toBeVisible();
  await expect(files).toHaveCount(0);
  await page.getByRole("button", { name: "Dock beside the editor" }).click();
  await expect(files).toHaveJSProperty("offsetWidth", 240);
  await expect(files.locator("#root-dir")).toBeVisible();
  await expect(filesDropdown(page)).toHaveCount(0);
});

test("client-v2-layout: The files column keeps its tree", async ({
  seededPage: page,
}) => {
  // Short enough that the tree, with its folders open, scrolls (the column
  // has no footer since New file moved to the editor head); wide enough to
  // dock it
  await page.setViewportSize({ width: 1920, height: 220 });
  const files = filesPanel(page);
  const body = page.locator("#flow-left-tabpanel");
  const folder = (path: string) =>
    page.locator(`#root-dir .folder[data-path="${path}"]`);

  // The current file, selected before a folder click selects that folder
  const current = await page
    .locator("#root-dir .file.selected")
    .getAttribute("data-path");
  expect(current).toBeTruthy();

  // Every folder the current file does not sit in starts closed
  const closed = page.locator("#root-dir .folder:not(.open)");
  await expect(closed.first()).toBeVisible();
  const opened = await closed.evaluateAll((els) =>
    els.map((el) => el.getAttribute("data-path") ?? "")
  );
  expect(opened.length).toBeGreaterThan(0);
  for (const path of opened) await folder(path).click();
  for (const path of opened) await expect(folder(path)).toHaveClass(/\bopen\b/);

  // Partway, not to the end: the end moves by a scrollbar's height as the
  // tree's widest row comes and goes, and the restore is clamped to it
  const scrolled = await body.evaluate((el) => {
    el.scrollTop = 16;
    return el.scrollTop;
  });
  expect(scrolled).toBe(16);
  /** The folders and the selection as they were, wherever the tree shows */
  const keptTree = async () => {
    for (const path of opened) {
      await expect(folder(path)).toHaveClass(/\bopen\b/);
    }
    await expect(
      page.locator(`#root-dir [data-path="${current}"]`)
    ).toHaveClass(/\bselected\b/);
  };
  // Each undocks the tree, then opens it as the dropdown
  const undockAndOpen = {
    // The folder clicks above took the focus out of the editor, which keeps
    // ⌘E for itself
    "⌘E": async () => {
      await page.keyboard.press("ControlOrMeta+e");
      await expect(files).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+e");
    },
    "the editor head": async () => {
      await filesToggle(page).click();
      await expect(files).toHaveCount(0);
      await filesToggle(page).click();
    },
  };
  for (const [via, toggle] of Object.entries(undockAndOpen)) {
    await test.step(via, async () => {
      await toggle();
      await expect(filesDropdown(page).locator("#root-dir")).toBeVisible();
      await keptTree();
      // Docked again, the column is back where it was scrolled to
      await page
        .getByRole("button", { name: "Dock beside the editor" })
        .click();
      await expect(files.locator("#root-dir")).toBeVisible();
      await keptTree();
      await expect
        .poll(() => body.evaluate((el) => el.scrollTop))
        .toBe(scrolled);
    });
  }
});

test("client-v2-layout: Folding the navigation", async ({
  seededPage: page,
}) => {
  const column = navColumn(page);
  await expect(column).toHaveJSProperty("offsetWidth", 280);
  await page.keyboard.press("ControlOrMeta+b");
  await expect(column).toHaveJSProperty("offsetWidth", 52);
  // A rail of icons: the items stay, the project list and the session footer
  // give way to the cluster's dot and the account
  await expect(
    nav(page).getByRole("button", { name: "Expand navigation" })
  ).toBeVisible();
  for (const item of ["Home", "New project", "Tutorials", "Programs"]) {
    await expect(nav(page).getByRole("button", { name: item })).toBeVisible();
  }
  await expect(nav(page).getByRole("group", { name: "Projects" })).toHaveCount(
    0
  );
  await expect(
    nav(page).getByRole("button", { name: /^Change cluster/ })
  ).toHaveCount(0);
  await expect(
    nav(page).getByRole("button", { name: /^Cluster: / })
  ).toBeVisible();
  await expect(account(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(column).toHaveJSProperty("offsetWidth", 280);
  await expect(
    nav(page).getByRole("button", { name: "Collapse navigation" })
  ).toBeVisible();
});

test("the trimmed logo heads the folded navigation and expands it", async ({
  seededPage: page,
}) => {
  const header = nav(page).locator("[data-sidebar=header]");
  const homeRow = nav(page).getByRole("button", { name: "Home", exact: true });
  await expect(header).toHaveJSProperty("offsetHeight", 40);
  const openTop = await homeRow.evaluate((e) => e.getBoundingClientRect().top);
  await page.keyboard.press("ControlOrMeta+b");
  const expand = nav(page).getByRole("button", { name: "Expand navigation" });
  await expect(expand).toBeVisible();
  // One head height, so the first row does not move as the nav folds
  await expect(header).toHaveJSProperty("offsetHeight", 40);
  expect(await homeRow.evaluate((e) => e.getBoundingClientRect().top)).toBe(
    openTop
  );
  // Pointed at, the mark gives way to the fold glyph
  const opacity = (selector: string) =>
    expand
      .locator(selector)
      .first()
      .evaluate((e) => getComputedStyle(e).opacity);
  // The mark is the button's first svg, the fold glyph its second
  const mark = ":scope > svg:first-child";
  const glyph = ":scope > svg:not(:first-child)";
  await expect.poll(() => opacity(mark)).toBe("1");
  await expand.hover();
  await expect.poll(() => opacity(mark)).toBe("0");
  await expect.poll(() => opacity(glyph)).toBe("1");
  await expand.click();
  await expect(
    nav(page).getByRole("button", { name: "Collapse navigation" })
  ).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE });

  // The seed runs on a desktop-sized page, as the fixture waits on the tree
  // a phone keeps in a closed Sheet; the window is narrowed afterwards
  const seedThenNarrow = async (page: Page) => {
    await seedThenResize(page, PHONE);
    await waitForPhonePage(page, "Work");
  };

  test("the account is a page of its own on a phone", async ({ page }) => {
    await seedThenNarrow(page);
    await openPhoneMenu(page);
    // A tap: the page opens over the row, and the release lands on its foot
    await page.getByRole("button", { name: "Account, signed out" }).click();
    const accountMenu = page.getByRole("menu", { name: "Account" });
    await expect(accountMenu).toBeVisible();
    // Once its opening animation has settled
    await expect
      .poll(() => accountMenu.boundingBox())
      .toEqual({ x: 0, y: 0, width: PHONE.width, height: PHONE.height });
    await expect(
      accountMenu.getByRole("menuitem", { name: "Sign in with GitHub" })
    ).toBeInViewport();
    await accountMenu.getByRole("menuitem", { name: "Close" }).click();
    await expect(accountMenu).toHaveCount(0);
    // The release that opened it was no pick: no sign-in started
    await expect(
      page.getByRole("button", { name: "Account, signed out" })
    ).toBeVisible();
  });

  test("client-v2-layout: A phone", async ({ page }) => {
    await seedThenNarrow(page);
    const lines = page.locator(".monaco-editor .view-lines");
    await expect(lines).toContainText("use anchor_lang");
    // The code is read at arm's length, a step up from the desktop's
    await expect(lines.locator(".view-line").first()).toHaveCSS(
      "font-size",
      "15px"
    );
    await expect(lines.locator(".view-line").first()).toHaveCSS(
      "line-height",
      "23px"
    );
    await page.locator(".monaco-editor textarea.inputarea").focus();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("// phone\n");
    await expect(lines).toContainText("// phone");

    await page.getByRole("button", { name: /^Files, .* open$/ }).click();
    const files = page.getByRole("dialog", { name: "Files" });
    await files.getByRole("button", { name: "client", exact: true }).click();
    await files.getByRole("button", { name: "client.ts" }).click();
    await expect(
      page.getByRole("button", { name: "Files, client.ts open" })
    ).toBeVisible();
    await expect(files).toHaveCount(0);

    await openPhonePreview(page);
    await expect(page.locator("#flow-stage-panel-build")).toBeInViewport();
    await expect(consoleHandle(page)).toBeInViewport();
    await page.getByRole("button", { name: "Back to the code" }).click();
    await expect(page.locator(".monaco-editor")).toBeInViewport();

    await openPhoneMenu(page);
    await page.getByRole("button", { name: "Close the menu" }).click();
    await waitForPhonePage(page, "Work");
    await page.getByRole("button", { name: "Chat", exact: true }).click();
    // The composer is there and takes typing with nothing connected
    const composer = page.getByRole("textbox", {
      name: "Message the assistant",
    });
    await composer.fill("hello");
    await expect(composer).toHaveValue("hello");
  });

  // The page's pager and a sheet, as read under one motion preference
  const motionOf = async (page: Page) => {
    const pager = page.getByTestId("phone-pager");
    const scroll = await pager.evaluate(
      (el) => getComputedStyle(el).scrollBehavior
    );
    await page.getByRole("button", { name: /^Files, .* open$/ }).click();
    const files = page.getByRole("dialog", { name: "Files" });
    await expect(files).toBeVisible();
    // The design system's sheet moves by a transition, not an animation; one
    // the reduced-motion rule shortens to 0.01 ms is none in effect
    const motion = (el: Element) => {
      const style = getComputedStyle(el);
      if (style.animationName !== "none") return style.animationName;
      const longest = Math.max(
        ...style.transitionDuration.split(",").map((d) => parseFloat(d) * 1000)
      );
      return longest > 0.01 ? style.transitionProperty : "none";
    };
    const sheet = await files.evaluate(motion);
    const overlay = await page
      .locator('[data-slot="sheet-overlay"]')
      .evaluate(motion);
    return { scroll, sheet, overlay };
  };

  test("client-v2-layout: Reduced motion on a phone", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await seedThenNarrow(page);
    const lines = linesOn(page);
    // The page change does not animate: the pager jumps, it does not glide,
    // and a sheet and its scrim appear without sliding or fading
    expect(await motionOf(page)).toEqual({
      scroll: "auto",
      sheet: "none",
      overlay: "none",
    });
    // and leave the same way. A 200 ms exit animation would keep them mounted
    // a few frames after the key, so the check is made in the page, not by a
    // retrying assertion that would wait the animation out. Base UI unmounts
    // on the frame after its 0.01 ms transition ends, hence three frames
    const goneAtOnce = await page.evaluate(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      for (let i = 0; i < 3; i++) {
        await new Promise((done) => requestAnimationFrame(done));
      }
      return !document.querySelector(
        '[role="dialog"], [data-slot="sheet-overlay"]'
      );
    });
    expect(goneAtOnce).toBe(true);
    // The jump lands on the page asked for, and its settle is no swipe
    await page.getByRole("button", { name: "Preview the build" }).click();
    await expect(page.locator("#flow-stage-panel-build")).toBeInViewport();
    await page.waitForTimeout(400);
    await linesRead(lines);
    const shown = lines.filter((line) =>
      line.startsWith("[telemetry:event] layout_page_shown ")
    );
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("via: button");
  });

  test("client-v2-layout: Motion on a phone by default", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await seedThenNarrow(page);
    const motion = await motionOf(page);
    expect(motion.scroll).toBe("smooth");
    expect(motion.sheet).not.toBe("none");
    expect(motion.overlay).not.toBe("none");
  });

  test("client-v2-layout: Turning a phone across 768 px", async ({ page }) => {
    await page.setViewportSize(DESK);
    await seedWorkspace(page);
    // The editor focuses itself when it opens the first file; landing after
    // the click below, it would take the typed command away from the terminal
    await expect(
      page.locator(".monaco-editor textarea.inputarea")
    ).toBeFocused();
    if ((await consoleHandle(page).getAttribute("aria-expanded")) !== "true") {
      await consoleHandle(page).click();
    }
    await runInTerminal(page, "help");
    await expect(page.locator(".xterm-rows").first()).toContainText(HELP_TAIL);

    const lines = page.locator(".monaco-editor .view-lines");
    await expect(lines).toContainText("use anchor_lang");
    await page.locator(".monaco-editor textarea.inputarea").focus();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.type("// across\n");
    await expect(lines).toContainText("// across");
    const before = await savedLayout(page);

    // The code is a step up on a phone and Monaco's own size again off one
    const viewLine = lines.locator(".view-line").first();
    const wide = await viewLine.evaluate((el) => getComputedStyle(el).fontSize);
    for (const width of [390, 767, 768, 1024, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(lines).toContainText("// across");
      await expect(viewLine).toHaveCSS(
        "font-size",
        width < 768 ? "15px" : wide
      );
    }
    await expect(page.locator(".xterm-rows").first()).toContainText(HELP_TAIL);
    expect(await savedLayout(page)).toBe(before);
  });

  test("client-v2-layout: Settings on a phone", async ({ page }) => {
    await seedThenNarrow(page);
    await openPhoneMenu(page);
    await page
      .getByRole("region", { name: "Navigation" })
      .getByRole("button", { name: /^Change cluster/ })
      .click();

    const settings = page.getByRole("region", { name: "Settings" });
    const network = settings.getByRole("radiogroup", { name: "Network" });
    await expect(network.getByRole("radio", { checked: true })).toBeFocused();
    // Mainnet's requests are refused, so CI never reaches it
    await page.route(`${Endpoint.MAINNET}/**`, (route) =>
      route.abort("connectionrefused")
    );
    await network.getByRole("radio", { name: "Mainnet" }).click();
    await expect(
      network.getByRole("radio", { name: "Mainnet" })
    ).toHaveAttribute("aria-checked", "true");
    await network.getByRole("radio", { name: "Devnet", exact: true }).click();
    await expect(
      network.getByRole("radio", { name: "Devnet", exact: true })
    ).toHaveAttribute("aria-checked", "true");
  });

  // The cluster row that opened them is on the menu page, inert once Work
  // shows, so focus goes to the control that opens the navigation instead
  test("client-v2-layout: Closing the settings on a phone", async ({
    page,
  }) => {
    await seedThenNarrow(page);
    await openPhoneMenu(page);
    await page
      .getByRole("region", { name: "Navigation" })
      .getByRole("button", { name: /^Change cluster/ })
      .click();
    const settings = page.getByRole("region", { name: "Settings" });
    await expect(settings).toBeVisible();

    await settings.getByRole("button", { name: "Back to app" }).click();

    await expect(
      page.getByRole("button", { name: "Menu", exact: true })
    ).toBeFocused();
  });

  // A swipe made while the editor loads stays. Opening its file must not
  // focus the editor while it is swiped out of the window, and its tab row
  // must scroll only itself: either would scroll the pager back to the work
  // page. The touch stays down until the editor is in, so the pager has not
  // settled when the editor mounts.
  test("a swipe made while the editor loads stays on the preview", async ({
    page,
    browserName,
  }) => {
    test.fixme(
      browserName === "firefox",
      "Firefox defines no TouchEvent in a context without hasTouch, which this describe leaves off"
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // The editor's chunk (webpack's name for it), held so it mounts under the
    // swipe; a name that stopped matching would hold nothing and pass for the
    // wrong reason
    let heldChunk = false;
    await page.route(/src_components_Editor_Monaco_index_ts/, async (route) => {
      heldChunk = true;
      await held;
      await route.continue();
    });
    // Not `seedThenNarrow`: it waits for the editor's focus, which the held
    // chunk never gives
    await page.setViewportSize(DESK);
    await seedWorkspace(page);
    await page.setViewportSize(PHONE);
    const pager = page.getByTestId("phone-pager");
    await expect(page.getByRole("region", { name: "Work" })).toBeInViewport();
    await pager.evaluate((el) => {
      el.dispatchEvent(new TouchEvent("touchstart"));
      el.scrollTo({ left: el.clientWidth * 2, behavior: "instant" });
    });
    const preview = page.getByRole("region", { name: "Preview" });
    await expect(preview).toBeInViewport({ ratio: 1 });

    await expect.poll(() => heldChunk).toBe(true);
    release();
    await expect(page.locator(".monaco-editor .view-lines")).toContainText(
      "use anchor_lang"
    );
    await pager.evaluate((el) => el.dispatchEvent(new TouchEvent("touchend")));

    await expect(page.locator("#flow-stage-panel-build")).toBeInViewport();
    await expect(preview).toBeInViewport({ ratio: 1 });
  });

  // New project is a page in the content; the project it starts opens on
  // Work, not behind the menu that started it
  test("client-v2-layout: A project started from the phone's menu", async ({
    page,
  }) => {
    await page.setViewportSize(DESK);
    await seedWorkspace(page);
    for (const width of [393, 740]) {
      await page.setViewportSize({ width, height: 852 });
      await openPhoneMenu(page);
      await page
        .getByRole("region", { name: "Navigation" })
        .getByRole("button", { name: "New project", exact: true })
        .click();
      const gallery = newProjectPage(page);
      await gallery.getByLabel("Project name").fill(`from-the-menu-${width}`);
      await gallery.getByRole("button", { name: /^Start/ }).click();

      await expect(gallery).toHaveCount(0);
      // Whole, once the pager's scroll has settled on it
      await expect(page.getByRole("region", { name: "Work" })).toBeInViewport({
        ratio: 1,
      });
      // No tab row: the code's head names the open file
      await expect(page.locator("#tabs")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /^Files, .+ open$/ })
      ).toBeVisible();
    }
  });

  test("client-v2-layout: Swiping between pages on a phone", async ({
    page,
  }) => {
    await seedThenNarrow(page);
    const lines = linesOn(page);
    // Over the work page's bar, which no editor or terminal takes a wheel from
    const bar = page
      .getByRole("region", { name: "Work" })
      .getByTestId("phone-bar");
    const box = requireFor("the bounding box of bar")(await bar.boundingBox());
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(390, 0);
    await expect(page.locator("#flow-stage-panel-build")).toBeInViewport();
    await expect
      .poll(() => lineOf(lines, "layout_page_shown"))
      .toContain("via: swipe");
    // Settled once: the stage this page sets does not send a second move
    await page.waitForTimeout(400);
    await linesRead(lines);
    const shown = lines.filter((line) =>
      line.startsWith("[telemetry:event] layout_page_shown ")
    );
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("page: preview");
  });

  // A held finger keeps the swipe from settling, so the work page is still not
  // inert when the editor opens its file: focus there would scroll the pager
  // back under the finger. The editor's chunk waits for the swipe, so the open
  // always comes after it.
  test("leaves the pager where it is when a file opens under a swipe", async ({
    page,
  }) => {
    await seedThenNarrow(page);
    let release = () => {};
    const swiped = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/src_components_Editor_Monaco_index_ts/, async (route) => {
      await swiped;
      await route.continue();
    });
    // Not "load": the held chunk is what the page's load waits for
    await page.reload({ waitUntil: "commit" });
    const pager = page.getByTestId("phone-pager");
    const pageAt = () => pager.evaluate((el) => el.scrollLeft / el.clientWidth);
    await expect
      .poll(() => pager.evaluate((el) => el.scrollWidth / el.clientWidth))
      .toBeGreaterThanOrEqual(3);
    await pager.evaluate((el) => {
      el.dispatchEvent(new Event("touchstart"));
      el.scrollTo({ left: 2 * el.clientWidth, behavior: "instant" });
    });
    await expect.poll(pageAt).toBeCloseTo(2, 1);

    release();
    await expect(page.locator(".monaco-editor .view-lines")).toContainText(
      "use anchor_lang"
    );
    // A focus would have started its smooth scroll back by now
    await page.waitForTimeout(500);
    expect(await pageAt()).toBeCloseTo(2, 1);
  });

  test("client-v2-layout: Opening the preview on a phone", async ({ page }) => {
    await seedThenNarrow(page);
    const lines = linesOn(page);
    await page.getByRole("button", { name: "Preview the build" }).click();
    await expect
      .poll(() =>
        lines.find(
          (line) =>
            line.startsWith("[telemetry:event] layout_page_shown ") &&
            line.includes("page: preview")
        )
      )
      .toContain("via: button");
    // Build, Deploy and Interact in full; Write is the code's own page
    const preview = page.getByRole("region", { name: "Preview" });
    await expect(preview.getByRole("tab")).toHaveCount(3);
    await expect(preview.locator("#flow-stage-tab-write")).toHaveCount(0);
    await expect(preview.getByRole("tablist")).toHaveAttribute(
      "data-compact",
      "false"
    );
  });
});

// Below 768 px the phone's pager holds the navigation on its menu page, apart
// from the files, as on the prototype's phone; there is no left Sheet whose
// files column could take the navigation's height (HOO-2208)
test("client-v2-layout: The navigation on a narrow window", async ({
  page,
}) => {
  await page.setViewportSize(DESK);
  await seedWorkspace(page);
  // The editor focuses itself when it opens the first file; landing after
  // the menu opened, it would bring Work back
  await editorTookFocus(page);
  const navigation = page.getByRole("region", { name: "Navigation" });
  for (const width of [720, 740, 767]) {
    await page.setViewportSize({ width, height: 812 });
    await openPhoneMenu(page);
    for (const name of ["Home", "New project", "Tutorials", "Programs"]) {
      await expect(
        navigation.getByRole("button", { name, exact: true })
      ).toBeInViewport({ ratio: 1 });
    }
    await expect(projectRow(page, "e2e-project")).toBeInViewport();
    await expect(
      navigation.getByRole("button", { name: /^Get set up/ })
    ).toBeInViewport();
    if (width === 767) break;
    await page.getByRole("button", { name: "Close the menu" }).click();
  }

  await navigation
    .getByRole("button", { name: "Tutorials", exact: true })
    .click();
  // A phone folds the field to its glass
  await expect(
    page.getByRole("button", { name: "Search tutorials" })
  ).toBeVisible();
});

// The key has no way of its own to leave the menu page, so it takes the one
// the navigation handed over, and the settings show over Work
test("⌘, opens the settings from the phone's menu page", async ({ page }) => {
  await seedThenResize(page, { width: 740, height: 812 });
  await openPhoneMenu(page);
  await expect(
    page.getByRole("region", { name: "Navigation" })
  ).toBeInViewport();

  await page.keyboard.press("ControlOrMeta+Comma");

  await expect(page.getByRole("region", { name: "Settings" })).toBeVisible();
});

// Focus goes back to a settings trigger only after the settings close; a page
// that never opened them leaves focus where the browser puts it (HOO-2240)
test("client-v2-layout: A fresh load focuses no settings trigger", async ({
  page,
}) => {
  for (const width of [1440, 834]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(home(page)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("[data-settings-trigger]").first()).toBeVisible();
    // Long enough for an effect that runs after the first render to land
    await page.waitForTimeout(500);
    expect(
      await page.evaluate(() =>
        Boolean(document.activeElement?.closest("[data-settings-trigger]"))
      )
    ).toBe(false);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  }
});

test.describe("on an iPhone", () => {
  // Monaco mounts its keyboard button only where it reads iOS: an iPhone's
  // user agent on a touch screen. Without both the button is never there
  test.use({
    viewport: PHONE,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    hasTouch: true,
  });

  test("client-v2-layout: The editor's keyboard button on an iPhone", async ({
    page,
    browserName,
  }) => {
    test.fixme(
      browserName === "firefox",
      "Gecko under Playwright reports navigator.maxTouchPoints 0 despite hasTouch, so Monaco's isIOS is false and it draws no keyboard button; a real iPhone runs WebKit"
    );
    // A project is started from the desktop's Home, as "on a phone" does
    await page.setViewportSize(DESK);
    await seedWorkspace(page);
    await editorTookFocus(page);
    await page.setViewportSize(PHONE);
    await waitForPhonePage(page, "Work");
    const lines = page.locator(".monaco-editor .view-lines");
    await expect(lines).toContainText("use anchor_lang");
    // A tap on the code does not always raise the keyboard on an iPhone, so
    // the editor's own button for it stays, drawn as one of the product's
    const button = page.locator(".monaco-editor .iPadShowKeyboard");
    await expect(button).toBeVisible();
    await expect(button).toHaveCSS("width", "48px");
    await expect(button).toHaveCSS("height", "48px");
    await expect(button).toHaveCSS("border-radius", "14px");
    await expect(button).toHaveCSS("border-top-width", "1px");
    // The product's border, not the editor's own 4 px grey frame
    // (#252526 dark, #F6F6F6 light)
    const border = await button.evaluate(
      (el) => getComputedStyle(el).borderTopColor
    );
    expect(["rgb(37, 37, 38)", "rgb(246, 246, 246)"]).not.toContain(border);
    // A tap hands the focus to the code, which takes typing
    await button.tap();
    await expect(
      page.locator(".monaco-editor textarea.inputarea")
    ).toBeFocused();
    await page.keyboard.type("// iphone\n");
    await expect(lines).toContainText("// iphone");
  });
});

test.describe("on a compact window", () => {
  test.use({ viewport: { width: 800, height: 1000 } });

  test("the assistant Sheet keeps 21.75 rem", async ({ seededPage: page }) => {
    await page.getByRole("button", { name: "Expand assistant" }).click();
    const sheet = page.locator('[data-slot="sheet-content"]');
    // 21.75 rem, not the design system's 3/4 of the window capped at 24 rem
    // (384 px)
    await expect
      .poll(async () => (await sheet.boundingBox())?.width)
      .toBeCloseTo(348, -1);
  });
});

test.describe("on a portrait iPad", () => {
  test.use({ viewport: { width: 768, height: 1024 } });

  test("client-v2-layout: A portrait iPad", async ({ seededPage: page }) => {
    const lines = page.locator(".monaco-editor .view-lines");
    await page.locator(".monaco-editor textarea.inputarea").focus();
    await page.keyboard.type("zzz");
    await expect(lines).toContainText("zzz");
  });
});

test("client-v2-layout: The classic parameter", async ({
  seededPage: page,
}) => {
  // The parameter is ignored: the page is the one without it
  const measure = async () => ({
    nav: await navColumn(page).evaluate(
      (el) => el.getBoundingClientRect().width
    ),
    files: await filesPanel(page).evaluate(
      (el) => el.getBoundingClientRect().width
    ),
    assistant: await widthOf(page),
    console: await consoleHandle(page).isVisible(),
    sidebars: await page.locator('[data-slot="sidebar"]').count(),
  });
  const plain = await measure();
  await page.goto("/?classic");
  await expect(consoleHandle(page)).toBeVisible();
  await expect(assistantPanel(page)).toBeVisible();
  expect(await measure()).toEqual(plain);
});

test("client-v2-layout: Toggling the assistant by key", async ({
  seededPage: page,
}) => {
  const lines = linesOn(page);
  await page.keyboard.press("ControlOrMeta+r");
  await expect(
    page.getByRole("button", { name: "Expand assistant" })
  ).toBeVisible();
  const line = await onlyLineOf(page, lines, "layout_panel_toggled");
  expect(line).toContain("panel: assistant");
  expect(line).toContain("open: false");
  expect(line).toContain("via: key");
});

test("client-v2-layout: A corrupt saved layout is reported", async ({
  seededPage: page,
}) => {
  await page.evaluate(() => localStorage.setItem("layout", "{"));
  const lines = linesOn(page);
  await page.reload();
  // Restored as a first visit: the tree docked
  await expect(filesToggle(page)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => lineOf(lines, "layout_restore_failed")).toBeTruthy();
  expect(lineOf(lines, "layout_restore_failed")).toContain("reason: corrupt");
});

// The wallet window opens at the top right of the work area, just under the
// stage tabs; nothing in the frame (the stage bar, the panels) may sit above
// it and take its clicks.
test("the wallet window's close button is clickable at the top of the work area", async ({
  seededPage: page,
}) => {
  // Connected from the account menu; the menu's wallet group then shows it
  await account(page).click();
  await page.getByRole("menuitem", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expectWalletInMenu(page, /SOL/);
  // The window is opened by the editor tab bar's "Wallet" button
  await page
    .locator("#tabs")
    .getByRole("button", { name: "Wallet", exact: true })
    .click();

  const wallet = page.locator(".react-draggable");
  await expect(wallet).toBeVisible();
  const close = wallet.getByRole("button", { name: "Close", exact: true });
  await close.click();
  await expect(wallet).toHaveCount(0);
});

// Toasts open at the bottom left, over the navigation. The stock Sidebar's
// container is z-10, so the toast layer must sit above it.
test("a toast opens above the navigation", async ({ seededPage: page }) => {
  await page.evaluate(() =>
    document.dispatchEvent(
      new CustomEvent("viewtoastset", {
        detail: {
          elementable: "div",
          props: {
            componentProps: { children: "layout e2e toast" },
            options: { name: "layout-e2e" },
          },
        },
      })
    )
  );
  const toast = page.getByText("layout e2e toast");
  await expect(toast).toBeVisible();
  const left = requireFor("the bounding box of navColumn")(
    await navColumn(page).boundingBox()
  );
  // It rises into place from below the window, so the first frames sit off
  // screen where nothing is hit; wait for it to be the topmost thing at its
  // own centre
  await expect
    .poll(() =>
      toast.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2
        );
        return hit !== null && el.contains(hit);
      })
    )
    .toBe(true);
  // The toast really is over the navigation, not beside it
  const box = requireFor("the bounding box of toast")(
    await toast.boundingBox()
  );
  expect(box.x).toBeLessThan(left.x + left.width);
});

test.describe("the layout_viewport event", () => {
  const widthClassAt = async (page: Page, width: number) => {
    // Seeded on a desktop-sized page, as the phone test is: the project
    // tree lives in a closed Sheet on a phone, which the fixture waits on
    await page.setViewportSize(DESK);
    await seedWorkspace(page);
    await page.setViewportSize({ width, height: 800 });
    const lines = linesOn(page);
    await page.reload();
    await expect.poll(() => lineOf(lines, "layout_viewport")).toBeTruthy();
    return lineOf(lines, "layout_viewport");
  };

  test("reports wide at 1280 px", async ({ page }) => {
    expect(await widthClassAt(page, 1280)).toContain("viewport: wide");
  });

  test("reports compact at 800 px", async ({ page }) => {
    expect(await widthClassAt(page, 800)).toContain("viewport: compact");
  });

  test("reports phone at 740 px", async ({ page }) => {
    expect(await widthClassAt(page, 740)).toContain("viewport: phone");
  });

  test("reports phone at 390 px", async ({ page }) => {
    expect(await widthClassAt(page, 390)).toContain("viewport: phone");
  });
});

test("dragging the assistant shut is reported as a drag", async ({
  seededPage: page,
}) => {
  const lines = linesOn(page);
  await drag(page, assistantHandle(page), -600, 0);
  await expect.poll(() => widthOf(page)).toBeLessThan(40);
  const line = await onlyLineOf(page, lines, "layout_panel_toggled");
  expect(line).toContain("panel: assistant");
  expect(line).toContain("open: false");
  expect(line).toContain("via: drag");
});

test.describe("a select inside the assistant Sheet", () => {
  test.use({ viewport: { width: 800, height: 1000 } });

  test("opens its options above the Sheet", async ({ seededPage: page }) => {
    // The editor focuses itself when it opens the first file; landing after
    // the select opened, it closes the select
    await expect(
      page.locator(".monaco-editor textarea.inputarea")
    ).toBeFocused();
    await page.getByRole("button", { name: "Expand assistant" }).click();
    const sheet = page.locator('[data-slot="sheet-content"]');
    await expect(sheet).toBeVisible();
    // Connect a model opens from the head's More, as a dialog over the Sheet
    await sheet.getByRole("button", { name: "More" }).click();
    await page
      .getByRole("menuitem", { name: /Connect a model…|Connection and key…/ })
      .click();
    const dialog = page.getByRole("dialog", { name: "Connect a model" });
    await dialog.getByRole("combobox", { name: "Model" }).click();
    const option = page.getByRole("option").first();
    await expect(option).toBeVisible();
    // The model by name, as the prototype writes it (R39)
    await expect(option).toContainText("Opus");
    const hit = await option.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const top = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2
      );
      return top !== null && el.contains(top);
    });
    expect(hit).toBe(true);
  });
});

test("a toggle on a wide window works after a trip through the compact Sheet", async ({
  seededPage: page,
}) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.getByRole("button", { name: "Expand assistant" }).click();
  await expect(page.locator('[data-slot="sheet-content"]')).toBeVisible();
  await page.setViewportSize(WIDE_DESK);
  await expect(assistantPanel(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+r");
  await expect.poll(() => widthOf(page)).toBeLessThan(40);
});

test("client-v2-layout: A layout saved before the four columns", async ({
  seededPage: page,
}) => {
  // As the version with the header wrote it: project panel folded, console open
  await page.evaluate(() =>
    localStorage.setItem(
      "layout",
      JSON.stringify({
        v: 1,
        open: { left: false, assistant: true, console: true },
      })
    )
  );
  await page.reload();
  await expect(filesPanel(page)).toHaveCount(0);
  await expect(filesToggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(consoleHandle(page)).toHaveAttribute("aria-expanded", "true");
  await expect(navColumn(page)).toHaveJSProperty("offsetWidth", 280);
  await expect(
    nav(page).getByRole("button", { name: "Collapse navigation" })
  ).toBeVisible();
  await expect
    .poll(async () => JSON.parse((await savedLayout(page)) ?? "null"))
    .toEqual({
      v: 2,
      open: { nav: true, files: false, assistant: true, console: true },
    });
});

/** Where an element sits on the page */
const boxOf = async (locator: ReturnType<Page["locator"]>) =>
  requireFor(`the bounding box of ${String(locator)}`)(
    await locator.boundingBox()
  );

test("client-v2-layout: A wide window", async ({ seededPage: page }) => {
  // This spec's 1920 px window, wide enough for the tree's column
  await expect(filesPanel(page).locator("#root-dir")).toBeVisible();
  await expect(stagePanel(page)).toBeVisible();
  await expect(assistantPanel(page)).toBeVisible();

  const navBox = await boxOf(navColumn(page));
  const assistantBox = await boxOf(assistantPanel(page));
  const filesBox = await boxOf(filesPanel(page));
  const stageBox = await boxOf(stagePanel(page));
  const consoleBox = await boxOf(consolePanel(page));

  // Side by side, left to right, none overlapping the next
  expect(navBox.x + navBox.width).toBeLessThanOrEqual(assistantBox.x);
  expect(assistantBox.x + assistantBox.width).toBeLessThanOrEqual(filesBox.x);
  expect(filesBox.x + filesBox.width).toBeLessThanOrEqual(stageBox.x);
  // The console under the stage, in the same column
  expect(consoleBox.y).toBeGreaterThanOrEqual(stageBox.y + stageBox.height - 1);
  expect(Math.abs(consoleBox.x - stageBox.x)).toBeLessThan(2);

  // The stage tabs above the files column and the stage, within their span
  for (const stage of ["write", "build", "deploy", "interact"]) {
    const tab = await boxOf(page.locator(`#flow-stage-tab-${stage}`));
    expect(tab.y + tab.height).toBeLessThanOrEqual(filesBox.y);
    expect(tab.y + tab.height).toBeLessThanOrEqual(stageBox.y);
    expect(tab.x).toBeGreaterThanOrEqual(filesBox.x);
    expect(tab.x + tab.width).toBeLessThanOrEqual(stageBox.x + stageBox.width);
  }

  // No header: nothing sits above the columns, which start at the top
  await expect(page.locator("header, [role=banner]")).toHaveCount(0);
  expect(Math.abs(navBox.y - assistantBox.y)).toBeLessThan(2);
  expect(assistantBox.y).toBeLessThan(16);
});

test("client-v2-layout: Everything the header did", async ({
  seededPage: page,
}) => {
  const current = currentProject(page);
  await expect(current).toHaveText("e2e-project");

  // A second project, so there is one to switch back to
  await nav(page).getByRole("button", { name: "New project" }).click();
  const gallery = page.locator("[data-new-project]");
  await expect(gallery).toBeVisible();
  await gallery.getByLabel("Project name").fill("second");
  await gallery.getByRole("button", { name: /^Start/ }).click();
  await expect(gallery).toBeHidden();
  await expect(current).toHaveText("second");

  // The project list, in the navigation
  await projectRow(page, "e2e-project").click();
  await expect(current).toHaveText("e2e-project");
  await expect(page.locator("#root-dir")).toBeVisible();

  // The settings, from the navigation's footer, through the account menu
  await account(page).click();
  await page.getByRole("menuitem", { name: /^Settings/ }).click();
  const settings = page.getByRole("region", { name: "Settings" });
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  // The stages, by key
  await page.keyboard.press("Control+2");
  await expect(page.locator("#flow-stage-tab-build")).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await expect(page.locator("#flow-stage-panel-build")).toBeVisible();
});

test.describe("on a tablet", () => {
  test.use({ viewport: TABLET });

  test("client-v2-layout: A tablet", async ({ seededPage: page }) => {
    await expect(navColumn(page)).toHaveJSProperty("offsetWidth", 52);
    await expect(
      nav(page).getByRole("button", { name: "Expand navigation" })
    ).toBeVisible();
    // Too narrow to dock: no column, and "Files" opens the tree as the
    // dropdown, with no pin
    await expect(filesPanel(page)).toHaveCount(0);
    await expect(stagePanel(page)).toBeVisible();
    await expect(assistantPanel(page)).toHaveCount(0);
    await filesToggle(page).click();
    await expect(filesDropdown(page).locator("#root-dir")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Dock beside the editor" })
    ).toHaveCount(0);
    await filesToggle(page).click();
    await expect(filesDropdown(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Expand assistant" }).click();
    await expect(page.getByRole("dialog", { name: "Assistant" })).toBeVisible();
  });

  test("client-v2-layout: The rail's footer", async ({ seededPage: page }) => {
    // The editor focuses itself when it opens the first file; landing after
    // the settings opened, it would take focus from them
    await expect(
      page.locator(".monaco-editor textarea.inputarea")
    ).toBeFocused();
    const footer = nav(page).locator('[data-slot="sidebar-footer"]');
    await footer.getByRole("button", { name: /^Cluster: / }).click();
    const settings = page.getByRole("region", { name: "Settings" });
    const network = settings.getByRole("radiogroup", { name: "Network" });
    await expect(network.getByRole("radio", { checked: true })).toBeFocused();
    // The page covers the rail, so "Back to app" is the way out
    await settings.getByRole("button", { name: "Back to app" }).click();
    await expect(settings).toBeHidden();

    // "Account" opens the account menu beside the rail; the rail stays.
    // Measured first: the open menu hides the rest from the accessibility tree
    const trigger = await boxOf(account(page));
    await account(page).click();
    const menu = page.getByRole("menu", { name: "Account" });
    await expect(menu).toBeVisible();
    await expect(navColumn(page)).toHaveJSProperty("offsetWidth", 52);
    // Beside the rail's Account, not over it
    expect((await boxOf(menu)).x).toBeGreaterThanOrEqual(
      trigger.x + trigger.width
    );
  });
});

test("client-v2-layout: Programs from the navigation", async ({
  seededPage: page,
}) => {
  const lines = linesOn(page);
  const item = nav(page).getByRole("button", { name: "Programs" });
  await item.click();
  await expect(
    page.getByRole("searchbox", { name: "Search programs" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Open / }).first()
  ).toBeVisible();
  await expect(item).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-new-project]")).toHaveCount(0);
  expect(await onlyLineOf(page, lines, "catalog_shown")).toContain("via: nav");
});

test("client-v2-layout: Picking Tutorials", async ({ seededPage: page }) => {
  const lines = linesOn(page);
  await nav(page).getByRole("button", { name: "Tutorials" }).click();
  await expect(
    page.getByRole("searchbox", { name: "Search tutorials" })
  ).toBeVisible();
  const line = await onlyLineOf(page, lines, "nav_item_opened");
  expect(line).toContain("item: tutorials");
});

test.describe("on a 1180 px window", () => {
  test.use({ viewport: { width: 1180, height: 768 } });

  // Too narrow a code area to dock the tree: the navigation, the assistant
  // and the stage side by side, the tree in its dropdown, nothing past the
  // window's edge
  test("the three columns fit side by side, the tree drops down", async ({
    seededPage: page,
  }) => {
    await expect(
      nav(page).getByRole("button", { name: "Collapse navigation" })
    ).toBeVisible();
    await expect(filesPanel(page)).toHaveCount(0);
    await expect(stagePanel(page)).toBeVisible();
    await expect(assistantPanel(page)).toBeVisible();

    const navBox = await boxOf(navColumn(page));
    const assistantBox = await boxOf(assistantPanel(page));
    const stageBox = await boxOf(stagePanel(page));

    expect(navBox.x + navBox.width).toBeLessThanOrEqual(assistantBox.x);
    expect(assistantBox.x + assistantBox.width).toBeLessThanOrEqual(stageBox.x);
    expect(stageBox.width).toBeGreaterThanOrEqual(240);
    await filesToggle(page).click();
    await expect(filesDropdown(page).locator("#root-dir")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(1180);
  });
});

// A separator controls the panel before it: the files column's is right of it
const filesHandle = (page: Page) =>
  page.locator('[data-slot="resizable-handle"][aria-controls="files"]');
const filesWidthOf = (page: Page) =>
  filesPanel(page).evaluate((el) => el.getBoundingClientRect().width);

test("a dragged files column keeps its width over a reload", async ({
  seededPage: page,
}) => {
  await expect(filesPanel(page).locator("#root-dir")).toBeVisible();
  const before = await filesWidthOf(page);
  await drag(page, filesHandle(page), 80, 0);
  const widened = await filesWidthOf(page);
  expect(widened).toBeGreaterThan(before + 60);

  await page.reload();
  await expect(filesPanel(page).locator("#root-dir")).toBeVisible();
  await expect
    .poll(async () => Math.abs((await filesWidthOf(page)) - widened))
    .toBeLessThan(4);
});

// The account row sits in the navigation's footer at the bottom left of the
// window, so its menu opens upward: one opening downward would run off the
// window
test("the account menu opens inside the window, its Sign out on top", async ({
  page,
}) => {
  await stubSignedIn(page.context());
  await seedWorkspace(page);

  await account(page).click();
  const menu = page.getByRole("menu", { name: "Account" });
  await expect(menu).toBeVisible();

  const box = await boxOf(menu);
  const viewport = requireFor("the viewport size")(page.viewportSize());
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

  const signOut = menu.getByRole("menuitem", { name: "Sign out" });
  const onTop = await signOut.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.x + rect.width / 2,
      rect.y + rect.height / 2
    );
    return hit !== null && el.contains(hit);
  });
  expect(onTop).toBe(true);
});

/**
 * The stage tabs' row, as `barOf` reads it: the stepper's nearest ancestor
 * taller than the 34 px stepper itself
 */
const stageTabsRowOf = (page: Page) =>
  page.locator('[data-slot="stepper-list"]').evaluate((list) => {
    let row: Element | null = list.parentElement;
    while (row && row.getBoundingClientRect().height < 40) {
      row = row.parentElement;
    }
    const box = (row ?? list).getBoundingClientRect();
    return { y: Math.round(box.y), height: Math.round(box.height) };
  });

/** The top edge and height of an element, in px */
const barOf = async (locator: ReturnType<Page["locator"]>) => {
  const box = requireFor("the bounding box of locator")(
    await locator.boundingBox()
  );
  return { y: Math.round(box.y), height: Math.round(box.height) };
};

test("client-v2-layout: The frame at 1440", async ({ seededPage: page }) => {
  await page.setViewportSize(WIDE_DESK);
  // Flush: the navigation starts at the window's edge, the bars at its top
  await expect
    .poll(
      async () =>
        requireFor("the bounding box of navColumn")(
          await navColumn(page).boundingBox()
        ).x
    )
    .toBe(0);
  const head = assistantPanel(page)
    .getByRole("heading", { level: 2 })
    .locator("..");
  // No stage bar: the stage tabs' row is the work's top row, 44 px like the
  // assistant's head, so their lines meet; the cards sit 4 px in from the
  // frame, so both rows start 4 px down
  await expect(
    page.locator('#work[data-panel] [data-slot="stage-bar"]')
  ).toHaveCount(0);
  await expect.poll(() => barOf(head)).toEqual({ y: 4, height: 44 });
  await expect.poll(() => stageTabsRowOf(page)).toEqual({ y: 4, height: 44 });
  // The stage tabs span the files column and the stage together, less the
  // actions (Files, Terminal, Share, More) that share their row
  const tabs = requireFor("the stepper list's box")(
    await page.locator('[data-slot="stepper-list"]').boundingBox()
  );
  const work = requireFor("the work panel's box")(
    await page.locator("#work[data-panel]").boundingBox()
  );
  expect(tabs.width).toBeGreaterThan(work.width * 0.75);
  // The widths: nav 280, assistant 368 (the files column's
  // 240 needs a wider code area to dock: "Folding the project panel")
  expect(
    Math.round(
      requireFor("the bounding box of navColumn")(
        await navColumn(page).boundingBox()
      ).width
    )
  ).toBe(280);
  expect(Math.round(await widthOf(page))).toBe(368);
  // The assistant's handle draws no line (the cards' gap is the cards' own
  // inset): it takes no width and the columns meet
  const assistant = requireFor("the bounding box of assistantPanel")(
    await assistantPanel(page).boundingBox()
  );
  const handle = requireFor("the bounding box of assistantHandle")(
    await assistantHandle(page).boundingBox()
  );
  expect(Math.round(handle.width)).toBe(0);
  expect(Math.round(work.x - (assistant.x + assistant.width))).toBe(0);
});

test("client-v2-layout: The lines meet", async ({ seededPage: page }) => {
  await page.setViewportSize(WIDE_DESK);
  const head = assistantPanel(page)
    .getByRole("heading", { level: 2 })
    .locator("..");
  // Both rows start 4 px in from the frame's top and are 44 px tall, so their
  // bottom lines are level
  await expect.poll(() => barOf(head)).toEqual({ y: 4, height: 44 });
  await expect.poll(() => stageTabsRowOf(page)).toEqual({ y: 4, height: 44 });
});

test("client-v2-layout: No stage bar in a project", async ({
  seededPage: page,
}) => {
  await page.setViewportSize(WIDE_DESK);
  const before = await widthOf(page);
  await expect(
    page.locator('#work[data-panel] [data-slot="stage-bar"]')
  ).toHaveCount(0);
  // The assistant's head names the project, the composer the model
  const heading = assistantPanel(page).getByRole("heading", { level: 2 });
  await expect(heading).toHaveText("e2e-project");
  // Hidden by its head's Collapse, back from the editor head
  await page.getByRole("button", { name: "Collapse assistant" }).click();
  await expect.poll(() => widthOf(page)).toBe(0);
  // The work's top row holds it, beside Share and More options
  await page.getByRole("button", { name: "Expand assistant" }).click();
  await expect
    .poll(async () => Math.abs((await widthOf(page)) - before))
    .toBeLessThanOrEqual(2);
  await expect(heading).toHaveText("e2e-project");
});

test("client-v2-layout: A layout saved before the column bars", async ({
  seededPage: page,
}) => {
  // As the flush frame's predecessor wrote it: files folded, the assistant
  // dragged to 30% of the row
  await page.evaluate(() =>
    localStorage.setItem(
      "layout",
      JSON.stringify({
        v: 2,
        open: { nav: true, files: false, assistant: true, console: false },
        h: { assistant: 30, work: 70 },
      })
    )
  );
  await page.reload();
  await expect(filesPanel(page)).toHaveCount(0);
  const row = requireFor("the sidebar inset's box")(
    await page.locator('[data-slot="sidebar-inset"]').boundingBox()
  );
  await expect
    .poll(async () => Math.abs((await widthOf(page)) / row.width - 0.3))
    .toBeLessThan(0.02);
});

test("client-v2-layout: Widening the assistant", async ({
  seededPage: page,
}) => {
  await page.setViewportSize(WIDE_DESK);
  const lines = linesOn(page);
  await page.getByRole("button", { name: "Widen the assistant" }).click();
  await expect(
    page.getByRole("button", { name: "Narrow the assistant" })
  ).toBeVisible();
  const line = await onlyLineOf(page, lines, "layout_assistant_widened");
  expect(line).toContain("wide: true");
});

// A hidden files column takes no width, so a handle of its own would sit 1 px
// from the assistant's, and the library takes every separator within reach of
// the pointer: one drag resized both. Hidden, the column has no handle; the
// editor head's Files and ⌘E bring it back, and a drag there moves the assistant alone.
test("dragging at a hidden files column's edge moves only the assistant", async ({
  seededPage: page,
}) => {
  await filesToggle(page).click();
  await expect(filesPanel(page)).toHaveCount(0);
  await expect(filesHandle(page)).toHaveCount(0);
  const before = await widthOf(page);
  await drag(page, assistantHandle(page), 200, 0);
  await expect.poll(() => widthOf(page)).toBeGreaterThan(before + 100);
  await expect(filesPanel(page)).toHaveCount(0);
});

// Widen keeps the size the panel had, and hiding ends the widening: shown
// again, the assistant is back at that size, not at its maximum
test("a widened assistant, hidden and shown, opens at the width it had before", async ({
  seededPage: page,
}) => {
  await page.setViewportSize(WIDE_DESK);
  const before = await widthOf(page);
  await page.getByRole("button", { name: "Widen the assistant" }).click();
  await expect.poll(() => widthOf(page)).toBeGreaterThan(before + 100);
  await page.getByRole("button", { name: "Collapse assistant" }).click();
  await expect.poll(() => widthOf(page)).toBe(0);
  await page.getByRole("button", { name: "Expand assistant" }).click();
  await expect
    .poll(async () => Math.abs((await widthOf(page)) - before))
    .toBeLessThanOrEqual(2);
});

test("client-v2-layout: Signing in from the account menu", async ({
  seededPage: page,
}) => {
  // The sign-in request is held, so the wait can be seen, then fails
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/auth/sign-in/social", async (route) => {
    await held;
    await route.fulfill({ status: 500, body: "" });
  });
  await account(page).click();
  await page.getByRole("menuitem", { name: "Sign in with GitHub" }).click();

  const footer = nav(page).locator('[data-slot="sidebar-footer"]');
  await expect(footer.getByText("Signing in…")).toBeVisible();
  await expect(footer.getByText("Waiting for GitHub…")).toBeVisible();
  await expect(footer.getByRole("button", { name: "Cancel" })).toBeVisible();
  release();
  await expect(account(page)).toContainText("Sign in");
  await expect(account(page)).toContainText("Couldn't sign in");
});

test("client-v2-layout: Signing out asks first", async ({ page }) => {
  await stubSignedIn(page.context());
  await seedWorkspace(page);
  let signedOut = false;
  await page.route("**/api/auth/sign-out", (route) => {
    signedOut = true;
    return json(route, { success: true });
  });
  await expect(account(page)).toHaveAccessibleName("Account: t");

  const menu = page.getByRole("menu", { name: "Account" });
  const question = menu.getByText("Sign out of Playground?");
  await account(page).click();
  await menu.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(question).toBeVisible();
  // Asked in place, Cancel first in line
  await expect(menu.getByRole("menuitem", { name: "Cancel" })).toBeFocused();
  await menu.getByRole("menuitem", { name: "Cancel" }).click();
  await expect(question).toBeHidden();
  // The menu's items are back, and nothing was signed out
  await expect(menu.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  expect(signedOut).toBe(false);

  await menu.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(question).toBeVisible();
  await menu.getByRole("menuitem", { name: "Sign out" }).click();
  // The menu stays open, signed out; the page behind it is read once it closes
  await expect(question).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(account(page)).toHaveAccessibleName("Account, signed out");
  expect(signedOut).toBe(true);
});

test("client-v2-layout: Settings from the menu and by key", async ({
  seededPage: page,
}) => {
  const settings = page.getByRole("region", { name: "Settings" });
  await account(page).click();
  await page.getByRole("menuitem", { name: /^Settings/ }).click();
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  // The menu item is gone with its menu: focus goes back to its trigger
  await expect(account(page)).toBeFocused();

  // From inside the editor too, which binds keys of its own
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(settings).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(settings).toBeHidden();
});

test("client-v2-layout: The wallet in the menu", async ({
  seededPage: page,
}) => {
  await account(page).click();
  await page.getByRole("menuitem", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  // In the menu's wallet group, not on the account row (Spec 02)
  await expect(account(page)).not.toContainText(/\w{4}…\w{4}/);
  await account(page).click();
  await expect(
    page.getByRole("menuitem", { name: /\w{4}…\w{4}.*SOL/ })
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Disconnect wallet" })
  ).toBeVisible();
});

test("client-v2-layout: A cluster that is down", async ({
  seededPage: page,
}) => {
  // A cluster is down when its slot does not move between two reads a second
  // apart (`PgConnection.getIsClusterDown`), so every `getSlot` answers the
  // same slot; anything else goes to the cluster as usual
  await page.route(`${Endpoint.DEVNET}/**`, async (route) => {
    const body = route.request().postDataJSON() as {
      id?: unknown;
      method?: string;
    } | null;
    if (body?.method !== "getSlot") return route.continue();
    return json(route, { jsonrpc: "2.0", result: 123, id: body.id });
  });
  await reloadAndBoot(page);

  const row = nav(page).getByRole("button", {
    name: "Change cluster, currently devnet, not responding",
  });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await account(page).click();
  const first = page
    .getByRole("menu", { name: "Account" })
    .getByRole("menuitem")
    .first();
  await expect(first).toContainText("Devnet is not responding");
  await first.click();
  const network = page
    .getByRole("region", { name: "Settings" })
    .getByRole("radiogroup", { name: "Network" });
  await expect(network.getByRole("radio", { checked: true })).toBeFocused();
});

/** Every HTTP request to the cluster fails the way a stopped validator does */
const refuseCluster = (page: Page, url: string = Endpoint.DEVNET) =>
  page.route(`${url}/**`, (route) => route.abort("connectionrefused"));

/** Reloads on the endpoint picked in Settings, by its option name */
const reloadOn = async (page: Page, option: string) => {
  await page.evaluate((picked) => {
    const settings = JSON.parse(localStorage.getItem("settings") ?? "{}");
    settings.connection.endpoint = { option: picked };
    localStorage.setItem("settings", JSON.stringify(settings));
  }, option);
  await reloadAndBoot(page);
};

const clusterRow = (page: Page) =>
  nav(page).getByRole("button", { name: /^Change cluster/ });

/** Creates the wallet from the account's menu, without waiting on its label */
const createWallet = async (page: Page) => {
  await account(page).click();
  await page.getByRole("menuitem", { name: "Connect wallet" }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
};

const connectWallet = async (page: Page) => {
  await createWallet(page);
  await expectWalletInMenu(page);
};

/**
 * The connected wallet, read from the account menu's wallet group: Spec 02
 * keeps the wallet off the account row. Closes the menu again.
 */
const expectWalletInMenu = async (page: Page, pattern = /\w{4}…\w{4}/) => {
  await account(page).click();
  await expect(page.getByRole("menuitem", { name: pattern })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Account" })).toBeHidden();
};

// An unreachable cluster leaves `PgConnection.isClusterDown` at `null`, not
// `true`: the dot reads whether the cluster answers at all, not only whether
// its slot moves
test("a cluster that does not answer is down", async ({ seededPage: page }) => {
  await refuseCluster(page);
  await page.reload();

  await expect(
    nav(page).getByRole("button", {
      name: "Change cluster, currently devnet, not responding",
    })
  ).toBeVisible({ timeout: 15_000 });
});

// The dot follows the cluster back: a stalled slot is read again while it
// stays stalled (5 s, then longer), an unreachable cluster is polled (10 s)
test("a stalled cluster that moves again is not down", async ({
  seededPage: page,
}) => {
  let moving = false;
  let slot = 123;
  await page.route(`${Endpoint.DEVNET}/**`, async (route) => {
    const body = route.request().postDataJSON() as {
      id?: unknown;
      method?: string;
    } | null;
    if (body?.method !== "getSlot") return route.continue();
    if (moving) slot += 10;
    return json(route, { jsonrpc: "2.0", result: slot, id: body.id });
  });
  await page.reload();
  await expect(clusterRow(page)).toHaveAccessibleName(
    "Change cluster, currently devnet, not responding",
    { timeout: 15_000 }
  );

  moving = true;
  await expect(clusterRow(page)).toHaveAccessibleName(
    "Change cluster, currently devnet",
    { timeout: 20_000 }
  );
});

test("a cluster that answers again is not down", async ({
  seededPage: page,
}) => {
  await refuseCluster(page);
  await page.reload();
  await expect(clusterRow(page)).toHaveAccessibleName(
    "Change cluster, currently devnet, not responding",
    { timeout: 15_000 }
  );

  await page.unrouteAll();
  await expect(clusterRow(page)).toHaveAccessibleName(
    "Change cluster, currently devnet",
    { timeout: 20_000 }
  );
});

test("the wallet names the endpoint that does not answer", async ({
  seededPage: page,
}) => {
  await refuseCluster(page);
  await reloadAndBoot(page);
  await connectWallet(page);

  await page.locator("#tabs").getByRole("button", { name: "Wallet" }).click();
  await expect(
    page.getByText(`Can't reach the RPC endpoint at ${Endpoint.DEVNET}.`)
  ).toBeVisible({ timeout: 15_000 });
});

test("the wallet asks about the validator when localnet does not answer", async ({
  seededPage: page,
}) => {
  await refuseCluster(page, "http://localhost:8899");
  await reloadOn(page, "localnet");
  // A wallet starts the check that opens localnet's how-to-connect dialog,
  // and the open dialog hides the page from role queries: the account's
  // label is read once it is closed, never in a race with it
  await createWallet(page);
  const howTo = page.getByRole("dialog", { name: "Connect to Localnet" });
  await expect(howTo).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Escape");
  await expect(howTo).toBeHidden();
  await expectWalletInMenu(page);

  await page.locator("#tabs").getByRole("button", { name: "Wallet" }).click();
  await expect(
    page.getByText(
      "Can't reach the RPC endpoint at http://localhost:8899. Is the local validator running?",
      { exact: true }
    )
  ).toBeVisible({ timeout: 15_000 });
});

// The tab row's Wallet button carries an icon; the row stays the editor
// head's height with it
test("the tab row keeps its height with a wallet connected", async ({
  seededPage: page,
}) => {
  await connectWallet(page);

  const row = page.locator("#tabs");
  // The DS icon draws two glyphs, the line and the fill; one shows
  const icon = row
    .getByRole("button", { name: "Wallet" })
    .locator("svg")
    .first();
  await expect(icon).toBeVisible();
  expect((await icon.boundingBox())?.height).toBeLessThanOrEqual(16);
  // The row fills the 44 px editor head, whose bottom line it sits above
  const head = await page.locator("#editor-head").boundingBox();
  if (!head) throw new Error("#editor-head has no box");
  expect((await row.boundingBox())?.height).toBeLessThanOrEqual(
    head.height - 1
  );
  await expect(row.getByRole("tab").first()).toBeInViewport({ ratio: 1 });
});

// The sign-in lives in the session, not in the footer, so the rail, which
// swaps the full footer for its own, can fold and unfold around it
test("a sign-in outlives the rail folding on a narrow window", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/auth/sign-in/social", async (route) => {
    await held;
    await route.fulfill({ status: 500, body: "" });
  });
  await seedThenResize(page, { width: 800, height: 812 });
  const navigation = page.locator('[data-slot="sidebar"]');
  const accountButton = navigation.getByRole("button", { name: /^Account/ });

  await page.getByRole("button", { name: "Expand navigation" }).click();
  await accountButton.click();
  await page.getByRole("menuitem", { name: "Sign in with GitHub" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Collapse navigation" }).click();

  await page.getByRole("button", { name: "Expand navigation" }).click();
  await expect(navigation.getByText("Signing in…")).toBeVisible();
  await expect(
    navigation.getByRole("button", { name: "Cancel" })
  ).toBeVisible();
  release();
  await expect(accountButton).toContainText("Couldn't sign in");
});

// The scenarios of "Settings are a page of their own" and "The settings page
// is measured"
const settingsPage = (page: Page) =>
  page.getByRole("region", { name: "Settings" });
const sectionList = (page: Page) =>
  settingsPage(page).getByRole("navigation", { name: "Settings sections" });
const SECTIONS = [
  "Network",
  "Assistant",
  "Editor",
  "Build",
  "Wallet",
  "Appearance",
  "Keyboard shortcuts",
  "Project",
  "Advanced",
];

test.describe("the settings page", () => {
  test.use({ viewport: DESK });

  test("client-v2-layout: A wide window's settings page", async ({
    seededPage: page,
  }) => {
    await page.locator("[data-settings-trigger]").first().click();
    const list = sectionList(page);
    await expect(list.getByRole("button")).toHaveText(SECTIONS);

    // Each setting's control carries its own name: two of one name ("Endpoint"
    // twice, once) cannot be told apart by a screen reader or a test.
    // Not `evaluateAll`: over these controls it crashes Playwright 1.65's Firefox 159 content process
    const names = await settingsPage(page).evaluate((root) =>
      Array.from(
        root.querySelectorAll('[role="combobox"], [role="switch"]')
      ).map((el) => el.getAttribute("aria-label"))
    );
    expect(names.length).toBeGreaterThan(5);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);

    const editor = list.getByRole("button", { name: "Editor", exact: true });
    await editor.click();
    await expect(
      settingsPage(page).getByRole("heading", { level: 2, name: "Editor" })
    ).toBeInViewport();
    await expect(editor).toHaveAttribute("aria-current", "true");

    // The last section cannot scroll to the top, and still takes the mark
    const last = list.getByRole("button", { name: "Advanced" });
    await last.click();
    await expect(last).toHaveAttribute("aria-current", "true");
  });

  test("client-v2-layout: Back to the app keeps the work", async ({
    seededPage: page,
  }) => {
    const firstLine = page.locator(".monaco-editor .view-line").first();
    const before = await firstLine.textContent();
    const layout = await savedLayout(page);
    const row = nav(page).getByRole("button", { name: /^Change cluster/ });

    await row.click();
    await expect(settingsPage(page)).toBeVisible();
    await settingsPage(page)
      .getByRole("button", { name: "Back to app" })
      .click();

    await expect(settingsPage(page)).toHaveCount(0);
    await expect(firstLine).toHaveText(before ?? "");
    await expect(row).toBeFocused();
    // Hiding the shell folded no panel and wrote no layout
    expect(await savedLayout(page)).toBe(layout);
  });

  test("client-v2-layout: Opening and closing the settings is counted", async ({
    seededPage: page,
  }) => {
    const lines = linesOn(page);
    await page.keyboard.press("ControlOrMeta+Comma");
    await expect(settingsPage(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settingsPage(page)).toHaveCount(0);

    await expect
      .poll(() => lineOf(lines, "settings_opened"))
      .toContain("via: key");
    await expect
      .poll(() => lineOf(lines, "settings_closed"))
      .toContain("via: escape");

    // A pick in the list, then "Back to app"
    await page.keyboard.press("ControlOrMeta+Comma");
    await sectionList(page)
      .getByRole("button", { name: "Editor", exact: true })
      .click();
    await settingsPage(page)
      .getByRole("button", { name: "Back to app" })
      .click();
    await expect
      .poll(() => lineOf(lines, "settings_section_picked"))
      .toContain("section: editor");
    await expect
      .poll(() => lines.filter((l) => l.includes("settings_closed")).at(-1))
      .toContain("via: back");

    // The Deploy stage's own Change counts as the stage, not the status row
    await page.locator("#flow-stage-tab-deploy").click();
    await page
      .locator("#flow-stage-panel-deploy")
      .getByRole("button", { name: "Change", exact: true })
      .click({ timeout: 15_000 });
    await expect(settingsPage(page)).toBeVisible();
    await expect
      .poll(() => lines.filter((l) => l.includes("settings_opened")).at(-1))
      .toContain("via: stage");
  });

  test("client-v2-layout: A menu open at ⌘, closes as the settings open", async ({
    seededPage: page,
  }) => {
    // The menu portals to `body`, outside the shell the page hides
    await account(page).click();
    const menu = page.getByRole("menu", { name: "Account" });
    await expect(menu).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Comma");
    await expect(settingsPage(page)).toBeVisible();
    await expect(menu).toHaveCount(0);
    await expect(
      settingsPage(page).getByRole("heading", { level: 1, name: "Settings" })
    ).toBeFocused();
    // The item focus was on went with its menu: focus comes back to the menu's
    // trigger
    await page.keyboard.press("Escape");
    await expect(account(page)).toBeFocused();
  });

  test("client-v2-layout: A tooltip open at ⌘, closes as the settings open", async ({
    seededPage: page,
  }) => {
    // The rail's tooltips name its buttons, and portal to `body` too
    await page.setViewportSize(TABLET);
    await nav(page)
      .locator('[data-slot="sidebar-footer"]')
      .getByRole("button", { name: /^Cluster: / })
      .hover();
    // The DS tooltip's popup has no `tooltip` role: find it by its words
    const tooltip = page.getByText(/^Devnet · /);
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Comma");
    await expect(settingsPage(page)).toBeVisible();
    await expect(tooltip).toHaveCount(0);
  });

  test("client-v2-layout: Escape in a dialog opened from the settings closes only the dialog", async ({
    seededPage: page,
  }) => {
    await page.locator("[data-settings-trigger]").first().click();
    await settingsPage(page)
      .getByRole("button", { name: "From GitHub" })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(settingsPage(page)).toBeVisible();

    // ⌘, closes the settings, and the dialog that belongs to them with them
    await settingsPage(page)
      .getByRole("button", { name: "From GitHub" })
      .click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Comma");
    await expect(settingsPage(page)).toHaveCount(0);
    await expect(dialog).toBeHidden();
  });
});

// HOO-2059 saw the stage tabs' "Interact" draw over the old overlay's title,
// and HOO-2058 a grey block over the editor, both at 1440 by 900
test.describe("the settings page at 1440 by 900", () => {
  test.use({ viewport: WIDE_DESK });

  test("client-v2-layout: Nothing draws over the settings", async ({
    seededPage: page,
  }) => {
    await page.locator("[data-settings-trigger]").first().click();
    const heading = settingsPage(page).getByRole("heading", {
      level: 1,
      name: "Settings",
    });
    // What the user sees at a point is the page, not the app beneath it
    const onTop = () =>
      heading.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(
          r.x + r.width / 2,
          r.y + r.height / 2
        );
        const middle = document.elementFromPoint(
          window.innerWidth / 2,
          window.innerHeight / 2
        );
        const settingsRegion = el.closest(
          '[role="region"][aria-label="Settings"]'
        );
        return hit === el && !!settingsRegion?.contains(middle);
      });

    // Light as a user who picked it before it left the select (HOO-2695)
    for (const theme of ["Dark", "Light"]) {
      if (theme === "Light") {
        await page.evaluate(() => localStorage.setItem("theme", "Light"));
        // A click while the app boots again hangs in Firefox on a loaded
        // runner: the page takes it only once its main thread is free
        await reloadAndBoot(page);
        await page.locator("[data-settings-trigger]").first().click();
        await expect
          .poll(() =>
            page.evaluate(() =>
              document.documentElement.classList.contains("dark")
            )
          )
          .toBe(false);
      }
      await expect(page.locator("#flow-stage-tab-interact")).toBeHidden();
      await expect(page.locator(".monaco-editor").first()).toBeHidden();
      // Keep the heading in view whatever the page scrolled to
      await heading.scrollIntoViewIfNeeded();
      expect(await onTop(), theme).toBe(true);
    }
  });
});

test("client-v2-layout: The settings page on a phone", async ({ page }) => {
  await seedThenResize(page, PHONE);
  await openPhoneMenu(page);
  await page
    .getByRole("region", { name: "Navigation" })
    .getByRole("button", { name: /^Change cluster/ })
    .click();

  const bar = page.getByTestId("settings-bar");
  await expect(
    bar.getByRole("heading", { level: 1, name: "Settings" })
  ).toBeVisible();
  await expect(sectionList(page)).toHaveCount(0);
  await bar.getByRole("button", { name: "Back to app" }).click();
  await expect(settingsPage(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Work" })).toBeInViewport();
});
