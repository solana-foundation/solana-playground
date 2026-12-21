import type { Locator, Page } from "@playwright/test";

import {
  consoleTrigger,
  expect,
  grantClipboard,
  seedWorkspace,
  test,
} from "./fixtures";

type AssistantWindow = Window & {
  __pgAssistant?: {
    startAssistantMessage: () => string;
    appendToAssistantMessage: (id: string, delta: string) => void;
  };
};

const CODE = "anchor build\nanchor deploy";

/** Longer than a toast takes to appear once it is raised */
const TOAST_RENDER_MS = 1000;

/** What the build server answers for a clean build */
const BUILT = JSON.stringify({ stderr: "", uuid: "e2e-build", idl: null });

/**
 * The brand button at rest, on the page itself rather than in a dialog: the
 * Build stage's Continue to Deploy, after a build the stub answers. The stage
 * is on the design system, where the old ring pill is the DS primary `Button`
 * (still `data-slot="brand-button"`), filled with the brand colour.
 */
const ringAction = async (page: Page) => {
  await page.route("**/build", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: BUILT,
    })
  );
  await page.locator("#flow-stage-tab-build").click();
  await page.getByRole("button", { name: "Build", exact: true }).click();
  return page.locator(
    '[data-slot="brand-button"][data-variant="primary"]:visible',
    {
      hasText: /Deploy/,
    }
  );
};

/**
 * The WCAG contrast ratio of a button's label against its resting fill.
 *
 * The fill is the button's own background colour, which the label sits on.
 */
const restingContrast = (button: Locator) =>
  button.evaluate((el) => {
    const fill = getComputedStyle(el).backgroundColor;
    const label = getComputedStyle(el).color;

    // A computed colour can be `oklch()`: the canvas reads any CSS colour
    // back as bytes
    const toRgb = (color: string) => {
      const ctx = document.createElement("canvas").getContext("2d");
      if (!ctx) throw new Error("no 2d canvas");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    const luminance = (color: string) => {
      const [r, g, b] = toRgb(color);
      const [lr, lg, lb] = [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };
    const [hi, lo] = [luminance(label), luminance(fill)].sort((a, b) => b - a);
    return { label, fill, ratio: (hi + 0.05) / (lo + 0.05) };
  });

test.describe("client-v2-buttons", () => {
  test("client-v2-buttons: Copying a code block", async ({
    seededPage: page,
    context,
  }) => {
    test.setTimeout(120_000);
    await grantClipboard(context);

    // An assistant reply is rendered by `components/Markdown`, which draws
    // fenced code through `components/CodeBlock`. Sending a message for real
    // would need a model, so the reply is written into the store directly.
    await page.evaluate(
      ({ code }) => {
        const store = (window as AssistantWindow).__pgAssistant;
        if (!store) throw new Error("assistant store not exposed");
        const id = store.startAssistantMessage();
        store.appendToAssistantMessage(
          id,
          "Run:\n\n```sh\n" + code + "\n```\n"
        );
      },
      { code: CODE }
    );

    const block = page.locator("pre", { hasText: "anchor build" }).first();
    await expect(block).toBeVisible();

    // The button shows on hover only
    const copy = page.locator('[data-slot="copy-button"]').first();
    await block.hover();
    await copy.click();

    // The button keeps its name; a live region says it, and the tooltip shows it
    await expect(
      page.locator('[aria-live="polite"]').filter({ hasText: "Copied" })
    ).toHaveCount(1);
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    // Markdown hands the block its code with the fence's closing newline
    expect(copied.trimEnd()).toBe(CODE);
  });

  test("client-v2-buttons: A refused clipboard is not reported as copied", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // An init script runs only in documents loaded after it is added, so it
    // goes in before seedWorkspace's navigation; that is why this test seeds
    // its own page instead of taking seededPage
    await page.addInitScript(() => {
      navigator.clipboard.writeText = () =>
        Promise.reject(new DOMException("denied", "NotAllowedError"));
    });
    const logged: string[] = [];
    page.on("console", (message) => logged.push(message.text()));

    await seedWorkspace(page);
    await page.waitForFunction(
      () => !!(window as AssistantWindow).__pgAssistant
    );
    await page.evaluate(() => {
      const store = (window as AssistantWindow).__pgAssistant;
      if (!store) throw new Error("Expected the assistant store on window");
      const id = store.startAssistantMessage();
      store.appendToAssistantMessage(id, "Run:\n\n```sh\nanchor build\n```\n");
    });

    const block = page.locator("pre", { hasText: "anchor build" }).first();
    await expect(block).toBeVisible();
    const copy = page.locator('[data-slot="copy-button"]').first();
    await block.hover();
    await copy.click();

    // The refusal is logged under ui:button, and the button never claims
    // the copy happened. The label is read once, right after the log: a
    // retrying matcher would wait out the Copied timer and pass anyway
    await expect
      .poll(() => logged.some((l) => l.includes("[ui:button]")))
      .toBe(true);
    expect(await copy.getAttribute("aria-label")).toBe("Copy");
    // The user hears what did not happen, never the raw refusal
    await expect(page.getByText("Could not copy.")).toBeVisible();
    await expect(page.getByText("denied")).toHaveCount(0);
  });

  test("client-v2-buttons: A failure the terminal printed is shown once", async ({
    seededPage: page,
  }) => {
    test.setTimeout(120_000);
    await page.route("**/build", (route) =>
      route.fulfill({ status: 500, body: "boom" })
    );
    const logged: string[] = [];
    page.on("console", (message) => logged.push(message.text()));

    const drawer = consoleTrigger(page);
    if ((await drawer.getAttribute("aria-expanded")) !== "true") {
      await drawer.click();
    }
    await page.locator("#flow-stage-tab-build").click();
    await page.getByRole("button", { name: "Build", exact: true }).click();

    // The console says it; a toast would say it a second time. The button's
    // onError logs before it would raise the toast, so the count is taken
    // once that log is in and the toast has had time to render. It is read
    // once: a retrying matcher passes falsely, either before a toast mounts
    // or after it has dismissed itself
    await expect(page.locator(".xterm-rows").first()).toContainText(
      /Process error: .*Server request failed/
    );
    await expect
      .poll(() => logged.some((l) => l.includes("[ui:button]")))
      .toBe(true);
    await page.waitForTimeout(TOAST_RENDER_MS);
    expect(await page.locator("[data-pg-toast]").count()).toBe(0);
  });

  test("client-v2-buttons: A failed build is told once, by the Build stage", async ({
    seededPage: page,
  }) => {
    test.setTimeout(120_000);
    // The build server never answers: Spec 08's BUILD-04
    await page.route("**/build", (route) => route.abort("connectionrefused"));

    const drawer = consoleTrigger(page);
    if ((await drawer.getAttribute("aria-expanded")) === "true") {
      await drawer.click();
    }
    await expect(drawer).toHaveAttribute("aria-expanded", "false");
    await page.locator("#flow-stage-tab-build").click();
    await page.getByRole("button", { name: "Build", exact: true }).click();

    // The console is folded, but the stage itself says the build failed
    await expect(
      page.getByRole("heading", { name: "Build did not start" })
    ).toBeVisible();
    await page.waitForTimeout(TOAST_RENDER_MS);
    expect(await page.locator("[data-pg-toast]").count()).toBe(0);
  });

  test("build-server-access: Signed out", async ({ seededPage: page }) => {
    test.setTimeout(120_000);
    // What /api/build-server answers a caller with no GitHub session (HOO-2422)
    await page.route("**/build", (route) =>
      route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          error: "Sign in with GitHub to build.",
          reason: "signed-out",
        }),
      })
    );

    const drawer = consoleTrigger(page);
    if ((await drawer.getAttribute("aria-expanded")) !== "true") {
      await drawer.click();
    }
    await page.locator("#flow-stage-tab-build").click();
    await page.getByRole("button", { name: "Build", exact: true }).click();

    await expect(
      page.getByRole("heading", { name: "Sign in with GitHub to build" })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Sign in with GitHub" }).first()
    ).toBeVisible();
    await expect(page.locator(".xterm-rows").first()).toContainText(
      "Sign in with GitHub to build."
    );
    // Not a failed build: no process error, no red result, one action
    await expect(page.locator(".xterm-rows").first()).not.toContainText(
      "Process error"
    );
    await expect(
      page.getByText("Sign in to build", { exact: true })
    ).toBeVisible();
    await expect(page.getByText("Build failed")).toHaveCount(0);
    await page.waitForTimeout(TOAST_RENDER_MS);
    expect(await page.locator("[data-pg-toast]").count()).toBe(0);
  });

  test("client-v2-buttons: Build cannot be started twice", async ({
    seededPage: page,
  }) => {
    test.setTimeout(120_000);
    let builds = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/build", async (route) => {
      builds += 1;
      await held;
      await route.fulfill({
        contentType: "application/json",
        body: BUILT,
      });
    });

    await page.locator("#flow-stage-tab-build").click();
    const stage = page.locator("#flow-stage-panel-build");
    // From the keyboard, so the test sees where focus goes (HOO-2648)
    await stage.getByRole("button", { name: "Build", exact: true }).focus();
    await page.keyboard.press("Enter");

    // While the run is in flight the surface shows its progress and Stop in
    // the button's place (DES-199, HOO-2648)
    await expect(
      stage.getByRole("heading", { name: "Building…" })
    ).toBeVisible();
    await expect(
      stage.locator('[data-slot="stage-empty-progress"]')
    ).toBeVisible();
    await expect(stage.getByRole("status")).toHaveText(
      /^Compiling on the build server\./
    );
    // Focus went from Build to Stop, never to the page
    await expect(stage.getByRole("button", { name: "Stop" })).toBeFocused();
    // Nothing on the stage can start a second build: Stop and the log are
    // all it holds. Tab to "Show full log" and press it: no second request
    await expect(stage.getByRole("button")).toHaveText([
      "Stop",
      "Show full log",
    ]);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(
      stage.getByRole("heading", { name: "Building…" })
    ).toBeVisible();

    release();
    await expect(page.getByText("Build succeeded")).toBeVisible();
    expect(builds).toBe(1);
  });

  test("client-v2-buttons: A first build stops from the stage", async ({
    seededPage: page,
  }) => {
    test.setTimeout(120_000);
    let builds = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // A build server that hangs, then answers after the stop
    await page.route("**/build", async (route) => {
      builds += 1;
      await held;
      await route
        .fulfill({
          contentType: "application/json",
          body: BUILT,
        })
        // The stop aborted the request, so the page may no longer take
        // this reply; what the page shows afterwards is the assertion
        .catch(() => undefined);
    });

    await page.locator("#flow-stage-tab-build").click();
    const stage = page.locator("#flow-stage-panel-build");
    await stage.getByRole("button", { name: "Build", exact: true }).click();
    await expect(
      stage.getByRole("heading", { name: "Building…" })
    ).toBeVisible();

    await stage.getByRole("button", { name: "Stop" }).click();

    // Back to how it was, with no failure card, focus on the title
    await expect(
      stage.getByRole("heading", { name: "Nothing built yet" })
    ).toBeFocused();
    await expect(
      stage.getByRole("button", { name: "Build", exact: true })
    ).toBeEnabled();
    await expect(stage.getByRole("alert")).toHaveCount(0);

    // The late reply is dropped: the stage stays as it was
    release();
    await page.waitForTimeout(500);
    await expect(
      stage.getByRole("heading", { name: "Nothing built yet" })
    ).toBeVisible();
    expect(builds).toBe(1);
  });

  test("client-v2-buttons: The Build stage offers Deploy as a brand button", async ({
    seededPage: page,
  }) => {
    test.setTimeout(120_000);
    await page.route("**/build", (route) =>
      route.fulfill({
        contentType: "application/json",
        body: BUILT,
      })
    );

    await page.locator("#flow-stage-tab-build").click();
    await page.getByRole("button", { name: "Build", exact: true }).click();

    // A view shows at most one brand button
    const brand = page
      .locator('[role="tabpanel"][aria-labelledby="flow-stage-tab-build"]')
      .locator('[data-slot="brand-button"]:visible');
    await expect(brand).toHaveCount(1);
    await expect(brand).toHaveText(/Deploy/);

    // Page-wide, that is the stage's Deploy: the assistant beside the stage
    // has none (Connect a model's action is its dialog's submit), and a brand
    // button anywhere else is a stray
    const everywhere = page.locator('[data-slot="brand-button"]:visible');
    await expect(everywhere).toHaveCount(1);
    await expect(everywhere).toHaveText([/Deploy/]);
  });

  test("client-v2-buttons: The ring brand button's label reads in the light theme", async ({
    seededPage: page,
  }) => {
    test.setTimeout(120_000);
    // The product does not follow the OS, so the theme is picked the way a
    // returning user's is: from storage
    await page.evaluate(() => localStorage.setItem("theme", "Light"));
    await page.reload();
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.classList.contains("dark"))
      )
      .toBe(false);

    // At rest the label must read on the brand fill
    const action = await ringAction(page);
    await expect(action).toBeVisible();
    await page.mouse.move(0, 0);
    const { ratio } = await restingContrast(action);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  test("client-v2-buttons: The ring brand button's label reads in the dark theme", async ({
    seededPage: page,
  }) => {
    test.setTimeout(120_000);
    const action = await ringAction(page);
    await expect(action).toBeVisible();
    await page.mouse.move(0, 0);
    const { ratio } = await restingContrast(action);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
});
