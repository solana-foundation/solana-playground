import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Page } from "@playwright/test";

import {
  currentProject,
  expect,
  LONG,
  newProjectPage,
  startProject,
  test,
} from "./fixtures";

/**
 * A browser that blocks site data throws a SecurityError on the first read of
 * `window.localStorage` (HOO-3213, Sentry SOLANA-PLAYGROUND-4X), which left
 * the page blank. `shared/lib/storage-fallback` puts an empty storage that
 * refuses writes in its place, before any module reads it.
 */

/** Makes both storages throw on access, as Chrome does with site data blocked */
const blockStorage = (page: Page) =>
  page.addInitScript(() => {
    const denied = () => {
      throw new DOMException(
        "Failed to read the 'localStorage' property from 'Window': Access is denied for this document.",
        "SecurityError"
      );
    };
    for (const name of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(window, name, { configurable: true, get: denied });
    }
  });

/**
 * Makes `indexedDB.open` throw a SecurityError at the call, the synchronous
 * refusal `openDatabase` names. Chrome refuses later instead; the case run in
 * Chromium's own setting at the end of this file covers that (HOO-3243).
 */
const blockIndexedDb = (page: Page) =>
  page.addInitScript(() => {
    const denied = () => {
      throw new DOMException(
        "Failed to execute 'open' on 'IDBFactory': access to the Indexed Database API is denied in this context.",
        "SecurityError"
      );
    };
    IDBFactory.prototype.open = denied;
    IDBFactory.prototype.deleteDatabase = denied;
  });

test("storage-fallback: A project can be made where IndexedDB refuses the open at the call", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) =>
    errors.push(`${error.name}: ${error.message}`)
  );
  // IndexedDB alone: with `localStorage` blocked too, `openDatabase` refuses
  // before it calls the open, and this would test that path again
  await blockIndexedDb(page);

  await page.goto("/");

  // The files are kept in memory, so a project can still be made and edited
  await startProject(page, "blocked", LONG);
  await expect(currentProject(page)).toContainText("blocked", LONG);
  await expect(
    page.locator(".monaco-editor .view-lines").first()
  ).toContainText("declare_id!", LONG);
  expect(errors).toEqual([]);
});

/**
 * Makes every IndexedDB open fail as Chrome's does on a full disk (HOO-3109,
 * Sentry SOLANA-PLAYGROUND-46 to -4A): late, through `onerror`. A stub, as no
 * browser here can be given a full disk.
 */
const fillDisk = (page: Page) =>
  page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      const request = new EventTarget() as IDBOpenDBRequest;
      Object.assign(request, {
        error: new DOMException(
          "Encountered full disk while opening backing store for indexedDB.open.",
          "QuotaExceededError"
        ),
      });
      queueMicrotask(() => {
        const event = new Event("error");
        request.onerror?.(event);
        request.dispatchEvent(event);
      });
      return request;
    };
  });

test("storage-fallback: A project can be made on a full disk, and the user is told it is not saved", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) =>
    errors.push(`${error.name}: ${error.message}`)
  );
  await fillDisk(page);

  await page.goto("/");

  await expect(
    page.getByText("This browser is out of storage space", {
      exact: false,
    })
  ).toBeVisible(LONG);
  await startProject(page, "full", LONG);
  await expect(currentProject(page)).toContainText("full", LONG);
  await expect(
    page.locator(".monaco-editor .view-lines").first()
  ).toContainText("declare_id!", LONG);
  expect(errors).toEqual([]);
});

test("storage-fallback: Files stay usable when the disk fills under an open page", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) =>
    errors.push(`${error.name}: ${error.message}`)
  );
  await page.goto("/");
  await startProject(page, "before", LONG);
  await expect(currentProject(page)).toContainText("before", LONG);

  // From here every write is refused, as a full disk refuses it
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("", "QuotaExceededError");
    };
  });
  const goHome = () =>
    page
      .locator('[data-sidebar="menu-button"]')
      .filter({ hasText: /^Home$/ })
      .click();
  await goHome();
  await startProject(page, "after", LONG);
  await expect(currentProject(page)).toContainText("after", LONG);
  await expect(
    page.getByText("This browser is out of storage space")
  ).toBeVisible(LONG);

  // lightning-fs saves its tree half a second after the last call, and a save
  // that failed there would fail every later read
  await page.waitForTimeout(1500);
  await page
    .locator('[data-sidebar="menu-button"]')
    .filter({ hasText: /^before$/ })
    .click();
  await expect(currentProject(page)).toContainText("before", LONG);
  await expect(
    page.locator(".monaco-editor .view-lines").first()
  ).toContainText("declare_id!", LONG);
  expect(errors).toEqual([]);
});

test("storage-fallback: The app starts where the browser blocks localStorage", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) =>
    errors.push(`${error.name}: ${error.message}`)
  );
  await blockStorage(page);

  await page.goto("/new");

  await expect(newProjectPage(page)).toBeVisible(LONG);
  // The stand-in refuses a write the way the blocked storage did, so a
  // writer that tells the user nothing was saved still does
  expect(
    await page.evaluate(() => {
      try {
        localStorage.setItem("e2e", "lost");
        return "kept";
      } catch (error) {
        return (error as DOMException).name;
      }
    })
  ).toBe("SecurityError");
  // Any uncaught error, not only the SecurityError: a fallback can fail differently
  expect(errors).toEqual([]);
});

// The writer whose refusal matters most: a stand-in that accepted the write
// would start analytics on a choice that is gone on reload. Here, not in the
// consent suite, because its tests each name a scenario of the
// `analytics-consent` spec, which has none for blocked storage
test("storage-fallback: Allowing analytics where the browser cannot save the choice", async ({
  page,
}) => {
  const gtag: string[] = [];
  page.on("request", (request) => {
    if (/googletagmanager\.com\/gtag\/js/.test(request.url())) {
      gtag.push(request.url());
    }
  });
  await page.route(/googletagmanager\.com|google-analytics\.com/, (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" })
  );
  await blockStorage(page);
  await page.goto("/new");
  // The banner renders before the lazy app, which hosts the toasts: a click
  // that lands first is answered with nothing to show the toast in
  await expect(newProjectPage(page)).toBeVisible(LONG);

  await page
    .getByRole("region", { name: "Analytics consent" })
    .getByRole("button", { name: "Allow" })
    .click();

  // The choice is not saved, so analytics stays off and the user is told
  await expect(
    page.getByText("Couldn't save your choice, so analytics stays off.")
  ).toBeVisible(LONG);
  expect(gtag).toEqual([]);
});

/**
 * Chromium with the browser's own "block site data" setting, not a stub: its
 * IndexedDB fails late, as "The user denied permission to access the
 * database", and its Web Locks reject with "The request was denied", which
 * no stub here imitated before (HOO-3243). Only the full Chromium build reads
 * a profile's content settings; the headless shell ignores them.
 */
test("storage-fallback: A project can be made in Chromium set to block site data", async ({
  browserName,
}, testInfo) => {
  test.skip(browserName !== "chromium", "a Chromium profile setting");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pg-blocked-"));
  fs.mkdirSync(path.join(profile, "Default"));
  fs.writeFileSync(
    path.join(profile, "Default", "Preferences"),
    JSON.stringify({
      profile: { default_content_setting_values: { cookies: 2 } },
    })
  );
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    baseURL: testInfo.project.use.baseURL,
  });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) =>
      errors.push(`${error.name}: ${error.message}`)
    );

    await page.goto("/");
    // The setting took: the page's storage is the stand-in that refuses writes
    expect(
      await page.evaluate(() => {
        try {
          localStorage.setItem("e2e", "lost");
          return "kept";
        } catch (error) {
          return (error as DOMException).name;
        }
      })
    ).toBe("SecurityError");

    await startProject(page, "blocked", LONG);
    await expect(currentProject(page)).toContainText("blocked", LONG);
    await expect(
      page.locator(".monaco-editor .view-lines").first()
    ).toContainText("declare_id!", LONG);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
