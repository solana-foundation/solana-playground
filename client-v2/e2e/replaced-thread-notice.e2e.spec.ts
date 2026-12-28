import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { DOCK_DESK } from "../src/test-utils/fixtures/viewports";
import { currentProject, json, LONG } from "./fixtures";

test.use({ viewport: DOCK_DESK });

/**
 * HOO-1921: a tutorial restarted on device A deletes the conversation on the
 * account, and device B, which still holds it, finds out on its next upload
 * and moves to the account's. B says so; A, whose conversation is the true
 * one, says nothing; and the account never receives the notice.
 *
 * Signing in needs a live GitHub round trip, so, as in `account-sync`, the
 * account is a stub: one in-memory server both browsers talk to. A's restart
 * is what the server does with it -- the old thread tombstoned, a new one
 * holding A's first message.
 */

const TUTORIAL = {
  id: "tut:hello-anchor",
  name: "Hello Anchor",
  kind: "tutorial",
  updatedAt: "2026-03-01T00:00:00.000Z",
};

/** `THREAD_REPLACED` in the assistant store, which does not load under Node */
const THREAD_REPLACED =
  "This conversation was started again on another device, so this one now " +
  "shows that conversation.";

const RESTARTED_THREAD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SAID_ON_A = "asked after the restart on the other device";

interface Posted {
  threadId: string;
  items: { text?: string }[];
}

/** The account, as both browsers see it */
const makeServer = () => {
  const tombstoned = new Set<string>();
  const posted: Posted[] = [];
  let restarted = false;

  const restart = (oldThread: string) => {
    tombstoned.add(oldThread);
    restarted = true;
  };

  const attach = async (page: Page) => {
    await page.route("**/api/auth/get-session", (r) =>
      // eslint-disable-next-line unicorn/no-null -- the session endpoint's JSON has no undefined
      json(r, { user: { id: "u1", name: "Tester", image: null, login: "t" } })
    );
    await page.route("**/api/sync", (r) =>
      json(r, { enabled: true, db: "ok" })
    );
    await page.route("**/api/projects*", (r) => {
      if (r.request().method() === "PUT") {
        return json(r, { updatedAt: new Date().toISOString() });
      }
      const id = new URL(r.request().url()).searchParams.get("id");
      if (!id) return json(r, { projects: [TUTORIAL] });
      return json(r, {
        project: {
          id: TUTORIAL.id,
          name: TUTORIAL.name,
          kind: TUTORIAL.kind,
          updatedAt: TUTORIAL.updatedAt,
          snapshot: { files: { "src/lib.rs": "" } },
        },
      });
    });
    await page.route("**/api/conversations*", (r) => {
      const request = r.request();
      if (request.method() === "POST") {
        const body = request.postDataJSON() as Posted;
        if (tombstoned.has(body.threadId)) {
          return r.fulfill({
            status: 410,
            contentType: "application/json",
            body: JSON.stringify({ reason: "deleted", scope: "thread" }),
          });
        }
        posted.push(body);
        return json(r, {});
      }
      const params = new URL(request.url()).searchParams;
      // The account's threads: all of them at sign-in, one project's later
      if (!params.has("threadId")) {
        return json(r, {
          threads: restarted
            ? [{ id: RESTARTED_THREAD, projectId: TUTORIAL.id }]
            : [],
        });
      }
      if (restarted && params.get("threadId") === RESTARTED_THREAD) {
        return json(r, {
          items: [
            {
              kind: "user",
              id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              createdAt: "2026-03-01T00:00:00.000Z",
              text: SAID_ON_A,
            },
          ],
        });
      }
      return r.fulfill({
        status: 404,
        contentType: "application/json",
        body: "{}",
      });
    });
  };

  return { attach, restart, posted };
};

const threadId = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __pgAssistant?: { threadId?: string | null } })
        .__pgAssistant?.threadId ?? undefined
  );

/** A message in the open thread, without a model behind it */
const say = (page: Page, text: string) =>
  page.evaluate(
    (t) =>
      (
        window as unknown as {
          __pgAssistant: { addUserMessage: (text: string) => void };
        }
      ).__pgAssistant.addUserMessage(t),
    text
  );

/** Playwright never hides a page; the chat effect uploads on hide */
const hide = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });

const opened = async (page: Page) => {
  await page.goto("/");
  await expect(currentProject(page)).toContainText(TUTORIAL.name, LONG);
  await expect.poll(() => threadId(page), LONG).toBeTruthy();
};

test("assistant-thread-replacement: Two browsers", async ({ browser }) => {
  test.setTimeout(240_000);
  const server = makeServer();

  // B has the tutorial's conversation open, and the account holds it
  const b = await (await browser.newContext()).newPage();
  await server.attach(b);
  await opened(b);
  const before = await threadId(b);
  await say(b, "asked before the restart");
  await hide(b);
  await expect
    .poll(() => server.posted.some((p) => p.threadId === before), LONG)
    .toBe(true);

  // A restarts the tutorial: the account drops B's conversation for A's
  server.restart(before as string);
  const a = await (await browser.newContext()).newPage();
  await server.attach(a);
  await opened(a);
  await expect(a.getByText(SAID_ON_A)).toBeVisible(LONG);

  // B's next upload is refused, and B moves to the account's conversation
  await say(b, "asked on the old run");
  await hide(b);

  const notice = b.getByRole("status").filter({ hasText: THREAD_REPLACED });
  await expect(notice).toBeVisible(LONG);
  await expect(b.getByText(SAID_ON_A)).toBeVisible(LONG);
  expect(await threadId(b)).toBe(RESTARTED_THREAD);

  // A, whose conversation is the true one, is told nothing
  await expect(a.getByText(THREAD_REPLACED)).toHaveCount(0);

  // The notice is this device's: no upload from either browser carries it
  await say(a, "a reply on A");
  await hide(a);
  await say(b, "a reply on B");
  await hide(b);
  // Both browsers' uploads of the account's conversation arrived
  const uploaded = (text: string) =>
    server.posted.some(
      (p) =>
        p.threadId === RESTARTED_THREAD && p.items.some((i) => i.text === text)
    );
  await expect.poll(() => uploaded("a reply on A"), LONG).toBe(true);
  await expect.poll(() => uploaded("a reply on B"), LONG).toBe(true);
  for (const { items } of server.posted) {
    expect(items.map((i) => i.text ?? "")).not.toContain(THREAD_REPLACED);
  }
  expect(JSON.stringify(server.posted)).not.toContain("another device");

  // Dismiss takes it down for good
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(b.getByText(THREAD_REPLACED)).toHaveCount(0);
});
