import type { Page } from "@playwright/test";

import { applyWrite, expect, json, LONG, settled, test } from "./fixtures";

/**
 * Two accounts, one browser, one tutorial. A tutorial's id comes from its
 * name, so the second account meets the first one's copy under the id it
 * needs. It is told that its work is not saved, and nothing uploads to it
 * (HOO-3157).
 */

const ID = "tut:hello-anchor";

type Files = Record<string, string>;

/** Who is signed in, and what each account's server copy of the tutorial is */
const serve = async (page: Page) => {
  const state = {
    user: "ada",
    held: {} as Record<string, { files: Files; updatedAt: string }>,
    writes: [] as string[],
  };
  let clock = 0;
  await page.route("**/api/auth/get-session", (r) =>
    json(r, {
      user: { id: state.user, name: state.user, login: state.user },
    })
  );
  await page.route("**/api/sync", (r) => json(r, { enabled: true, db: "ok" }));
  await page.route("**/api/conversations*", (r) => json(r, { items: [] }));
  await page.route("**/api/agent", (r) =>
    r.fulfill({ json: { configured: false } })
  );
  await page.route("**/api/projects*", (r) => {
    const { user, held } = state;
    if (r.request().method() === "PUT") {
      const { files } = applyWrite(held[user], r.request().postDataJSON());
      const updatedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock));
      held[user] = { files, updatedAt: updatedAt.toISOString() };
      state.writes.push(user);
      return json(r, { updatedAt: held[user].updatedAt });
    }
    const mine = held[user];
    const project = {
      id: ID,
      name: "Hello Anchor",
      kind: "tutorial",
      updatedAt: mine?.updatedAt,
    };
    if (!new URL(r.request().url()).searchParams.get("id")) {
      return json(r, { projects: mine ? [project] : [] });
    }
    return mine
      ? json(r, {
          project: {
            id: project.id,
            name: project.name,
            kind: project.kind,
            updatedAt: project.updatedAt,
            snapshot: { files: mine.files },
          },
        })
      : r.fulfill({ status: 404, json: {} });
  });
  return state;
};

const chat = (page: Page) =>
  page.getByRole("complementary", { name: "Tutorial chat" });
const startStep = (page: Page) =>
  chat(page).getByRole("button", { name: /Start step 1/ });
const code = (page: Page) => page.locator(".monaco-editor .view-lines").first();
const banner = (page: Page) => page.getByTestId("sync-banner");

/**
 * Start the first step and wait for its question. The lesson writes the step's
 * opening lines into the file before it asks, over anything typed meanwhile
 */
const start = async (page: Page) => {
  await startStep(page).click(LONG);
  await expect(
    chat(page).getByText("Which line writes to the program log?")
  ).toBeVisible(LONG);
};

/** Type a line at the top of the open file */
const write = async (page: Page, line: string) => {
  await code(page).click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type(`${line}\n`);
  await expect(code(page)).toContainText(line);
};

/** What the intro shows in the editor before Start */
const preview = /anchor_lang/;

const textOf = (held: { files: Files } | undefined) =>
  Object.values(held?.files ?? {}).join("\n");

/** Ada starts the tutorial and it is saved; then Bob has the browser */
const handOver = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const server = await serve(page);
  await page.goto("/tutorials/hello-anchor");
  await expect(code(page)).toContainText(preview, LONG);
  await start(page);
  await expect(code(page)).toBeVisible(LONG);
  await write(page, "// ada was here");
  await expect
    .poll(() => textOf(server.held.ada), LONG)
    .toContain("ada was here");
  await settled(page, server.writes);

  // Ada's session ended without a sign-out, and Bob signed in
  server.user = "bob";
  await page.reload();
  await expect(banner(page)).toContainText("Not saved to your account", LONG);
  return server;
};

test("client-v2-account: The second account opens the tutorial", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const server = await handOver(page);

  await expect(banner(page).getByRole("button")).toHaveCount(0);
  await write(page, "// bob was here");
  await settled(page, server.writes);
  expect(server.held.bob).toBeUndefined();
});

test("client-v2-account: The first account comes back", async ({ page }) => {
  test.setTimeout(240_000);
  const server = await handOver(page);

  server.user = "ada";
  await page.reload();
  await expect(code(page)).toContainText("ada was here", LONG);
  await expect(banner(page)).toHaveCount(0);
  await write(page, "// ada is back");
  await expect
    .poll(() => textOf(server.held.ada), LONG)
    .toContain("ada is back");
  expect(server.held.bob).toBeUndefined();
});
