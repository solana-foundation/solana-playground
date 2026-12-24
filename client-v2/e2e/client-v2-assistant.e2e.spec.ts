import type { Page, Route } from "@playwright/test";

import { DESK, PHONE } from "../src/test-utils/fixtures/viewports";
import { requireFor } from "../src/test-utils/require-for";
import {
  expect,
  home,
  homeRegion,
  LONG,
  startProject,
  stubAiStatus,
  stubSession,
  test,
} from "./fixtures";
import { lineOf, linesOn, linesRead } from "./telemetry";
import { waitForPhonePage } from "./viewports";

/**
 * The assistant's composer: the model it names, sending without a key,
 * Send turning to Stop; and its thread at phone width, while reading back,
 * across a reload, and when an approval is answered. Every test stubs `/api/ai/status` and `/api/agent`, so none depends on the
 * dev server's own default backend.
 */

const DEFAULT_MODEL = "z-ai/glm-5.3-flash:US";
const ANSWER =
  'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: [DONE]\n\n';

const input = (page: Page) =>
  page.getByRole("textbox", { name: "Message the assistant" });
/**
 * The model button, by the name it shows. Found by role: the menu's trigger
 * replaces the button's `data-slot`.
 */
const modelButton = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });
const effortControl = (page: Page) =>
  page.getByRole("button", { name: /: \d of \d$/ });

/** `/api/ai/status` answers the probe; turns to `/api/agent` are handed to `onTurn` */
const stubAgent = async (
  page: Page,
  probe: { configured: boolean; model: string | null },
  onTurn: (route: Route) => Promise<void> | void
) => {
  await stubAiStatus(page, probe.configured ? probe.model : "own");
  await page.route("**/api/agent", (route) => onTurn(route));
};

const answer = (route: Route) =>
  route.fulfill({
    status: 200,
    contentType: "text/event-stream",
    body: ANSWER,
  });

const openProject = async (page: Page, name: string) => {
  await page.goto("/");
  await startProject(page, name, LONG);
  await expect(input(page)).toBeVisible(LONG);
};

test("client-v2-assistant: The hosted default", async ({ page }) => {
  await stubSession(page);
  await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, answer);
  await openProject(page, "hosted-default");

  await expect(modelButton(page, "GLM 5.3 Flash")).toBeVisible(LONG);
  await expect(effortControl(page)).toHaveCount(0);
});

test("client-v2-assistant: A backend with an effort ladder", async ({
  page,
}) => {
  await stubAgent(page, { configured: false, model: null }, answer);
  // Connecting must not send anything: a request here would be a turn
  let anthropicRequests = 0;
  await page.route("https://api.anthropic.com/**", (route) => {
    anthropicRequests += 1;
    return route.abort();
  });
  await openProject(page, "effort-ladder");

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("menuitem", { name: /Connect a model…|Connection and key…/ })
    .click();
  await page.getByRole("radio", { name: "Anthropic" }).click();
  await page.locator("#assistant-api-key").fill("sk-ant-fake-key");
  await page.getByRole("button", { name: "Connect", exact: true }).click();

  await expect(page.getByRole("button", { name: "High: 3 of 5" })).toBeVisible(
    LONG
  );
  await expect(modelButton(page, "Opus 5.5")).toBeVisible();
  expect(anthropicRequests).toBe(0);
});

test("client-v2-assistant: The first message on the hosted default", async ({
  page,
}) => {
  let turns = 0;
  await stubSession(page);
  await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, (route) => {
    turns += 1;
    return answer(route);
  });
  await openProject(page, "first-message");

  await input(page).fill("Say hello");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const thread = page.getByRole("log", { name: "Conversation" });
  await expect(thread.getByText("Say hello")).toBeVisible(LONG);
  await expect(thread.getByText("Hello", { exact: true })).toBeVisible(LONG);
  expect(turns).toBe(1);
});

// Home mounts no terminal; a command run from its assistant used to wait on
// the terminal forever, the approval card stuck on "running"
test("a command allowed on Home fails within seconds, with no terminal mounted", async ({
  page,
}) => {
  const calls: string[] = [];
  await stubSession(page);
  await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, (route) => {
    calls.push(route.request().postData() ?? "");
    if (calls.length > 1) return answer(route);
    const callBuild = {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_build",
                function: { name: "build", arguments: "{}" },
              },
            ],
          },
        },
      ],
    };
    const finish = { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
    return route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify(callBuild)}\n\ndata: ${JSON.stringify(
        finish
      )}\n\ndata: [DONE]\n\n`,
    });
  });
  await page.goto("/");
  await expect(home(page)).toBeVisible(LONG);
  // Home's ask box sends the question with the panel it opens
  const region = homeRegion(page);
  await region
    .getByRole("textbox", { name: "Ask the assistant" })
    .fill("Build it");
  await region.getByRole("button", { name: "Send", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Assistant" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Allow" }).click({ timeout: 30_000 });

  await expect(
    sheet.getByText("build could not run: The terminal is not open.")
  ).toBeVisible({ timeout: 5_000 });
  await expect(sheet.getByText("Failed", { exact: true })).toBeVisible();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1]).toContain("The build could not run");
  expect(calls[1]).toContain("The terminal is not open.");
});

test("client-v2-assistant: No default backend", async ({ page }) => {
  let turns = 0;
  await stubAgent(page, { configured: false, model: null }, (route) => {
    turns += 1;
    return answer(route);
  });
  await openProject(page, "no-default");
  await expect(modelButton(page, "Connect a model")).toBeVisible(LONG);

  // Nothing can take the message: Send stays disabled with text in, with the
  // arrow where the model button has the hand
  await input(page).fill("Say hello");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  // The design system's disabled button
  await expect(send).toHaveCSS("cursor", "not-allowed");
  await expect(modelButton(page, "Connect a model")).toHaveCSS(
    "cursor",
    "pointer"
  );

  // Enter sends nothing; by the time Send's tooltip has opened, a dialog or a
  // turn it had started would show
  await input(page).press("Enter");
  // A Base UI tooltip opens on keyboard focus, not on a script's `focus()`
  await send.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  // A DS tooltip (Base UI) has no `tooltip` role; it opens in Base UI's portal
  await expect(
    page
      .locator("[data-base-ui-portal]")
      .getByText("Connect a model to send", { exact: true })
  ).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Connect a model" });
  await expect(dialog).toBeHidden();
  expect(turns).toBe(0);
  await expect(input(page)).toHaveValue("Say hello");

  // The model button is the way in: Connect a model, with its key field
  await modelButton(page, "Connect a model").click();
  await expect(dialog.locator("#assistant-api-key")).toBeVisible(LONG);
  // The composer sits under the dialog; closed, it still holds the prompt
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(input(page)).toHaveValue("Say hello");
});

test("client-v2-assistant: Stopping an answer", async ({ page }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await stubSession(page);
  await stubAgent(
    page,
    { configured: true, model: DEFAULT_MODEL },
    async (route) => {
      await held;
      await route.abort().catch(() => {});
    }
  );
  await openProject(page, "stopping");

  await input(page).fill("Say hello");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeVisible(LONG);
  await stop.click();

  await expect(
    page.getByRole("log", { name: "Conversation" }).getByText("Stopped.")
  ).toBeVisible(LONG);
  await expect(
    page.getByRole("button", { name: "Send", exact: true })
  ).toBeVisible(LONG);

  // Let the held request end so the page closes cleanly
  release();
});

test("client-v2-assistant: Stopping a turn is reported once", async ({
  page,
}) => {
  const lines = linesOn(page);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await stubSession(page);
  await stubAgent(
    page,
    { configured: true, model: DEFAULT_MODEL },
    async (route) => {
      await held;
      await route.abort().catch(() => {});
    }
  );
  await openProject(page, "stopping-once");

  await input(page).fill("Say hello");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeVisible(LONG);
  // Two presses before the button can turn back into Send
  await stop.evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });

  await expect(
    page.getByRole("log", { name: "Conversation" }).getByText("Stopped.")
  ).toBeVisible(LONG);
  await expect.poll(() => lineOf(lines, "assistant_turn_stopped")).toBeTruthy();
  // A moment more, so a second copy fails the test instead of passing unread
  await page.waitForTimeout(300);
  await linesRead(lines);
  expect(
    lines.filter((l) =>
      l.startsWith("[telemetry:event] assistant_turn_stopped ")
    )
  ).toHaveLength(1);

  release();
});

/** Connect a model, opened from the head's More */
const openConnect = async (page: Page) => {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("menuitem", { name: /Connect a model…|Connection and key…/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Connect a model" });
  await expect(dialog).toBeVisible(LONG);
  return dialog;
};

test.describe("Connect a model", () => {
  test.setTimeout(120_000);

  test.describe("on a desktop", () => {
    test.use({ viewport: DESK });

    test("client-v2-assistant: Connecting on a desktop", async ({ page }) => {
      await stubAgent(page, { configured: false, model: null }, answer);
      await openProject(page, "connect-desktop");

      const dialog = await openConnect(page);
      // A card over the app, not a page of its own
      const box = requireFor("the dialog's bounding box")(
        await dialog.boundingBox()
      );
      expect(box.width).toBeLessThan(DESK.width);
      expect(box.height).toBeLessThan(DESK.height);

      // With no default on the deployment, the form opens on Anthropic
      await dialog.locator("#assistant-api-key").fill("sk-ant-fake-key");
      // The dialog's submit, a solid button so it reads as the call to action
      const connect = dialog.getByRole("button", {
        name: "Connect",
        exact: true,
      });
      await expect(connect).toHaveAttribute("data-variant", "primary");
      await connect.click();

      await expect(dialog).toBeHidden(LONG);
      await expect(modelButton(page, "Opus 5.5")).toBeVisible();
    });
  });

  test.describe("on a phone", () => {
    test("client-v2-assistant: Connecting on a phone", async ({ page }) => {
      await stubAgent(page, { configured: false, model: null }, answer);
      // The project opens from Home on a desktop-sized page; a phone
      // shows the assistant on the pager's Work page, through Show: Chat
      await page.setViewportSize(DESK);
      await openProject(page, "connect-phone");
      await page.setViewportSize(PHONE);
      await waitForPhonePage(page, "Work");
      await page.getByRole("button", { name: "Chat", exact: true }).click();
      const work = page.getByRole("region", { name: "Work" });
      await expect(work).toBeInViewport();
      await work.getByRole("button", { name: "More", exact: true }).click();
      await page
        .getByRole("menuitem", { name: /Connect a model…|Connection and key…/ })
        .click();
      const dialog = page.getByRole("dialog", { name: "Connect a model" });
      await expect(dialog).toBeVisible(LONG);

      // A sheet of the screen's whole width, on its bottom edge (the design
      // system's floating sheet sits 4 px in from the window)
      await expect
        .poll(async () => {
          const box = await dialog.boundingBox();
          return (
            box !== null &&
            box.x >= 0 &&
            box.x + box.width <= PHONE.width &&
            box.width >= PHONE.width - 16 &&
            box.y >= 0 &&
            box.y + box.height <= PHONE.height &&
            box.y + box.height >= PHONE.height - 8
          );
        })
        .toBe(true);
      // The connect button is in reach without scrolling
      const connect = dialog.getByRole("button", {
        name: "Connect",
        exact: true,
      });
      await expect(connect).toBeInViewport({ ratio: 1 });

      // The longest form: an OpenAI-compatible backend with its key, base URL
      // and model, and every other backend listed above it (with no default
      // on the deployment the list stays open, with no toggle to fold it)
      await dialog.getByRole("radio", { name: /OpenAI-compatible/ }).click();
      await expect(dialog.getByRole("radio")).toHaveCount(4);
      await expect(
        dialog.getByRole("button", { name: "Hide other backends" })
      ).toHaveCount(0);
      await dialog.locator("#assistant-api-key").fill("sk-fake-key");
      await dialog
        .locator("#assistant-base-url")
        .fill("https://mock-llm.test/v1");
      await dialog.locator("#assistant-model").fill("mock-model");
      await expect(connect).toBeInViewport({ ratio: 1 });

      // The form scrolls under the footer, which stays where it is: pinned
      // to the bottom of the screen, not carried up with the form
      // The frame's first child holds the header and the form, and scrolls
      const body = dialog.locator(":scope > div").first();
      const before = requireFor("the connect button's bounding box")(
        await connect.boundingBox()
      );
      const scrolled = await body.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
      });
      expect(scrolled).toBeGreaterThan(0);
      await expect(connect).toBeInViewport({ ratio: 1 });
      const after = requireFor("the connect button's bounding box")(
        await connect.boundingBox()
      );
      expect(after.y).toBe(before.y);
      expect(before.y + before.height).toBeGreaterThan(PHONE.height - 80);

      await connect.click();
      await expect(dialog).toBeHidden(LONG);
      await expect(modelButton(page, "mock-model")).toBeVisible();
    });
  });
});

/**
 * The thread's own scenarios. Its items are written through the store the
 * development build puts on `window`, as `thread-restore.e2e.spec.ts` does:
 * what is under test is how the thread draws and answers them, not a model.
 */
type ThreadWindow = Window & {
  __pgAssistant?: {
    threadId?: string | null;
    addUserMessage: (text: string) => void;
    startAssistantMessage: () => string;
    appendToAssistantMessage: (id: string, delta: string) => void;
    setStatus: (status: string) => void;
    requestApproval: (request: unknown) => Promise<unknown>;
    whenPersisted: () => Promise<void>;
  };
};

/**
 * Waits for the store the development build puts on `window`, and for its
 * thread: nothing is written to storage before a thread is open
 */
const storeReady = (page: Page) =>
  expect
    .poll(
      () =>
        page.evaluate(() => !!(window as ThreadWindow).__pgAssistant?.threadId),
      LONG
    )
    .toBe(true);

/** A patch of `lines` changed lines, waiting on the user */
const proposePatch = async (page: Page, lines: number) => {
  await storeReady(page);
  await page.evaluate((count) => {
    const after = Array.from({ length: count }, (_, i) => `line ${i}`).join(
      "\n"
    );
    // Not awaited: it settles only when the card is answered
    const store = (window as ThreadWindow).__pgAssistant;
    if (!store) throw new Error("Expected the assistant store on window");
    void store.requestApproval({
      type: "patch",
      path: "src/lib.rs",
      before: "",
      after,
    });
  }, lines);
};

/** Opens a project at desktop size, then shows the chat at phone size */
const openOnPhone = async (page: Page, name: string) => {
  await page.setViewportSize(DESK);
  await openProject(page, name);
  await page.setViewportSize(PHONE);
  await waitForPhonePage(page, "Work");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(page.getByRole("region", { name: "Work" })).toBeInViewport();
};

const thread = (page: Page) => page.getByRole("log", { name: "Conversation" });

test.describe("The thread", () => {
  test.setTimeout(120_000);

  test("client-v2-assistant: A reply with code on a phone", async ({
    page,
  }) => {
    await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, answer);
    await openOnPhone(page, "thread-code-phone");

    await storeReady(page);
    await page.evaluate((line) => {
      const store = (window as ThreadWindow).__pgAssistant;
      if (!store) throw new Error("Expected the assistant store on window");
      store.addUserMessage("Show me");
      const id = store.startAssistantMessage();
      store.appendToAssistantMessage(id, "Here:\n\n```rust\n" + line + "\n```");
      store.setStatus("idle");
    }, `let x = "${"a".repeat(200)}";`);

    await expect(thread(page).getByText("Here:")).toBeVisible(LONG);
    // The scroller clips what overflows it, so the page alone cannot show a
    // reply wider than the screen: the thread itself must not scroll sideways
    const viewport = page.locator("[data-slot=message-scroller-viewport]");
    expect(
      await viewport.evaluate((el) => el.scrollWidth <= el.clientWidth)
    ).toBe(true);
    const block = thread(page).locator("pre").first();
    expect(await block.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
      true
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(PHONE.width);
  });

  test("client-v2-assistant: A patch card on a phone", async ({ page }) => {
    await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, answer);
    await openOnPhone(page, "thread-patch-phone");

    await proposePatch(page, 60);

    const card = page.locator("[data-slot=diff][data-status=pending]");
    await expect(card).toBeVisible(LONG);
    await expect(card.getByText("src/lib.rs")).toBeInViewport({ ratio: 1 });
    for (const name of ["Apply", "Discard"]) {
      const button = card.getByRole("button", { name });
      await expect(button).toBeInViewport({ ratio: 1 });
      // A thumb's target, 44 px high
      expect(
        requireFor("the button's bounding box")(await button.boundingBox())
          .height
      ).toBeGreaterThanOrEqual(44);
    }
    // Code reads in the code font: every `data-slot` element gets the text
    // font from the base layer, so a line must ask for its own
    const font = await card
      .locator("[data-slot=diff-line]")
      .first()
      .evaluate((el) => getComputedStyle(el).fontFamily);
    expect(font).toContain("monospace");
    const content = card.locator("[data-slot=diff-content]");
    expect(
      await content.evaluate((el) => el.scrollHeight > el.clientHeight)
    ).toBe(true);
  });

  test("client-v2-assistant: Reading back during an answer", async ({
    page,
    browserName,
  }) => {
    test.fixme(
      browserName === "firefox",
      "On Firefox one mouse.wheel scrolls about 270 px whatever its delta, so the wheel never reaches the thread's top"
    );
    await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, answer);
    await openProject(page, "thread-read-back");

    await storeReady(page);
    await page.evaluate(() => {
      const store = (window as ThreadWindow).__pgAssistant;
      if (!store) throw new Error("Expected the assistant store on window");
      for (let i = 0; i < 30; i++) store.addUserMessage(`Message ${i}`);
      (window as unknown as { __replyId: string }).__replyId =
        store.startAssistantMessage();
      store.setStatus("running");
    });
    await expect(thread(page).getByText("Message 29")).toBeVisible(LONG);

    // At the end, the thread follows the answer as it grows
    await page.evaluate(() => {
      const store = (window as ThreadWindow).__pgAssistant;
      if (!store) throw new Error("Expected the assistant store on window");
      const id = (window as unknown as { __replyId: string }).__replyId;
      for (let i = 0; i < 40; i++) store.appendToAssistantMessage(id, "first ");
    });
    await expect(thread(page).getByText(/first first/)).toBeInViewport(LONG);

    const viewport = page.locator("[data-slot=message-scroller-viewport]");
    await viewport.hover();
    await page.mouse.wheel(0, -100_000);
    await expect
      .poll(() => viewport.evaluate((el) => el.scrollTop))
      .toBeLessThan(10);
    const top = await viewport.evaluate((el) => el.scrollTop);

    await page.evaluate(() => {
      const store = (window as ThreadWindow).__pgAssistant;
      if (!store) throw new Error("Expected the assistant store on window");
      const id = (window as unknown as { __replyId: string }).__replyId;
      for (let i = 0; i < 20; i++) store.appendToAssistantMessage(id, "more ");
    });

    // A moment for the scroller to have followed, if it were going to
    await page.waitForTimeout(500);
    expect(await viewport.evaluate((el) => el.scrollTop)).toBe(top);

    const toEnd = page.getByRole("button", { name: "Scroll to end" });
    await expect(toEnd).toBeVisible();
    await toEnd.click();
    await expect(thread(page).getByText(/more more/)).toBeInViewport(LONG);
  });

  // HOO-2293: a reader who scrolled up and then sent saw the reply stream
  // off-screen, since a new message did not turn following back on
  test("a message sent while scrolled up brings the reply into view", async ({
    page,
    browserName,
  }) => {
    test.fixme(
      browserName === "firefox",
      "On Firefox one mouse.wheel scrolls about 270 px whatever its delta, so the wheel never reaches the thread's top"
    );
    await stubSession(page);
    await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body:
          'data: {"choices":[{"delta":{"content":"The reply you sent for"}}]}\n\n' +
          "data: [DONE]\n\n",
      })
    );
    await openProject(page, "thread-send-scrolled-up");

    await storeReady(page);
    await page.evaluate(() => {
      const store = (window as ThreadWindow).__pgAssistant;
      if (!store) throw new Error("the assistant store is not ready");
      for (let i = 0; i < 30; i++) store.addUserMessage(`Message ${i}`);
    });
    await expect(thread(page).getByText("Message 29")).toBeInViewport(LONG);

    const viewport = page.locator("[data-slot=message-scroller-viewport]");
    await viewport.hover();
    await page.mouse.wheel(0, -100_000);
    await expect
      .poll(() => viewport.evaluate((el) => el.scrollTop))
      .toBeLessThan(10);

    await input(page).fill("Where is my reply");
    await page.getByRole("button", { name: "Send", exact: true }).click();

    await expect(
      thread(page).getByText("The reply you sent for")
    ).toBeInViewport(LONG);
    await expect(
      page.getByRole("button", { name: "Scroll to end" })
    ).toHaveAttribute("data-active", "false");
  });

  test("client-v2-assistant: Reloading with a card pending", async ({
    page,
  }) => {
    await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, answer);
    await openProject(page, "thread-reload-pending");

    await proposePatch(page, 3);
    await expect(page.getByRole("button", { name: "Apply" })).toBeVisible(LONG);
    await page.evaluate(() => {
      const store = (window as ThreadWindow).__pgAssistant;
      if (!store) throw new Error("Expected the assistant store on window");
      return store.whenPersisted();
    });
    // The write resolves before lightning-fs flushes it to IndexedDB, so a
    // reload straight away can still lose it (as in thread-restore.e2e)
    await page.waitForTimeout(1000);

    await page.reload();

    const card = page.locator("[data-slot=diff][data-status=unanswered]");
    await expect(card).toBeVisible(LONG);
    await expect(card.getByText("Not applied", { exact: true })).toBeVisible();
    await expect(
      card.getByText("Not applied: the session ended before you answered")
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Apply" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Discard" })).toHaveCount(0);
  });

  test("client-v2-assistant: Answering an approval is reported once", async ({
    page,
  }) => {
    const lines = linesOn(page);
    await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, answer);
    await openProject(page, "thread-answer-once");

    await proposePatch(page, 2);
    const apply = page.getByRole("button", { name: "Apply" });
    await expect(apply).toBeVisible(LONG);
    // Two presses before the card can re-render as answered
    await apply.evaluate((button: HTMLElement) => {
      button.click();
      button.click();
    });

    await expect
      .poll(() => lineOf(lines, "assistant_approval_answered"))
      .toBeTruthy();
    await page.waitForTimeout(300);
    await linesRead(lines);
    const answered = lines.filter((l) =>
      l.startsWith("[telemetry:event] assistant_approval_answered ")
    );
    expect(answered).toHaveLength(1);
    expect(answered[0]).toContain("kind: patch");
    expect(answered[0]).toContain("decision: allow");
  });
});

/** A turn that calls `write_file` with `content` for `path`, then ends */
const writeFileTurn = (path: string, content: string) => {
  const call = {
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "call_write",
              function: {
                name: "write_file",
                arguments: JSON.stringify({ path, content }),
              },
            },
          ],
        },
      },
    ],
  };
  const finish = { choices: [{ delta: {}, finish_reason: "tool_calls" }] };
  return `data: ${JSON.stringify(call)}\n\ndata: ${JSON.stringify(
    finish
  )}\n\ndata: [DONE]\n\n`;
};

test("assistant-patch-undo: Undoing an edit", async ({ page }) => {
  let turns = 0;
  await stubSession(page);
  await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, (route) => {
    turns += 1;
    if (turns > 1) return answer(route);
    return route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: writeFileTurn("src/lib.rs", "// patched by the assistant\n"),
    });
  });
  await openProject(page, "patch-undo");
  const editor = page.locator(".monaco-editor .view-lines").first();
  await expect(editor).toContainText("anchor_lang", LONG);

  await input(page).fill("Patch lib.rs");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Apply" }).click(LONG);
  await expect(editor).toContainText("patched by the assistant", LONG);

  const card = page.locator("[data-slot=diff][data-status=allowed]");
  await card.getByRole("button", { name: "Undo patch" }).click(LONG);

  await expect(card.getByText("Undone", { exact: true })).toBeVisible(LONG);
  await expect(card.getByRole("button", { name: "Undo patch" })).toHaveCount(0);
  await expect(editor).toContainText("anchor_lang", LONG);
});

test("assistant-turn-states: Try again after Stop", async ({ page }) => {
  const bodies: string[] = [];
  await stubSession(page);
  await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, (route) => {
    bodies.push(route.request().postData() ?? "");
    // The first turn never answers, so it can be stopped
    if (bodies.length === 1) return new Promise<void>(() => {});
    return answer(route);
  });
  await openProject(page, "try-again");

  await input(page).fill("What does this program do?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).click(LONG);

  const log = page.getByRole("log", { name: "Conversation" });
  await expect(log.getByText("Stopped.")).toBeVisible(LONG);
  await log.getByRole("button", { name: "Try again" }).click(LONG);

  await expect(log.getByText("Hello", { exact: true })).toBeVisible(LONG);
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toContain("What does this program do?");
  await expect(log.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("assistant-composer-context: The + menu holds context only", async ({
  page,
}) => {
  // eslint-disable-next-line unicorn/no-null -- the `GET /api/agent` body: `model: null` is on the wire
  await stubAgent(page, { configured: false, model: null }, answer);
  await openProject(page, "add-menu");

  await page.getByRole("button", { name: "Add context" }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    /^Add a file/,
    /^Sources and tools/,
  ]);
  await expect(page.getByRole("menuitem", { name: /^Connect/ })).toHaveCount(0);
});

/** The bodies of the turns sent to `/api/agent`, on the hosted default */
const captureTurns = async (page: Page) => {
  const bodies: string[] = [];
  await stubSession(page);
  await stubAgent(page, { configured: true, model: DEFAULT_MODEL }, (route) => {
    bodies.push(route.request().postData() ?? "");
    return answer(route);
  });
  return bodies;
};

const send = async (page: Page, text: string) => {
  await input(page).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByRole("log", { name: "Conversation" }).getByText(text)
  ).toBeVisible(LONG);
};

/** + › Add a file › `path` */
const addFile = async (page: Page, path: string) => {
  await page.getByRole("button", { name: "Add context" }).click();
  await page.getByRole("menuitem", { name: "Add a file" }).click();
  await page.getByRole("menuitem", { name: path }).click();
};

// Text only each template file holds: the tool declarations sent with every
// turn name `src/lib.rs` as an example, so a path is no proof
const LIB_RS = "hello_anchor";
const CLIENT_TS = "My address:";
const TEST_TS = "newAccountKp";

const chip = (page: Page, name: string) =>
  page.getByText(`Sent with this message: ${name}, in full`);

test("assistant-composer-context: Only the context reaches the model", async ({
  page,
}) => {
  const bodies = await captureTurns(page);
  await openProject(page, "context-only");
  // A new Anchor project opens src/lib.rs alone
  await expect(chip(page, "lib.rs")).toBeAttached(LONG);
  await expect(chip(page, "anchor.test.ts")).toHaveCount(0);

  await addFile(page, "client/client.ts");
  await expect(chip(page, "client.ts")).toBeAttached();
  await send(page, "What is in context?");

  await expect.poll(() => bodies.length, LONG).toBe(1);
  expect(bodies[0]).toContain(LIB_RS);
  expect(bodies[0]).toContain(CLIENT_TS);
  expect(bodies[0]).toContain("client/client.ts");
  expect(bodies[0]).not.toContain(TEST_TS);
  expect(bodies[0]).not.toContain("tests/anchor.test.ts");
});

test("assistant-composer-context: Remove an open tab from the context", async ({
  page,
}) => {
  const bodies = await captureTurns(page);
  const lines = linesOn(page);
  await openProject(page, "context-remove");
  await expect(chip(page, "lib.rs")).toBeAttached(LONG);

  await page
    .getByRole("button", { name: "Remove lib.rs from the context" })
    .click();
  await send(page, "First");
  // A turn in flight puts Stop where Send was; on a loaded runner the AI
  // runtime's lazy chunk kept the first turn going past a click's 10 s
  await expect(
    page.getByRole("button", { name: "Send", exact: true })
  ).toBeVisible(LONG);
  await send(page, "Second");

  await expect.poll(() => bodies.length, LONG).toBe(2);
  for (const body of bodies) {
    expect(body).not.toContain(LIB_RS);
  }
  await expect(chip(page, "lib.rs")).toHaveCount(0);
  await linesRead(lines);
  expect(
    lines.filter((line) => line.includes("assistant_file_chip_removed"))
  ).toHaveLength(1);
});

test("assistant-composer-context: Add a file that is not open", async ({
  page,
}) => {
  const bodies = await captureTurns(page);
  const lines = linesOn(page);
  await openProject(page, "context-add");

  await addFile(page, "tests/anchor.test.ts");
  await expect(chip(page, "anchor.test.ts")).toBeAttached();
  await expect
    .poll(() => lineOf(lines, "assistant_context_file_added"))
    .toMatch(/via\W+menu/);

  await send(page, "Read the test");
  await expect.poll(() => bodies.length, LONG).toBe(1);
  expect(bodies[0]).toContain(TEST_TS);
});
