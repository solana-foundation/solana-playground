import { PgSession } from "../../features/auth";
import { PgChatSync } from "../../features/persistence/model/chat-sync";
import { report } from "../../features/persistence/model/diagnostics";
import { PgProjectSync } from "../../features/persistence/model/project-sync";
import { PgThreadFence } from "../../features/persistence/model/thread-fence";
import { PgThreadIndex } from "../../features/persistence/model/thread-index";
// Deep import rather than the `utils` barrel: the barrel reaches `settings.ts`,
// which reads `GLOBAL_SETTINGS`, a global only webpack defines, so the unit
// tests could not load this module.
import { PgExplorer } from "../../utils/explorer/explorer";
import type { Disposable } from "../../utils/types";
import { PgAssistant } from "../../views/sidebar/assistant/store";
import { openThread } from "./open-thread";
import { forgetReplacements, pushThread, takeReplaced } from "./push-thread";

/**
 * Keep the open conversation pointed at the current workspace, and get it to
 * the server before the tab goes away.
 *
 * An app-level effect rather than something the assistant panel does, because
 * the panel is not always mounted -- it can be collapsed, or showing Sources
 * and tools -- and which conversation is open must not depend on whether
 * anyone is looking at it. Otherwise a message sent right after a project
 * switch lands in the previous project's thread, or in none at all.
 *
 * Which conversation that is comes from the thread index, not from the
 * workspace id itself: a thread has an id of its own so a project can hold
 * more than one. The workspace decides which is *active*.
 *
 * Keyed by the workspace *id*, not its name: the id survives a rename, which
 * is why workspaces have one.
 *
 * Opening is two-stage on purpose. The local copy paints first so the panel is
 * never blank waiting on a network round trip, and the server's copy is folded
 * in behind it. On a deployment without sync, or signed out, the second stage
 * is a no-op and this behaves exactly as it did before.
 */
export const chatThread = (): Disposable => {
  /**
   * The workspace this effect has already opened a conversation for.
   *
   * The explorer announces a switch more than once for the same workspace --
   * creating one fires on top of initialising it -- and the second pass must
   * be a no-op. `loadThread` used to provide that guard by itself, by
   * comparing thread ids; now that the id has to be looked up first, the
   * guard has to live here, ahead of the close below.
   */
  let openedFor: string | undefined;
  /** Bumped by every open that gets past the guards, see the end of `open` */
  let opens = 0;

  const open = async () => {
    const workspaceId = PgExplorer.currentWorkspaceId;
    // No workspace means nowhere to persist to. Closing rather than leaving
    // the last thread open stops it collecting messages that belong nowhere.
    if (!workspaceId) {
      openedFor = undefined;
      return PgAssistant.closeThread();
    }
    if (openedFor === workspaceId) return;
    openedFor = workspaceId;

    // Closed synchronously, before the index is read. Until the new thread is
    // open the panel must be pointed at no thread at all -- otherwise a
    // message sent in the gap is filed under the project the user has just
    // left. With no thread open, `loadThread` adopts it instead.
    PgAssistant.closeThread();
    const run = ++opens;
    const closes = PgAssistant.closes;

    // Until this tab has settled the signed-in account, `/.config/chats` may
    // still be another account's: a thread opened or minted now would be
    // read from, or written into, that account's folder and fenced as its
    // own. So the first open after a sign-in or a load waits for the settle,
    // and one that failed or threw is tried again on the next switch; until
    // it works the panel holds what is typed in memory, as with no project
    // open.
    const userId = PgSession.get()?.id;
    if (userId && !PgThreadFence.isSettledFor(userId)) {
      const settled = await PgThreadFence.settle(userId);
      if (PgExplorer.currentWorkspaceId !== workspaceId) return;
      if (!settled) {
        openedFor = undefined;
        return;
      }
    }

    // Synchronous whenever the index is already in memory, which is what
    // `warm` below is for: opening the thread in the same tick as the switch
    // is what makes a message sent straight afterwards durable.
    const id = PgThreadIndex.ensureSync(workspaceId);
    if (id === null) {
      const read = await PgThreadIndex.ensure(workspaceId);
      // The switch may have happened while the index was being read
      if (PgExplorer.currentWorkspaceId !== workspaceId) return;
      await openThread(workspaceId, read);
    } else {
      await openThread(workspaceId, id);
    }

    // Its conversation was replaced by sync while another project was open
    // (HOO-1921). Taken only once the thread is open and still current, so
    // an open that bails out or is overtaken leaves it for the next one.
    // Raised even when the account's copy could not be fetched: the old
    // conversation is gone either way, and the notice says why.
    // Overtaken by a later open (away and back), it is left to that one.
    // Left without a switch -- `clear`, on Delete my key -- it is dropped:
    // the user cleared the panel while the notice waited for the thread.
    if (PgExplorer.currentWorkspaceId !== workspaceId || run !== opens) return;
    if (PgAssistant.closes !== closes) {
      takeReplaced(workspaceId);
      return;
    }
    if (takeReplaced(workspaceId)) PgAssistant.markReplaced();
  };

  // Read the index now, so the switch that follows can open its thread in
  // one tick rather than waiting on storage
  PgThreadIndex.warm();

  /**
   * Whether anything has happened in the thread since it last reached the
   * server.
   *
   * The whole thread is uploaded each time, and the server only rewrites a
   * message it holds an older version of, so a redundant push is harmless --
   * but it is a request per tab-switch for every user, so it is worth not
   * making.
   */
  let pending = false;
  const onChange = () => {
    pending = true;
  };

  /**
   * Hand the open thread over while the document is still alive.
   *
   * Project code has a debounced push *and* a reconcile that catches anything
   * the push missed. Conversations have neither: the only push outside the
   * sign-in and sign-out dumps is at the end of a turn, fire-and-forget, with
   * the result discarded. A turn that ended while the network was down, or
   * with the tab about to close, simply never reached the account -- and if
   * the user next signs out on a different device, never does.
   *
   * `visibilitychange` rather than `beforeunload`, for the same reason the
   * project flush uses it: the document is still alive here, so an ordinary
   * fetch completes, and it is the only one of the two that fires reliably on
   * mobile.
   */
  const flush = () => {
    const id = PgAssistant.threadId;
    if (!pending || !id) return;

    pending = false;
    void (async () => {
      try {
        // Put it back rather than swallowing it: the next hide tries again,
        // which is the only retry conversations have. A thread the server
        // has closed is settled, not owed.
        if (!(await pushThread(id))) pending = true;
      } catch (e) {
        pending = true;
        report("flush thread", e);
      }
    })();
  };

  /**
   * `flush`, unless a turn is still running.
   *
   * Mid-turn the reply is still streaming into its item, so what is on disk is
   * a half-written answer. Pushing it put that fragment on the server, where
   * the other device pulled it. "Awaiting" counts as running: the turn is
   * blocked on an approval and its reply resumes once the user answers.
   *
   * `pending` is left set, so the thread is still owed: the end-of-turn push
   * in `useTurn` sends the finished items, and so does the next hide after it. A
   * page closed mid-turn keeps them in IndexedDB, and the next load's
   * `pushAll` uploads them.
   *
   * Only the hide and `pagehide` paths. A workspace switch closes the thread,
   * and nothing is written to it after that: `closeThread` denies what it was
   * waiting on in memory without persisting. So the switch pushes the stored
   * copy as it stands -- a pending card in it reads `unanswered` -- and that
   * is as finished as the outgoing thread will ever get.
   */
  const flushUnlessRunning = () => {
    if (PgAssistant.status !== "idle") return;
    flush();
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") flushUnlessRunning();
  };

  const openOrReport = () =>
    open().catch((e) => {
      // Forget the workspace, so the next switch tries again
      openedFor = undefined;
      report("open thread", e);
    });

  void openOrReport();

  // Sign-out's teardown closes the thread, and nothing else would open one:
  // the workspace has not changed, so `open` stands down on `openedFor`. The
  // panel then held whatever was typed next in memory only, and a reload
  // lost it.
  let signedIn = !!PgSession.get();
  const onSessionChange = () => {
    const wasSignedIn = signedIn;
    signedIn = !!PgSession.get();
    if (!wasSignedIn || signedIn) return;
    // No teardown ran and the account has not changed. Closing the thread would
    // cut a running turn and deny its approvals, over a failed upload
    if (PgSession.expiredUser) return;

    openedFor = undefined;
    void openOrReport();
  };

  // Whose caps and waits `PgChatSync` holds
  let accountOfState = PgSession.get()?.id;

  const subscriptions = [
    PgExplorer.onDidSwitchWorkspace(() => {
      // The outgoing thread's, not the incoming one's
      flush();
      void openOrReport();
    }),
    PgAssistant.onDidChange(onChange),
    PgSession.onDidChange(onSessionChange),
    // A thread refused for `no-project` follows its project up (HOO-2882):
    // the sign-in dump uploads threads before the projects they belong to
    PgProjectSync.onDidAccept((projectId) => {
      for (const threadId of PgChatSync.awaiting(projectId)) {
        pushThread(threadId).catch((e) => report("push awaiting thread", e));
      }
    }),
    // A thread removed or moved to a fresh id is never pushed again under
    // its old one, so nothing else would clear its cap or its wait
    PgThreadIndex.onDidDropThread((threadId) =>
      PgChatSync.forgetThread(threadId)
    ),
    // A cap or a wait is one account's: the next account's pushes say their own
    PgSession.onDidChange(() => {
      const userId = PgSession.get()?.id;
      if (userId === accountOfState) return;
      accountOfState = userId;
      PgChatSync.forgetAccountState();
      // Replacements found for the last account are not this one's
      forgetReplacements();
    }),
  ];

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", flushUnlessRunning);

  return {
    dispose: () => {
      for (const sub of subscriptions) sub.dispose();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flushUnlessRunning);
    },
  };
};
