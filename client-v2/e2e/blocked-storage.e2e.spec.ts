import type { Page } from "@playwright/test";

import { expect, LONG, newProjectPage, test } from "./fixtures";

/**
 * A browser that blocks site data throws a SecurityError on the first read of
 * `window.localStorage` (HOO-3213, Sentry SOLANA-PLAYGROUND-4X), which left
 * the page blank. `shared/lib/blocked-storage` puts a storage that lasts
 * until the page closes in its place, before any module reads it.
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

test("blocked-storage: The app starts where the browser blocks localStorage", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) =>
    errors.push(`${error.name}: ${error.message}`)
  );
  await blockStorage(page);

  await page.goto("/new");

  await expect(newProjectPage(page)).toBeVisible(LONG);
  // The stand-in keeps what the page writes for as long as it is open
  expect(
    await page.evaluate(() => {
      localStorage.setItem("e2e", "kept");
      return localStorage.getItem("e2e");
    })
  ).toBe("kept");
  // Any uncaught error, not only the SecurityError: a fallback can fail differently
  expect(errors).toEqual([]);
});
