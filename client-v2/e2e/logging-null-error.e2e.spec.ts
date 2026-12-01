import type { Page } from "@playwright/test";

import {
  expect,
  json,
  LONG,
  seedWorkspace,
  stubSignedIn,
  test,
} from "./fixtures";

/**
 * What the page's logger prints for a failure that carries `null` instead of
 * an `Error` (HOO-3021). Each one reached Sentry as "Error: null"; the logger
 * now names who logged it, and persistence diagnostics name what failed.
 */

/** A made-up id of a project the account lists and then answers 404 for */
const GONE = "00000000-0000-4000-8000-000000000404";

/**
 * The messages of the errors the page logs under a namespace from now on,
 * read from the `Error` the console provider prints after the `[ns]` tag
 */
const errorsLoggedFor = (page: Page) => (ns: string) => {
  const messages: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const [tag, ...rest] = message.args();
    void (async () => {
      if ((await tag?.jsonValue().catch(() => undefined)) !== `[${ns}]`) {
        return;
      }
      for (const arg of rest) {
        const text = await arg
          .evaluate((value) =>
            value instanceof Error ? value.message : undefined
          )
          // The page navigated or closed before the read: nothing to record
          .catch(() => undefined);
        if (text !== undefined) messages.push(text);
      }
    })();
  });
  return messages;
};

test("client-v2-logging: A null error is logged", async ({ page }) => {
  test.setTimeout(120_000);
  await seedWorkspace(page);
  const errors = errorsLoggedFor(page)("editor:editor");

  // Every IndexedDB transaction from now on aborts. An aborted transaction
  // rejects lightning-fs's write with `transaction.error`, which is null, as
  // the iOS in-app browsers did (SOLANA-PLAYGROUND-1F)
  await page.evaluate(() => {
    const open = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      ...args: Parameters<IDBDatabase["transaction"]>
    ) {
      const transaction = open.apply(this, args);
      queueMicrotask(() => transaction.abort());
      return transaction;
    };
  });

  // The editor saves its tabs every 5 s and logs the failed save
  await expect
    .poll(() => errors, LONG)
    .toContain("editor:editor logged null instead of an Error");
});

test("client-v2-logging: A promise rejects with null and nothing catches it", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seedWorkspace(page);
  const errors = errorsLoggedFor(page)("logger:global");

  await page.evaluate(() => {
    // eslint-disable-next-line prefer-promise-reject-errors, unicorn/no-null -- the rejection under test
    void Promise.reject(null);
  });

  await expect
    .poll(() => errors, LONG)
    .toContain("a promise rejected with null and nothing caught it");
});

test("client-v2-logging: A fetched project is gone", async ({ page }) => {
  test.setTimeout(120_000);
  await stubSignedIn(page.context());
  // Registered after the stub's own, so it answers first: the account lists
  // a project, then answers 404 for it
  await page.route("**/api/projects*", (route) => {
    const request = route.request();
    if (request.method() !== "GET") return route.fallback();
    const id = new URL(request.url()).searchParams.get("id");
    if (id === GONE) {
      return route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: "Not found" }),
      });
    }
    if (id) return route.fallback();
    return json(route, {
      projects: [
        {
          id: GONE,
          name: "gone-project",
          kind: "project",
          updatedAt: new Date().toISOString(),
        },
      ],
    });
  });
  const errors = errorsLoggedFor(page)("persistence:diagnostics");

  // The first reconcile imports the account's project this device lacks
  await page.goto("/");

  await expect
    .poll(() => errors, LONG)
    .toContain(`fetch project ${GONE}: HTTP 404`);
});
