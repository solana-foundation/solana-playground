/**
 * The browser can delete the files database under an open page (site data
 * cleared, Safari's storage eviction), and another tab can then create it
 * afresh. The files backend refuses that database from then on, so nothing
 * the page writes is saved until a reload (HOO-3087). Every request fails the
 * same way, so the page tells the user once and reports once, here.
 */
import { createLogger } from "@/shared/lib/logger";

const log = createLogger("persistence:storage-lost");

/** What the notice says to everyone */
export const STORAGE_LOST_MESSAGE =
  "Your browser cleared this site's storage, so the open files are no longer being saved. Copy your work, then reload.";

/** What the notice adds for someone signed in */
export const STORAGE_LOST_SYNCED_MESSAGE =
  "Work synced to your account is safe.";

/** What shows the notice */
export type ShowStorageLostNotice = () => void;

/**
 * This page's progress: nothing lost yet, or the one notice owed or shown.
 * Both notice states are final for the page: only a reload brings the files
 * back.
 */
let state: "fine" | "notice-due" | "notice-shown" = "fine";
let show: ShowStorageLostNotice | undefined;

const showIfDue = () => {
  if (state !== "notice-due" || !show) return;
  state = "notice-shown";
  show();
};

/** A name and a message, when `error` has them as strings */
const detailsOf = (error: unknown) => {
  if (typeof error !== "object" || error === null) return {};
  const { name, message } = error as { name?: unknown; message?: unknown };
  return {
    ...(typeof name === "string" && { name }),
    ...(typeof message === "string" && { message }),
  };
};

/**
 * Records that the files database the page loaded is gone: the first call
 * reports it and shows the notice, or owes it until something registers to
 * show it; every later call does nothing. The logger reports no other copy
 * of these errors (`isStorageLost`).
 *
 * @param error what the backend refused the database with
 */
export const noticeStorageLost = (error: unknown) => {
  if (state !== "fine") return;
  state = "notice-due";
  log.warn("The files database was deleted under the open page", {
    report: true,
    context: detailsOf(error),
  });
  showIfDue();
};

/**
 * Registers what shows the notice; a notice already owed shows at once.
 * Returns the unregister.
 */
export const setStorageLostNotice = (next: ShowStorageLostNotice) => {
  show = next;
  showIfDue();
  return () => {
    if (show === next) show = undefined;
  };
};

/** Test seam: nothing lost, nothing registered */
export const resetStorageLost = () => {
  state = "fine";
  show = undefined;
};
