// The thread: its scroller, its empty state and the working marker.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { THREAD_REPLACED } from "../../../views/sidebar/assistant/model/thread-replaced";
import type { ChatItem } from "../../../views/sidebar/assistant/store";
import { THREAD_NOT_SAVED } from "../../../views/sidebar/assistant/store";
import type { BusyRetryView } from "./BaseThread";
import { BaseThread } from "./BaseThread";

const { scrollToEnd } = vi.hoisted(() => ({ scrollToEnd: vi.fn() }));

// The real scroller renders; only the handle `FollowOnSend` calls is watched,
// since jsdom has no layout to scroll
vi.mock("@/shared/ui/message-scroller", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/shared/ui/message-scroller")
  >();
  return {
    MessageScrollerProvider: actual.MessageScrollerProvider,
    MessageScroller: actual.MessageScroller,
    MessageScrollerViewport: actual.MessageScrollerViewport,
    MessageScrollerContent: actual.MessageScrollerContent,
    MessageScrollerItem: actual.MessageScrollerItem,
    MessageScrollerButton: actual.MessageScrollerButton,
    useMessageScroller: () => ({
      scrollToEnd,
      scrollToMessage: vi.fn(),
      scrollToStart: vi.fn(),
    }),
    useMessageScrollerScrollable: actual.useMessageScrollerScrollable,
    useMessageScrollerVisibility: actual.useMessageScrollerVisibility,
  };
});

vi.mock("@/shared/ds/markdown", () => ({
  Markdown: ({ children }: { children: string }) => <p>{children}</p>,
}));

const CREATED = "2026-10-19T00:00:00.000Z";
const SIGN_IN_TO_KEEP =
  "Sign in to keep this conversation on your other devices.";

const userMessage = (text: string): ChatItem => ({
  kind: "user",
  id: `user-${text}`,
  createdAt: CREATED,
  text,
});

const SUGGESTIONS = ["What does this program do?", "Why did my build fail?"];

const renderThread = (
  items: readonly ChatItem[],
  overrides: {
    working?: boolean;
    unsaved?: boolean;
    signIn?: { pending: boolean; onSignIn: () => void };
    project?: string | null;
    onSuggestion?: (text: string) => void;
    retry?: BusyRetryView;
    replaced?: { onDismiss: () => void };
  } = {}
) =>
  render(
    <BaseThread
      items={items}
      working={overrides.working ?? false}
      unsaved={overrides.unsaved ?? false}
      signIn={overrides.signIn}
      project={overrides.project === undefined ? "Counter" : overrides.project}
      suggestions={SUGGESTIONS}
      onSuggestion={overrides.onSuggestion ?? vi.fn()}
      actionsFor={() => undefined}
      onAnswer={vi.fn()}
      retry={overrides.retry}
      replaced={overrides.replaced}
    />
  );

const user = (id: string): ChatItem => ({
  id,
  createdAt: CREATED,
  kind: "user",
  text: id,
});
const reply = (id: string): ChatItem => ({
  id,
  createdAt: CREATED,
  kind: "assistant",
  text: id,
});

const threadOf = (items: readonly ChatItem[], working: boolean) => (
  <BaseThread
    items={items}
    working={working}
    unsaved={false}
    signIn={undefined}
    project="Counter"
    suggestions={SUGGESTIONS}
    onSuggestion={vi.fn()}
    actionsFor={() => undefined}
    onAnswer={vi.fn()}
  />
);

// The DS's thinking mark watches its own visibility; jsdom has no
// IntersectionObserver (setupTests leaves it out on purpose)
beforeEach(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

describe("BaseThread: following a message the user sends", () => {
  beforeEach(() => scrollToEnd.mockClear());

  it("opening a thread does not scroll it", () => {
    render(threadOf([user("u-1"), reply("a-1")], false));
    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it("a message sent as a turn starts scrolls to the end once", () => {
    const { rerender } = render(threadOf([user("u-1"), reply("a-1")], false));
    rerender(threadOf([user("u-1"), reply("a-1"), user("u-2")], true));
    rerender(
      threadOf([user("u-1"), reply("a-1"), user("u-2"), reply("a-2")], true)
    );
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("a message folded in from another device does not scroll", () => {
    const { rerender } = render(threadOf([user("u-1"), reply("a-1")], false));
    rerender(threadOf([user("u-1"), reply("a-1"), user("u-2")], false));
    // Nor does it later, once this tab starts a turn of its own on it
    rerender(threadOf([user("u-1"), reply("a-1"), user("u-2")], true));
    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it("another thread arriving does not scroll", () => {
    const { rerender } = render(threadOf([], false));
    rerender(threadOf([user("t2-u"), reply("t2-a")], false));
    expect(scrollToEnd).not.toHaveBeenCalled();
  });
});

describe("BaseThread", () => {
  it("the thread is the conversation log", () => {
    renderThread([]);
    expect(screen.getByRole("log", { name: "Conversation" })).toBeTruthy();
  });

  it("an empty thread asks about the project", () => {
    renderThread([]);
    expect(
      screen.getByRole("heading", { name: "Ask about Counter", level: 3 })
    ).toBeTruthy();
  });

  it("an empty thread says what the assistant reads and does", () => {
    renderThread([]);
    expect(
      screen.getByText(
        "It reads the open file and the last build error. It proposes changes you apply yourself."
      )
    ).toBeTruthy();
  });

  it("an empty thread with no project asks about nothing in particular", () => {
    renderThread([], { project: null });
    expect(
      screen.getByRole("heading", { name: "Ask the assistant", level: 3 })
    ).toBeTruthy();
  });

  it("an unreadable thread says nothing typed here is saved", () => {
    renderThread([], { unsaved: true });
    const notice = screen.getByRole("status");
    expect(notice.textContent).toBe(THREAD_NOT_SAVED);
    expect(
      screen.getByRole("log", { name: "Conversation" }).contains(notice)
    ).toBe(true);
  });

  it("a readable thread says nothing about saving", () => {
    renderThread([]);
    expect(screen.queryByText(THREAD_NOT_SAVED)).toBeNull();
  });

  it("a replaced conversation is named above it, with Dismiss", () => {
    const onDismiss = vi.fn();
    renderThread([userMessage("from the account")], {
      replaced: { onDismiss },
    });

    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain(THREAD_REPLACED);
    const log = screen.getByRole("log", { name: "Conversation" });
    expect(log.contains(notice)).toBe(true);
    // Above the conversation, not after it
    expect(
      notice.compareDocumentPosition(screen.getByText("from the account")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("no replacement, no notice", () => {
    renderThread([userMessage("hi")]);
    expect(screen.queryByText(THREAD_REPLACED)).toBeNull();
  });

  it("a signed-out thread ends in an offer to sign in", () => {
    const onSignIn = vi.fn();
    renderThread([userMessage("Hi")], {
      signIn: { pending: false, onSignIn },
    });
    const line = screen.getByText(SIGN_IN_TO_KEEP);
    const log = screen.getByRole("log", { name: "Conversation" });
    expect(log.contains(line)).toBe(true);
    // At the foot: after the conversation's last item
    expect(
      screen.getByText("Hi").compareDocumentPosition(line) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in with GitHub" })
    );
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it("the offer's button waits while a sign-in is pending", () => {
    renderThread([userMessage("Hi")], {
      signIn: { pending: true, onSignIn: vi.fn() },
    });
    expect(
      (
        screen.getByRole("button", {
          name: "Sign in with GitHub",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });

  it("no offer, no sign-in line", () => {
    renderThread([userMessage("Hi")]);
    expect(screen.queryByText(SIGN_IN_TO_KEEP)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Sign in with GitHub" })
    ).toBeNull();
  });

  it("lays the suggestions out as a row that wraps", () => {
    renderThread([]);
    const suggestion = screen.getByRole("button", {
      name: "Why did my build fail?",
    });
    expect(suggestion.parentElement?.className).toContain("flex-wrap");
  });

  it("a suggestion sends itself", () => {
    const onSuggestion = vi.fn();
    renderThread([], { onSuggestion });
    fireEvent.click(
      screen.getByRole("button", { name: "Why did my build fail?" })
    );
    expect(onSuggestion).toHaveBeenCalledWith("Why did my build fail?");
  });

  it("working shows while nothing has streamed", () => {
    renderThread(
      [{ id: "u-1", createdAt: CREATED, kind: "user", text: "Hi" }],
      { working: true }
    );
    expect(
      screen.getByRole("status", { name: "Assistant is working" })
    ).toBeTruthy();
  });

  it("working reads Thinking, then counts the seconds without announcing them", () => {
    vi.useFakeTimers();
    try {
      renderThread(
        [{ id: "u-1", createdAt: CREATED, kind: "user", text: "Hi" }],
        { working: true }
      );
      const marker = screen.getByRole("status", {
        name: "Assistant is working",
      });
      expect(marker.textContent).toBe("Thinking");

      act(() => {
        vi.advanceTimersByTime(3_000);
      });

      expect(marker.textContent).toBe("Thinking3s");
      expect(screen.getByText("3s").getAttribute("aria-hidden")).toBe("true");
      // One status: the spinner inside it is not a second one
      expect(screen.getAllByRole("status")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("no working marker once the turn is over", () => {
    renderThread([{ id: "u-1", createdAt: CREATED, kind: "user", text: "Hi" }]);
    expect(
      screen.queryByRole("status", { name: "Assistant is working" })
    ).toBeNull();
  });

  describe("a busy model (Spec 08 AI-03)", () => {
    const USER_ITEM: ChatItem = {
      kind: "user",
      id: "u1",
      createdAt: CREATED,
      text: "hi",
    };
    const busy = (canTryNow: boolean) => ({
      secondsLeft: 7,
      canTryNow,
      onTryNow: vi.fn(),
      onStop: vi.fn(),
    });

    it("counts down under the message with Try now and Stop", () => {
      const retry = busy(true);
      renderThread([USER_ITEM], { retry });

      expect(screen.getByText("The model is busy")).toBeTruthy();
      expect(screen.getByText("Trying again in 7 s.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Try now" }));
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      expect(retry.onTryNow).toHaveBeenCalled();
      expect(retry.onStop).toHaveBeenCalled();
    });

    // A ghost button's dark hover outranks the callout's tone: grey beside Stop
    it("gives Try now the callout's hover and no other", () => {
      renderThread([USER_ITEM], { retry: busy(true) });

      expect(
        screen.getByRole("button", { name: "Try now" }).className
      ).not.toMatch(/hover:bg-muted|hover:text-foreground/);
    });

    it("keeps Try now off while the server's wait runs", () => {
      renderThread([USER_ITEM], { retry: busy(false) });

      expect(
        (screen.getByRole("button", { name: "Try now" }) as HTMLButtonElement)
          .disabled
      ).toBe(true);
    });

    it("says nothing about it when no message waits", () => {
      renderThread([USER_ITEM]);

      expect(screen.queryByText("The model is busy")).toBeNull();
    });
  });

  it("every item is a scroller item", () => {
    const { container } = renderThread([
      { id: "u-1", createdAt: CREATED, kind: "user", text: "Hi" },
      { id: "a-1", createdAt: CREATED, kind: "assistant", text: "Hello" },
    ]);
    expect(
      container.querySelectorAll("[data-slot=message-scroller-item]")
    ).toHaveLength(2);
  });
});
