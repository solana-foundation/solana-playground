import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";

/** A page of the phone's pager, by its section's label */
type PhonePage = "Navigation" | "Work" | "Preview";

// Playwright 1.65 waits out `inert` instead of scrolling the pager to a target, so a phone test waits for the page to settle
export const waitForPhonePage = (page: Page, name: PhonePage) =>
  expect(page.getByRole("region", { name })).toBeInViewport({ ratio: 1 });

/** Taps Menu on a settled Work, and waits for the menu page to settle */
export const openPhoneMenu = async (page: Page) => {
  await waitForPhonePage(page, "Work");
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await waitForPhonePage(page, "Navigation");
};

/** Taps "Preview the build" on a settled Work, and waits for the preview to settle */
export const openPhonePreview = async (page: Page) => {
  await waitForPhonePage(page, "Work");
  await page.getByRole("button", { name: "Preview the build" }).click();
  await waitForPhonePage(page, "Preview");
};
