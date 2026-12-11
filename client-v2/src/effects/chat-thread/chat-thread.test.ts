import type { MockInstance } from "vitest";

import { PgSession } from "../../features/auth";
import { PgChatSync } from "../../features/persistence/model/chat-sync";
import { PgProjectSync } from "../../features/persistence/model/project-sync";
import { PgThreadFence } from "../../features/persistence/model/thread-fence";
import { PgThreadIndex } from "../../features/persistence/model/thread-index";
import { PgExplorer } from "../../utils/explorer/explorer";
import type { Disposable } from "../../utils/types";
import { PgAssistant } from "../../views/sidebar/assistant/store";
import { chatThread } from "./chat-thread";
import { openThread } from "./open-thread";
import { forgetReplacements, pushThread, takeReplaced } from "./push-thread";

/**
 * Conversations have none of the machinery that keeps project code safe.
 *
 * There is no dirty flag, no debounce and no reconcile: the only push outside
 * the sign-in and sign-out dumps is at the end of a turn, fire-and-forget,
 * with the result discarded. So the tab going away is the last chance to get
 * a turn to the account, and nothing was taking it.
 */

const setVisibility = (state: "visible" | "hidden") => {
  Object.defineProperty(document, "visibilityState", {
    value: state,
    configurable: true,
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

/** Let the effect's own `open()` settle before asserting on anything else */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the chat-thread effect", () => {
  let push: MockInstance;
  let effect: Disposable | null;

  beforeEach(() => {
    effect = null;
    push = vi.spyOn(PgChatSync, "push").mockResolvedValue("pushed");
    vi.spyOn(PgChatSync, "fetchThread").mockResolvedValue(null);
    vi.spyOn(PgChatSync, "adoptAccountThread").mockResolvedValue(null);
    vi.spyOn(PgAssistant, "loadThread").mockResolvedValue(undefined);
    // Signed-in tests open once the account's settle succeeds
    vi.spyOn(PgThreadFence, "settle").mockResolvedValue(true);
    vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("p1");
    vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
      "p1" as never
    );
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
  });

  afterEach(() => {
    effect?.dispose();
    vi.restoreAllMocks();
    PgSession.reset();
  });

  it("hands the open thread over as the tab goes to the background", async () => {
    effect = chatThread();
    await settle();
    push.mockClear();

    // Any change to the thread; `clear` emits without writing back
    PgAssistant.clear();
    setVisibility("hidden");
    await settle();

    expect(push).toHaveBeenCalledWith("p1");
  });

  it("pushes a thread refused for no-project once its project is accepted", async () => {
    // The sign-in dump uploads threads before the projects they belong to,
    // and the server no longer makes a project row for a thread (HOO-2882)
    let accepted: (projectId: string) => void = () => {};
    vi.spyOn(PgProjectSync, "onDidAccept").mockImplementation((cb) => {
      accepted = cb;
      return { dispose: () => {} };
    });
    vi.spyOn(PgChatSync, "awaiting").mockImplementation((projectId) =>
      projectId === "w2" ? ["t2"] : []
    );
    effect = chatThread();
    await settle();
    push.mockClear();

    accepted("w9");
    await settle();
    expect(push).not.toHaveBeenCalled();

    accepted("w2");
    await settle();
    expect(push).toHaveBeenCalledWith("t2");
  });

  it("forgets the cap and the wait of a thread the index drops", async () => {
    // A deleted project takes its thread with it, and no later push of that
    // thread would clear the panel's warning
    let dropped: (threadId: string) => void = () => {};
    vi.spyOn(PgThreadIndex, "onDidDropThread").mockImplementation((cb) => {
      dropped = cb;
      return { dispose: () => {} };
    });
    const forget = vi.spyOn(PgChatSync, "forgetThread");
    effect = chatThread();
    await settle();

    dropped("t2");

    expect(forget).toHaveBeenCalledExactlyOnceWith("t2");
  });

  it("waits for the last write to land before pushing", async () => {
    // `push` reads the thread from storage, and the store's writes are fired
    // and forgotten: pushing straight away could upload the copy from one
    // write earlier, missing the last thing that happened
    let landed: () => void = () => {};
    vi.spyOn(PgAssistant, "whenPersisted").mockReturnValue(
      new Promise<void>((resolve) => (landed = resolve))
    );
    effect = chatThread();
    await settle();
    push.mockClear();

    PgAssistant.clear();
    setVisibility("hidden");
    await settle();
    expect(push).not.toHaveBeenCalled();

    landed();
    await settle();
    expect(push).toHaveBeenCalledWith("p1");
  });

  it("does not push when nothing has happened since the last one", async () => {
    // The whole thread goes up each time and the server writes nothing for
    // a copy it already has, so this is about not making a request per
    // tab-switch for every user rather than about correctness
    effect = chatThread();
    await settle();
    push.mockClear();

    setVisibility("hidden");
    await settle();

    expect(push).not.toHaveBeenCalled();
  });

  it("tries again on the next hide when the push failed", async () => {
    // The only retry conversations have
    push.mockResolvedValue("failed");
    effect = chatThread();
    await settle();

    // Any change to the thread; `clear` emits without writing back
    PgAssistant.clear();
    setVisibility("hidden");
    await settle();
    push.mockClear();

    setVisibility("visible");
    setVisibility("hidden");
    await settle();

    expect(push).toHaveBeenCalledWith("p1");
  });

  describe("while a turn is running", () => {
    // The reply is still streaming into its item, so the thread on disk holds
    // a half-written answer. Pushing it put that fragment on the server, and
    // the other device pulled it.
    let status: MockInstance;

    beforeEach(() => {
      status = vi.spyOn(PgAssistant, "status", "get");
    });

    it("does not push as the tab goes to the background", async () => {
      effect = chatThread();
      await settle();
      push.mockClear();

      status.mockReturnValue("running");
      PgAssistant.clear();
      setVisibility("hidden");
      await settle();

      expect(push).not.toHaveBeenCalled();
    });

    it("does not push as the page goes away", async () => {
      effect = chatThread();
      await settle();
      push.mockClear();

      status.mockReturnValue("running");
      PgAssistant.clear();
      window.dispatchEvent(new Event("pagehide"));
      await settle();

      expect(push).not.toHaveBeenCalled();
    });

    it("does not push while the turn waits on an approval either", async () => {
      // Still the same turn: the reply resumes once the user answers
      effect = chatThread();
      await settle();
      push.mockClear();

      status.mockReturnValue("awaiting");
      PgAssistant.clear();
      setVisibility("hidden");
      await settle();

      expect(push).not.toHaveBeenCalled();
    });

    it("pushes on the next hide once the turn has finished", async () => {
      // The skipped flush must leave the thread owed, or the finished reply
      // would only reach the account through the end-of-turn push
      effect = chatThread();
      await settle();
      push.mockClear();

      status.mockReturnValue("running");
      PgAssistant.clear();
      setVisibility("hidden");
      setVisibility("visible");
      await settle();
      push.mockClear();

      status.mockReturnValue("idle");
      setVisibility("hidden");
      await settle();

      expect(push).toHaveBeenCalledWith("p1");
    });
  });

  it("opens a thread again once a sign-out has closed it", async () => {
    // The teardown closes the thread and the workspace stays the same, so
    // nothing reopened it: what the user typed next lived in memory only
    await PgSession.refreshWith({
      id: "u1",
      name: undefined,
      image: undefined,
      login: undefined,
    });
    effect = chatThread();
    await settle();
    const load = vi.mocked(PgAssistant.loadThread);
    load.mockClear();

    await PgSession.refreshWith(undefined);
    await settle();

    expect(load).toHaveBeenCalled();
  });

  describe("a replacement found while its project was not open (HOO-1921)", () => {
    let switched: () => void = () => {};
    let current: MockInstance;

    beforeEach(() => {
      forgetReplacements();
      PgAssistant.dismissReplaced();
      vi.spyOn(PgExplorer, "onDidSwitchWorkspace").mockImplementation((cb) => {
        switched = cb as () => void;
        return { dispose: () => {} };
      });
      current = vi
        .spyOn(PgExplorer, "currentWorkspaceId", "get")
        .mockReturnValue("p2" as never);
    });

    afterEach(() => PgAssistant.dismissReplaced());

    /** Leaves `p1`'s replacement pending, as a push from `p2` finds it */
    const replacedWhileAway = async () => {
      vi.spyOn(PgThreadIndex, "workspaceOf").mockResolvedValue("p1");
      vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
      // Once: the switches below flush the open thread, which is live
      push.mockResolvedValueOnce("thread-deleted");
      await pushThread("t-old");
    };

    const switchTo = async (workspaceId: string) => {
      current.mockReturnValue(workspaceId as never);
      switched();
      await settle();
    };

    it("assistant-thread-replacement: Found while away", async () => {
      effect = chatThread();
      await settle();
      await replacedWhileAway();

      // The project open when it was found says nothing
      expect(PgAssistant.replaced).toBe(false);

      await switchTo("p1");
      expect(PgAssistant.replaced).toBe(true);
    });

    it("assistant-thread-replacement: Leaving the project", async () => {
      effect = chatThread();
      await settle();
      await replacedWhileAway();
      await switchTo("p1");

      await switchTo("p2");
      expect(PgAssistant.replaced).toBe(false);
      await switchTo("p1");
      expect(PgAssistant.replaced).toBe(false);
    });

    it("waits for an open that was overtaken before its thread opened", async () => {
      effect = chatThread();
      await settle();
      await replacedWhileAway();
      // `p1`'s index read is still out when the user moves on to `p3`
      let readDone: (id: string) => void = () => {};
      // eslint-disable-next-line unicorn/no-null -- `ensureSync` answers `null` for an index not yet in memory
      vi.spyOn(PgThreadIndex, "ensureSync").mockReturnValue(null);
      vi.spyOn(PgThreadIndex, "ensure").mockReturnValueOnce(
        new Promise((resolve) => (readDone = resolve))
      );

      current.mockReturnValue("p1" as never);
      switched();
      await settle();
      await switchTo("p3");
      readDone("t1");
      await settle();
      expect(PgAssistant.replaced).toBe(false);

      vi.mocked(PgThreadIndex.ensure).mockResolvedValue("t1");
      await switchTo("p1");
      expect(PgAssistant.replaced).toBe(true);
    });

    it("waits for an open overtaken while its thread was opening", async () => {
      effect = chatThread();
      await settle();
      await replacedWhileAway();
      let loaded: () => void = () => {};
      vi.mocked(PgAssistant.loadThread).mockReturnValueOnce(
        new Promise<void>((resolve) => (loaded = resolve))
      );

      current.mockReturnValue("p1" as never);
      switched();
      await settle();
      await switchTo("p3");
      loaded();
      await settle();
      expect(PgAssistant.replaced).toBe(false);

      await switchTo("p1");
      expect(PgAssistant.replaced).toBe(true);
    });

    it("is dropped when the panel is cleared while its thread opens", async () => {
      effect = chatThread();
      await settle();
      await replacedWhileAway();
      let loaded: () => void = () => {};
      vi.mocked(PgAssistant.loadThread).mockReturnValueOnce(
        new Promise<void>((resolve) => (loaded = resolve))
      );

      current.mockReturnValue("p1" as never);
      switched();
      await settle();
      PgAssistant.clear();
      loaded();
      await settle();
      expect(PgAssistant.replaced).toBe(false);
      expect(takeReplaced("p1")).toBe(false);
    });

    it("is left to the later open when the user left and came back while its thread opened", async () => {
      effect = chatThread();
      await settle();
      await replacedWhileAway();
      let loaded: () => void = () => {};
      vi.mocked(PgAssistant.loadThread).mockReturnValueOnce(
        new Promise<void>((resolve) => (loaded = resolve))
      );

      let loadedAgain: () => void = () => {};
      current.mockReturnValue("p1" as never);
      switched();
      await settle();
      await switchTo("p3");
      vi.mocked(PgAssistant.loadThread).mockReturnValueOnce(
        new Promise<void>((resolve) => (loadedAgain = resolve))
      );
      current.mockReturnValue("p1" as never);
      switched();
      await settle();
      // The first open ends first: the switch away closed the thread, but
      // the entry is the later open's to take
      loaded();
      await settle();
      expect(PgAssistant.replaced).toBe(false);
      loadedAgain();
      await settle();
      expect(PgAssistant.replaced).toBe(true);
    });

    it("is dropped when the account changes", async () => {
      await PgSession.refreshWith({
        id: "u1",
        name: undefined,
        image: undefined,
        login: undefined,
      });
      effect = chatThread();
      await settle();
      await replacedWhileAway();

      await PgSession.refreshWith(undefined);
      await settle();

      expect(takeReplaced("p1")).toBe(false);
    });
  });

  it("leaves the thread open when a session ends without a sign-out", async () => {
    // Closing it cuts a running turn and denies its approvals, and the thread
    // has not changed account: it only cannot upload for now
    await PgSession.refreshWith({
      id: "u1",
      name: undefined,
      image: undefined,
      login: undefined,
    });
    effect = chatThread();
    await settle();
    const close = vi.spyOn(PgAssistant, "closeThread");
    const load = vi.mocked(PgAssistant.loadThread);
    close.mockClear();
    load.mockClear();
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: false,
      status: 401,
    } as Response);

    await PgSession.refresh();
    await settle();

    expect(PgSession.expiredUser).toBeDefined();
    expect(close).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  describe("for a signed-in account this tab has not settled", () => {
    let switched: () => void;

    beforeEach(async () => {
      await PgSession.refreshWith({
        id: "u1",
        name: undefined,
        image: undefined,
        login: undefined,
      });
      switched = () => {};
      vi.spyOn(PgExplorer, "onDidSwitchWorkspace").mockImplementation((cb) => {
        switched = cb as () => void;
        return { dispose: () => {} };
      });
    });

    it("opens no thread until the account's settle has finished", async () => {
      // A thread opened before then is read from, or minted into, a folder
      // still recorded as the previous account's
      let finish: (settled: boolean) => void = () => {};
      vi.spyOn(PgThreadFence, "settle").mockReturnValue(
        new Promise((resolve) => (finish = resolve))
      );

      effect = chatThread();
      await settle();
      expect(PgAssistant.loadThread).not.toHaveBeenCalled();

      finish(true);
      await settle();
      expect(PgAssistant.loadThread).toHaveBeenCalled();
    });

    it("opens no thread while the fence still fails", async () => {
      // A thread minted now would be written into the other account's folder
      // and fenced as that account's on the next settle
      vi.spyOn(PgThreadFence, "settle").mockResolvedValue(false);

      effect = chatThread();
      await settle();

      expect(PgAssistant.loadThread).not.toHaveBeenCalled();
    });

    it("opens the thread once the fence succeeds on a retry", async () => {
      const retry = vi.spyOn(PgThreadFence, "settle").mockResolvedValue(false);
      effect = chatThread();
      await settle();

      retry.mockResolvedValue(true);
      switched();
      await settle();

      expect(retry).toHaveBeenLastCalledWith("u1");
      expect(PgAssistant.loadThread).toHaveBeenCalled();
    });

    it("opens no thread when the settle throws, and tries again on the next switch", async () => {
      const retry = vi
        .spyOn(PgThreadFence, "settle")
        .mockRejectedValue(new Error("lock"));
      effect = chatThread();
      await settle();
      expect(PgAssistant.loadThread).not.toHaveBeenCalled();

      retry.mockResolvedValue(true);
      switched();
      await settle();

      expect(PgAssistant.loadThread).toHaveBeenCalled();
    });

    it("opens straight away once this tab has settled the account", async () => {
      vi.spyOn(PgThreadFence, "isSettledFor").mockReturnValue(true);
      const retry = vi.spyOn(PgThreadFence, "settle");

      effect = chatThread();
      await settle();

      expect(retry).not.toHaveBeenCalled();
      expect(PgAssistant.loadThread).toHaveBeenCalled();
    });
  });

  it("stops listening once disposed", async () => {
    const disposable = chatThread();
    await settle();
    // Any change to the thread; `clear` emits without writing back
    PgAssistant.clear();
    disposable.dispose();
    push.mockClear();

    setVisibility("hidden");
    await settle();

    expect(push).not.toHaveBeenCalled();
  });

  it("pushes the outgoing thread on a workspace switch, even mid-turn", async () => {
    // A switch closes the thread, so nothing more will be written to it: what
    // is stored is as finished as it gets, and it has to go before the new
    // thread replaces it as the open one
    let switched: () => void = () => {};
    vi.spyOn(PgExplorer, "onDidSwitchWorkspace").mockImplementation((cb) => {
      switched = cb as () => void;
      return { dispose: () => {} };
    });
    vi.spyOn(PgAssistant, "status", "get").mockReturnValue("running");
    const order: string[] = [];
    push.mockImplementation(async (id: string) => {
      order.push(`push ${id}`);
      return true;
    });
    effect = chatThread();
    await settle();
    order.length = 0;
    const close = vi
      .spyOn(PgAssistant, "closeThread")
      .mockImplementation(() => order.push("close"));

    PgAssistant.clear();
    vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
      "p2" as never
    );
    switched();
    await settle();

    expect(close).toHaveBeenCalled();
    // `flush` captured the outgoing id before `open` closed it
    expect(order).toEqual(["close", "push p1"]);
  });

  it("moves to the account's thread when the server has never seen this one", async () => {
    // Sign-out clears the thread index, so the next open mints a fresh id and
    // its pull 404s -- while the account holds the conversation under another
    vi.spyOn(PgChatSync, "fetchThread").mockImplementation(async (id) =>
      id === "p1" ? "missing" : null
    );
    vi.spyOn(PgChatSync, "adoptAccountThread").mockResolvedValue(
      "account-thread"
    );
    // Repointed, not loaded: a load empties memory while it reads, and a reply
    // streaming meanwhile lost the text that arrived then
    const repoint = vi
      .spyOn(PgAssistant, "repointThread")
      .mockResolvedValue(true);
    const load = PgAssistant.loadThread as unknown as MockInstance;

    await openThread("p1", "p1");

    expect(PgChatSync.adoptAccountThread).toHaveBeenCalledWith("p1");
    expect(repoint).toHaveBeenCalledWith("p1", "account-thread");
    expect(load).not.toHaveBeenCalledWith("account-thread");
    expect(PgChatSync.fetchThread).toHaveBeenLastCalledWith("account-thread");
  });

  it("does not go looking for the account's thread when the request failed", async () => {
    // Adopting merges this thread into the account's, removes it and moves
    // the panel to the other id. A failed request says nothing about whether
    // the server lacks the thread; only one it says it lacks is worth that.
    vi.spyOn(PgChatSync, "fetchThread").mockResolvedValue(null);

    await openThread("p1", "p1");

    expect(PgChatSync.adoptAccountThread).not.toHaveBeenCalled();
  });

  it("does not look elsewhere when the pull found the thread", async () => {
    vi.spyOn(PgChatSync, "fetchThread").mockResolvedValue([]);
    vi.spyOn(PgAssistant, "foldIn").mockResolvedValue(true);

    await openThread("p1", "p1");

    expect(PgChatSync.adoptAccountThread).not.toHaveBeenCalled();
  });

  it("folds the server's copy into the open thread instead of reloading it", async () => {
    // A forced reload denied a pending approval, reset the status mid-turn
    // and replaced memory with a stored copy that can lag it
    const served = [
      {
        kind: "user" as const,
        id: "77777777-7777-4777-8777-777777777777",
        createdAt: "2026-01-01T00:00:00.000Z",
        text: "from the server",
      },
    ];
    vi.spyOn(PgChatSync, "fetchThread").mockResolvedValue(served);
    const fold = vi.spyOn(PgAssistant, "foldIn").mockResolvedValue(true);
    const stored = vi.spyOn(PgChatSync, "storeMerged");
    const load = PgAssistant.loadThread as unknown as MockInstance;

    await openThread("p1", "p1");

    expect(fold).toHaveBeenCalledWith("p1", served);
    expect(stored).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalledWith("p1", true);
  });

  describe("when the user switched away mid-request", () => {
    // Nothing in memory to fold into, and storage is then the only copy
    let fold: MockInstance;
    let stored: MockInstance;
    /** Lands the store's last write to the thread just left */
    let landed: () => void;

    beforeEach(() => {
      vi.spyOn(PgChatSync, "fetchThread").mockResolvedValue([]);
      fold = vi.spyOn(PgAssistant, "foldIn").mockResolvedValue(false);
      stored = vi.spyOn(PgChatSync, "storeMerged").mockResolvedValue([]);
      vi.spyOn(PgAssistant, "whenPersisted").mockReturnValue(
        new Promise<void>((resolve) => (landed = resolve))
      );
    });

    it("stores the server's copy once the last write has landed", async () => {
      // Merging first read the file without the message still queued, and
      // wrote it back the same way
      const opened = openThread("p1", "p1");
      await settle();
      expect(stored).not.toHaveBeenCalled();

      landed();
      await opened;

      expect(stored).toHaveBeenCalledWith("p1", []);
    });

    it("folds it in instead when the user came back during the wait", async () => {
      // Stored then, the merge lands under a panel that has already read the
      // file without it, and its next write puts the old copy back
      const opened = openThread("p1", "p1");
      await settle();
      fold.mockResolvedValue(true);

      landed();
      await opened;

      expect(stored).not.toHaveBeenCalled();
    });

    it("folds it in after storing, in case the user came back meanwhile", async () => {
      landed();
      await openThread("p1", "p1");

      expect(stored).toHaveBeenCalled();
      expect(fold).toHaveBeenCalledTimes(3);
      expect(fold.mock.invocationCallOrder[2]).toBeGreaterThan(
        stored.mock.invocationCallOrder[0]
      );
    });
  });
});

describe("pushThread", () => {
  afterEach(() => vi.restoreAllMocks());

  it("waits for the store's last write before pushing", async () => {
    // `push` reads storage, and the write the final streamed delta queued
    // may still be in flight: pushing first uploaded the reply short of it
    let landed: () => void = () => {};
    vi.spyOn(PgAssistant, "whenPersisted").mockReturnValue(
      new Promise<void>((resolve) => (landed = resolve))
    );
    const push = vi.spyOn(PgChatSync, "push").mockResolvedValue("pushed");

    const pushed = pushThread("t1");
    await settle();
    expect(push).not.toHaveBeenCalled();

    landed();
    await expect(pushed).resolves.toBe(true);
    expect(push).toHaveBeenCalledWith("t1");
  });

  describe("a thread the server has deleted", () => {
    beforeEach(() => {
      vi.spyOn(PgChatSync, "fetchThread").mockResolvedValue(null);
      vi.spyOn(PgChatSync, "adoptAccountThread").mockResolvedValue(null);
      vi.spyOn(PgAssistant, "loadThread").mockResolvedValue(undefined);
      vi.spyOn(PgThreadIndex, "workspaceOf").mockResolvedValue("p1");
      vi.spyOn(PgThreadIndex, "forget").mockResolvedValue(true);
      vi.spyOn(PgThreadIndex, "ensure").mockResolvedValue("t2");
      vi.spyOn(PgAssistant, "closeThread").mockImplementation(() => {});
      vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
        "p1" as never
      );
    });

    it("is forgotten and replaced when its project is still live", async () => {
      // A tutorial started again on another device: the project row is
      // live, the previous run's thread is not. It used to be pushed and
      // refused again on every turn, for ever.
      vi.spyOn(PgChatSync, "push").mockResolvedValue("thread-deleted");
      vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");

      await expect(pushThread("t1")).resolves.toBe(true);

      expect(PgThreadIndex.forget).toHaveBeenCalledWith("p1");
      // The fresh thread is opened the ordinary way, so it adopts the
      // account's conversation for the restarted run if there is one
      expect(PgAssistant.loadThread).toHaveBeenCalledWith("t2");
      expect(PgChatSync.fetchThread).toHaveBeenCalledWith("t2");
    });

    it("moves the panel off it before its file goes", async () => {
      // A message sent while `forget` waited on the lock was written into
      // the file it then deleted, and vanished with the reply after it
      vi.spyOn(PgChatSync, "push").mockResolvedValue("thread-deleted");
      vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
      const persisted = vi.spyOn(PgAssistant, "whenPersisted");

      await pushThread("t1");

      const [forgotten] = vi.mocked(PgThreadIndex.forget).mock
        .invocationCallOrder;
      const [closed] = vi.mocked(PgAssistant.closeThread).mock
        .invocationCallOrder;
      expect(closed).toBeLessThan(forgotten);
      // The store's write chain is waited on again after the close: the
      // first wait was before the push
      expect(persisted.mock.invocationCallOrder[1]).toBeLessThan(forgotten);
    });

    it("stays owed when it could not be forgotten", async () => {
      vi.spyOn(PgChatSync, "push").mockResolvedValue("thread-deleted");
      vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
      vi.mocked(PgThreadIndex.forget).mockResolvedValue(false);

      await expect(pushThread("t1")).resolves.toBe(false);
    });

    it("is forgotten but not reopened when another workspace is open", async () => {
      // The panel still names the thread, but the user has switched
      // workspace and the switch has not reached it yet
      vi.spyOn(PgChatSync, "push").mockResolvedValue("thread-deleted");
      vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
      vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
        "p2" as never
      );

      await pushThread("t1");

      expect(PgThreadIndex.forget).toHaveBeenCalledWith("p1");
      expect(PgAssistant.closeThread).not.toHaveBeenCalled();
      expect(PgAssistant.loadThread).not.toHaveBeenCalled();
    });

    it("is forgotten but not reopened when the panel has moved on", async () => {
      vi.spyOn(PgChatSync, "push").mockResolvedValue("thread-deleted");
      vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t9");

      await pushThread("t1");

      expect(PgThreadIndex.forget).toHaveBeenCalledWith("p1");
      expect(PgAssistant.loadThread).not.toHaveBeenCalled();
    });

    describe("naming the replacement (HOO-1921)", () => {
      /** Whether the notice is up, as the mocked flag answers */
      let up = false;
      let marked: MockInstance;
      beforeEach(() => {
        forgetReplacements();
        up = false;
        marked = vi
          .spyOn(PgAssistant, "markReplaced")
          .mockImplementation(() => {
            up = true;
          });
        vi.spyOn(PgAssistant, "replaced", "get").mockImplementation(() => up);
        let closes = 0;
        vi.spyOn(PgAssistant, "closes", "get").mockImplementation(() => closes);
        vi.spyOn(PgAssistant, "closeThread").mockImplementation(() => {
          closes++;
          up = false;
        });
        vi.spyOn(PgChatSync, "push").mockResolvedValue("thread-deleted");
      });

      it("marks it between the close and the reopen of the thread on screen", async () => {
        const threadId = vi.spyOn(PgAssistant, "threadId", "get");
        threadId.mockReturnValue("t1");
        vi.mocked(PgAssistant.loadThread).mockImplementation(async (id) => {
          threadId.mockReturnValue(id);
        });

        await pushThread("t1");

        // Marked between the close and the reopen, so the notice is up
        // while the account's copy loads, and the close does not clear it
        const [closed] = vi.mocked(PgAssistant.closeThread).mock
          .invocationCallOrder;
        const [loaded] = vi.mocked(PgAssistant.loadThread).mock
          .invocationCallOrder;
        expect(marked).toHaveBeenCalledTimes(1);
        expect(marked.mock.invocationCallOrder[0]).toBeGreaterThan(closed);
        expect(marked.mock.invocationCallOrder[0]).toBeLessThan(loaded);
        expect(takeReplaced("p1")).toBe(false);
      });

      it("leaves it pending for its project when found while another is open", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
          "p2" as never
        );

        await pushThread("t1");

        expect(marked).not.toHaveBeenCalled();
        expect(takeReplaced("p2")).toBe(false);
        expect(takeReplaced("p1")).toBe(true);
        // Once
        expect(takeReplaced("p1")).toBe(false);
      });

      it("marks nothing when the thread could not be forgotten", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        vi.mocked(PgThreadIndex.forget).mockResolvedValue(false);

        await pushThread("t1");

        expect(marked).not.toHaveBeenCalled();
      });

      it("leaves it pending while the panel still holds another thread", async () => {
        // The explorer sets the workspace before it announces the switch:
        // the panel holds the last project's thread until that open runs
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t9");

        await pushThread("t1");

        expect(marked).not.toHaveBeenCalled();
        expect(PgAssistant.loadThread).not.toHaveBeenCalled();
        expect(takeReplaced("p1")).toBe(true);
      });

      it("leaves it pending when the user switched away while it was forgotten", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        const current = vi.spyOn(PgExplorer, "currentWorkspaceId", "get");
        current.mockReturnValue("p1" as never);
        vi.mocked(PgThreadIndex.forget).mockImplementation(async () => {
          current.mockReturnValue("p2" as never);
          return true;
        });

        await pushThread("t1");

        // The panel is on `p2` now: nothing is marked or reopened there
        expect(marked).not.toHaveBeenCalled();
        expect(PgAssistant.loadThread).not.toHaveBeenCalled();
        expect(takeReplaced("p1")).toBe(true);
      });

      it("marks it and reopens when the user came back while it was forgotten", async () => {
        // Away when the push was refused, back on the dead thread by the
        // time `forget` returns: the open read the index before it
        const threadId = vi.spyOn(PgAssistant, "threadId", "get");
        threadId.mockReturnValue("t9");
        vi.mocked(PgThreadIndex.forget).mockImplementation(async () => {
          threadId.mockReturnValue("t1");
          return true;
        });
        vi.mocked(PgAssistant.loadThread).mockImplementation(async (id) => {
          threadId.mockReturnValue(id);
        });

        await pushThread("t1");

        expect(PgAssistant.closeThread).toHaveBeenCalled();
        expect(marked).toHaveBeenCalledTimes(1);
        expect(PgAssistant.loadThread).toHaveBeenCalledWith("t2");
        expect(takeReplaced("p1")).toBe(false);
      });

      it("leaves nothing pending when it could not be forgotten while away", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
          "p2" as never
        );
        vi.mocked(PgThreadIndex.forget).mockResolvedValue(false);

        await pushThread("t1");

        expect(takeReplaced("p1")).toBe(false);
      });

      it("marks nothing when the account changed while it was forgotten", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        const session = vi.spyOn(PgSession, "get");
        session.mockReturnValue({ id: "u1" } as never);
        vi.mocked(PgThreadIndex.forget).mockImplementation(async () => {
          session.mockReturnValue(undefined);
          return true;
        });

        await pushThread("t1");

        expect(marked).not.toHaveBeenCalled();
        // Reopened all the same: nothing else reopens after an expiry
        expect(PgAssistant.loadThread).toHaveBeenCalledWith("t2");
        expect(takeReplaced("p1")).toBe(false);
      });

      it("leaves another account nothing pending", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
          "p2" as never
        );
        const session = vi.spyOn(PgSession, "get");
        session.mockReturnValue({ id: "u1" } as never);
        vi.mocked(PgThreadIndex.forget).mockImplementation(async () => {
          session.mockReturnValue({ id: "u2" } as never);
          return true;
        });

        await pushThread("t1");

        expect(takeReplaced("p1")).toBe(false);
      });

      it("does not reopen under a project the user switched to during the index read", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        const current = vi.spyOn(PgExplorer, "currentWorkspaceId", "get");
        current.mockReturnValue("p1" as never);
        vi.mocked(PgThreadIndex.ensure).mockImplementation(async () => {
          current.mockReturnValue("p2" as never);
          return "t2";
        });

        await pushThread("t1");

        expect(PgAssistant.loadThread).not.toHaveBeenCalled();
        expect(takeReplaced("p1")).toBe(true);
      });

      it("leaves it pending when a switch during the reopen took it down", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        const current = vi.spyOn(PgExplorer, "currentWorkspaceId", "get");
        current.mockReturnValue("p1" as never);
        vi.mocked(PgAssistant.loadThread).mockImplementation(async () => {
          // The switch's open closes the thread, and the notice with it
          current.mockReturnValue("p2" as never);
          PgAssistant.closeThread();
        });

        await pushThread("t1");

        expect(marked).toHaveBeenCalledTimes(1);
        expect(takeReplaced("p1")).toBe(true);
      });

      it("leaves nothing pending when the notice was dismissed over an adopted thread", async () => {
        const open = vi.spyOn(PgAssistant, "threadId", "get");
        open.mockReturnValue("t1");
        vi.mocked(PgAssistant.loadThread).mockImplementation(async () => {
          // Adopted: repointed off the minted id, then dismissed
          open.mockReturnValue("t-account");
          up = false;
        });

        await pushThread("t1");

        expect(marked).toHaveBeenCalledTimes(1);
        expect(takeReplaced("p1")).toBe(false);
      });

      it("leaves it pending when the user left and came back during the reopen", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        vi.mocked(PgAssistant.loadThread).mockImplementation(async () => {
          // X -> Y -> X: the switch away closed the thread, the effect's
          // open back on X takes the entry after this tail
          PgAssistant.closeThread();
        });

        await pushThread("t1");

        expect(takeReplaced("p1")).toBe(true);
      });

      it("drops what is pending on forgetReplacements", async () => {
        vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");
        vi.spyOn(PgExplorer, "currentWorkspaceId", "get").mockReturnValue(
          "p2" as never
        );
        await pushThread("t1");

        forgetReplacements();

        expect(takeReplaced("p1")).toBe(false);
      });
    });

    it("is left alone when the project itself was deleted", async () => {
      // The user is about to be asked about the project, and the answer
      // settles the chat too: "keep as new" carries it, "delete" drops it.
      // Forgetting it here lost the conversation before the question was
      // on screen.
      vi.spyOn(PgChatSync, "push").mockResolvedValue("project-deleted");
      vi.spyOn(PgAssistant, "threadId", "get").mockReturnValue("t1");

      // Owed, not settled: a tutorial restarted on this device revives the
      // project with its own push, and the thread has to follow it
      await expect(pushThread("t1")).resolves.toBe(false);

      expect(PgThreadIndex.forget).not.toHaveBeenCalled();
      expect(PgAssistant.loadThread).not.toHaveBeenCalled();
    });
  });
});
