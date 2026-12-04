import type { Locator, Page } from "@playwright/test";

import { DOCK_DESK } from "../src/test-utils/fixtures/viewports";
import { expect, LONG, startProject, test } from "./fixtures";

// HOO-3023: Safari users lost every file write once the browser closed the
// app's IndexedDB connection under it. The files backend
// (`src/utils/explorer/idb-backend.ts`) now reopens and retries once, and
// refuses a database deleted under the page. Its unit tests run on
// fake-indexeddb; these run the same paths on WebKit, and check the error
// names the retry tells a lost connection by.
//
// Run on WebKit only: yarn test-e2e --project webkit e2e/idb-connection-loss-webkit.e2e.spec.ts

test.use({ viewport: DOCK_DESK });

/** The files database: lightning-fs's default for `new FS("solana-playground")` */
const DB_NAME = "solana-playground";

/** Same origin as the app, so its storage is reachable, without booting it */
const PROBE = "/__idb-connection-loss-probe";

const openProbe = async (page: Page) => {
  await page.route(`**${PROBE}`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<html></html>" })
  );
  await page.goto(PROBE);
};

/**
 * Before the app loads: `window.__closeNextFilesOpen = true` makes the next
 * open of the files database hand the app a connection that is already
 * closed, with no `close` event, which is how WebKit leaves a connection it
 * dropped while the page was in the background.
 */
const armConnectionCloser = (page: Page) =>
  page.addInitScript((name) => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (
      this: IDBFactory,
      ...args: Parameters<IDBFactory["open"]>
    ) {
      const request = open.apply(this, args);
      if (args[0] !== name) return request;
      // Registered before the app's `onsuccess`, so it runs first
      request.addEventListener("success", () => {
        const flags = window as unknown as { __closeNextFilesOpen?: boolean };
        if (!flags.__closeNextFilesOpen) return;
        flags.__closeNextFilesOpen = false;
        request.result.close();
      });
      return request;
    };
  }, DB_NAME);

const tree = (page: Page) => page.locator("#root-dir");
const item = (page: Page, name: string): Locator =>
  tree(page).getByText(name, { exact: true });

const PROJECT = "idb-connection-loss";

/** Creates a file in `src` through the explorer's menu */
const createFile = async (page: Page, name: string) => {
  await item(page, "src").click({ button: "right" });
  await page.getByRole("menuitem", { name: /New File/ }).click();
  const input = tree(page).getByRole("textbox");
  await expect(input).toBeFocused();
  await input.fill(name);
  await page.keyboard.press("Enter");
  await expect(item(page, name)).toBeVisible();
};

/** A project created and saved, with lightning-fs idle, so its next call opens afresh */
const settledProject = async (page: Page) => {
  // The app's first load on WebKit takes most of the default 60 s
  test.setTimeout(180_000);
  await page.goto("/");
  await startProject(page, PROJECT, LONG);
  await expect(item(page, "lib.rs")).toBeVisible(LONG);
  // Past lightning-fs's 500 ms tree save and its idle close
  await page.waitForTimeout(1500);
};

/**
 * Leaves the app and reads the files database as it stands: whether it
 * exists, and, if so, whether its saved tree reaches each path
 */
const leaveAndRead = async (page: Page, paths: string[]) => {
  await openProbe(page);
  return page.evaluate(
    async ({ name, wanted }) => {
      const db = await new Promise<IDBDatabase | undefined>(
        (resolve, reject) => {
          const request = indexedDB.open(name);
          // No database: abort, so reading it does not create one
          request.onupgradeneeded = () => request.transaction?.abort();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () =>
            request.error?.name === "AbortError"
              ? resolve(undefined)
              : reject(request.error);
        }
      );
      if (!db) return { exists: false, reaches: [] as boolean[] };
      const storeName = db.objectStoreNames[0];
      if (!storeName) {
        db.close();
        return { exists: true, reaches: wanted.map(() => false) };
      }
      const root = await new Promise<unknown>((resolve, reject) => {
        const request = db
          .transaction(storeName, "readonly")
          .objectStore(storeName)
          .get("!root");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      db.close();
      // lightning-fs keeps the tree as nested maps, one per folder
      const reaches = (path: string) => {
        let node = (root as Map<string, unknown> | undefined)?.get("/");
        for (const part of path.split("/").filter(Boolean)) {
          if (!(node instanceof Map)) return false;
          node = node.get(part);
        }
        return node !== undefined;
      };
      return { exists: true, reaches: wanted.map(reaches) };
    },
    { name: DB_NAME, wanted: paths }
  );
};

const path = (...names: string[]) => ["", PROJECT].concat(names).join("/");

test("WebKit names the failures the retry tells a lost connection by", async ({
  page,
}) => {
  await openProbe(page);

  const facts = await page.evaluate(async () => {
    const open = (name: string) =>
      new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onupgradeneeded = () =>
          request.result.createObjectStore("store");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const nameOf = (run: () => unknown) => {
      try {
        run();
        return "no error";
      } catch (error) {
        return (error as Error).name;
      }
    };

    // A connection closed under the page: the next transaction throws
    const closed = await open("probe-closed");
    closed.close();
    const onClosed = nameOf(() => closed.transaction("store", "readwrite"));

    // An aborted transaction: what each error holds
    const aborted = await open("probe-aborted");
    const transaction = aborted.transaction("store", "readwrite");
    const request = transaction.objectStore("store").put(1, "key");
    const abortErrors = await new Promise<{
      transaction: string;
      request: string;
    }>((resolve) => {
      transaction.onabort = () =>
        resolve({
          transaction: transaction.error?.name ?? "none",
          request: request.error?.name ?? "none",
        });
      transaction.abort();
    });
    aborted.close();

    // A deletion while a connection is open: the connection is told first
    const held = await open("probe-deleted");
    // A deletion's `newVersion` is null; an upgrade's is a number
    const versionchange = new Promise<string>((resolve) =>
      held.addEventListener("versionchange", (event) => {
        held.close();
        resolve(event.newVersion === null ? "deletion" : "upgrade");
      })
    );
    const deleted = new Promise<string>((resolve) => {
      const deletion = indexedDB.deleteDatabase("probe-deleted");
      deletion.onsuccess = () => resolve("deleted");
      deletion.onblocked = () => resolve("blocked");
    });

    return {
      onClosed,
      abortErrors,
      newVersion: await versionchange,
      deletion: await deleted,
    };
  });

  // `isConnectionLost` (src/shared/lib/indexeddb-retry.ts) retries these
  expect(facts.onClosed).toBe("InvalidStateError");
  // An abort gives the transaction no error, which idb-keyval passed on as
  // `null`; the pending request carries `AbortError`
  expect(facts.abortErrors).toEqual({
    transaction: "none",
    request: "AbortError",
  });
  expect(facts.newVersion).toBe("deletion");
  expect(facts.deletion).toBe("deleted");
});

test("a file created after WebKit closed the connection is saved", async ({
  page,
}) => {
  await armConnectionCloser(page);
  await settledProject(page);

  await page.evaluate(() => {
    (
      window as unknown as { __closeNextFilesOpen: boolean }
    ).__closeNextFilesOpen = true;
  });
  await createFile(page, "after-close.rs");
  // Past the tree save, which runs on the reopened connection too
  await page.waitForTimeout(1500);

  expect(await leaveAndRead(page, [path("src", "after-close.rs")])).toEqual({
    exists: true,
    reaches: [true],
  });
});

test("a files database deleted under the page is let go and not recreated", async ({
  page,
}) => {
  await settledProject(page);
  // Right after a write, while lightning-fs still holds its connection
  await createFile(page, "before-delete.rs");

  const deletion = await page.evaluate(
    (name) =>
      new Promise<string>((resolve) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve("deleted");
        request.onblocked = () => resolve("blocked");
        request.onerror = () => resolve(`failed: ${request.error?.name}`);
      }),
    DB_NAME
  );
  expect(deletion).toBe("deleted");

  // The app's tree is still in memory; saving it would bring back a database
  // that lists files with no content
  await item(page, "src").click({ button: "right" });
  await page.getByRole("menuitem", { name: /New File/ }).click();
  await tree(page).getByRole("textbox").fill("after-delete.rs");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);

  expect(await leaveAndRead(page, [path("src", "lib.rs")])).toEqual({
    exists: false,
    reaches: [],
  });
});
