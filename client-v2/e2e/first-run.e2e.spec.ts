import type { Page } from "@playwright/test";

import { DESK, PHONE } from "../src/test-utils/fixtures/viewports";
import {
  expect,
  filesToggle,
  home,
  homeRegion,
  LONG,
  seedWorkspace,
  test,
} from "./fixtures";

/** The navigation's Home, which brings Home back over an open project */
const navHome = (page: Page) =>
  page
    .locator('[data-slot="sidebar"]')
    // Exact: the logo is "Go to Home", in the same sidebar
    .getByRole("button", { name: "Home", exact: true });

/**
 * Answers every build with success and counts them: the example's build is
 * the only one any of these flows may start on its own
 */
const countBuilds = async (page: Page) => {
  const builds: string[] = [];
  await page.route("**/build", (route) => {
    builds.push(route.request().url());
    return route.fulfill({
      contentType: "application/json",
      // eslint-disable-next-line unicorn/no-null -- the stubbed build response is wire JSON, where `null` means no IDL
      body: JSON.stringify({ stderr: "", uuid: "e2e-build", idl: null }),
    });
  });
  return builds;
};

test.describe("on a desktop window", () => {
  test.use({ viewport: DESK });

  test("client-v2-first-run: First visit on desktop", async ({ page }) => {
    await page.goto("/");
    await expect(home(page)).toBeVisible();

    const example = homeRegion(page).getByRole("region", {
      name: "Try an example",
    });
    await expect(example).toContainText(
      "This program saves a number in an account and writes it to the logs."
    );
    await expect(example.getByRole("button", { name: "Run it" })).toBeVisible();
    await expect(
      homeRegion(page).getByRole("region", {
        name: "Pick up where you left off",
      })
    ).toHaveCount(0);
  });

  test("client-v2-first-run: First press", async ({ page }) => {
    const builds = await countBuilds(page);
    await page.goto("/");
    // A real first visitor has no saved layout; the suite's profile keeps
    // the tree docked (`playwright.config`), and is applied once, so a reload
    // stays clear
    await page.evaluate(() => localStorage.removeItem("layout"));
    await page.reload();
    await homeRegion(page).getByRole("button", { name: "Run it" }).click();

    await expect(home(page)).toBeHidden(LONG);
    await expect(
      page.getByRole("heading", { level: 3, name: "Ask about anchor-example" })
    ).toBeVisible(LONG);
    await expect(
      page.getByRole("button", { name: "Continue to Deploy" })
    ).toBeVisible(LONG);
    expect(builds).toHaveLength(1);

    // A reload keeps the example and starts no second build
    await page.reload();
    await expect(filesToggle(page)).toBeVisible(LONG);
    await expect(
      page.getByRole("heading", { level: 3, name: "Ask about anchor-example" })
    ).toBeVisible();
    // A first visit docks the tree, but at 1280 the code area is too narrow
    // to give it a column: it waits in its dropdown, closed
    await expect(filesToggle(page)).toHaveAttribute("aria-pressed", "false");
    expect(builds).toHaveLength(1);
  });

  test("client-v2-first-run: Return visit on desktop", async ({ page }) => {
    const builds = await countBuilds(page);
    await seedWorkspace(page, "counter");
    await navHome(page).click();
    await expect(home(page)).toBeVisible();

    const recent = homeRegion(page).getByRole("region", {
      name: "Pick up where you left off",
    });
    await expect(recent.getByRole("button")).toHaveCount(1);
    await expect(
      recent.getByRole("button", { name: "Open counter" })
    ).toBeVisible();
    await expect(
      homeRegion(page).getByRole("region", { name: "Try an example" })
    ).toHaveCount(0);

    await recent.getByRole("button", { name: "Open counter" }).click();
    await expect(home(page)).toBeHidden();
    expect(builds).toHaveLength(0);
  });

  test("client-v2-first-run: Past a minute", async ({ page }) => {
    await page.clock.install();
    // A build that never answers, so the stage stays on "Building…"
    await page.route("**/build", () => undefined);
    await page.goto("/");
    await homeRegion(page).getByRole("button", { name: "Run it" }).click();
    await expect(page.getByRole("heading", { name: "Building…" })).toBeVisible(
      LONG
    );

    await page.clock.runFor(61_000);
    await expect(
      page.getByText("First builds take longer. This one is running.")
    ).toBeVisible();
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE });

  test("client-v2-first-run: Phone, first visit", async ({ page }) => {
    await page.goto("/");
    await expect(home(page)).toBeVisible();

    const starts = homeRegion(page)
      .getByRole("navigation", { name: "Quick start" })
      .getByRole("button");
    // The library is a row of its own after the three quick starts
    await expect(starts).toHaveCount(4);
    await expect(starts.first()).toContainText("Try an example");
    await expect(starts.nth(1)).toContainText("New Anchor project");
    await expect(starts.nth(2)).toContainText(
      "Follow the Hello Anchor tutorial"
    );
    await expect(starts.nth(3)).toContainText("Browse tutorials");
  });
});

test.describe("when the account check fails", () => {
  test.use({ viewport: DESK });

  test("client-v2-first-run: Session read failed", async ({ page }) => {
    let failing = true;
    await page.route("**/api/auth/get-session", (route) =>
      failing
        ? route.fulfill({ status: 502, body: "bad gateway" })
        : route.fulfill({
            contentType: "application/json",
            // eslint-disable-next-line unicorn/no-null -- the stubbed auth route answers JSON `null`: nobody signed in
            body: JSON.stringify({ user: null }),
          })
    );
    await page.goto("/");
    await expect(home(page)).toBeVisible();
    await expect(
      homeRegion(page).getByRole("region", { name: "Try an example" })
    ).toHaveCount(0);

    // The check answers on its next re-read, two seconds on
    failing = false;
    await expect(
      homeRegion(page).getByRole("region", { name: "Try an example" })
    ).toBeVisible(LONG);
  });

  test("client-v2-first-run: Sign-in not configured", async ({ page }) => {
    await page.route("**/api/auth/get-session", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Authentication is not configured" }),
      })
    );
    await page.goto("/");
    await expect(
      homeRegion(page).getByRole("region", { name: "Try an example" })
    ).toBeVisible(LONG);
  });
});
