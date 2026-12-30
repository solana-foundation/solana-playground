import { PgSession } from "../../features/auth";
import { PgAccountList } from "../../features/persistence/model/account-list";
import type { HandOver } from "../../features/persistence/model/chat-sync";
import { PgChatSync } from "../../features/persistence/model/chat-sync";
import { report } from "../../features/persistence/model/diagnostics";
import type { MarkReading } from "../../features/persistence/model/project-restore";
import {
  readProjectMarks,
  reconcile,
  releaseLocalProjects,
  releaseProjectsUnchangedSince,
} from "../../features/persistence/model/project-restore";
import { PgProjectSync } from "../../features/persistence/model/project-sync";
import { PgThreadFence } from "../../features/persistence/model/thread-fence";
import { PgThreadIndex } from "../../features/persistence/model/thread-index";
// Deep import rather than the `utils` barrel: the barrel reaches `settings.ts`,
// which reads `GLOBAL_SETTINGS`, a global only webpack defines, so the unit
// tests could not load this module.
import { PgExplorer } from "../../utils/explorer/explorer";
import type { Disposable } from "../../utils/types";
import { PgAssistant } from "../../views/sidebar/assistant/store";
import { openThread } from "../chat-thread/open-thread";

/**
 * One step of a teardown (`relinquish`, `releaseDeletedAccount`): a step
 * that fails is reported under `what` and is no reason to skip the next.
 */
const step = async (what: string, fn: () => unknown) => {
  try {
    await fn();
  } catch (e) {
    report(what, e);
  }
};

/**
 * Restore the signed-in user on load, and reconcile this browser with the
 * account.
 *
 * The Better Auth session lives in an HttpOnly cookie, so the browser holds it
 * but the app does not know about it until it asks. Without this a reload
 * renders as signed out while the cookie is still valid, and nothing syncs.
 *
 * This is also where the auth and persistence slices are joined. Neither knows
 * about the other -- `features/persistence` imports `features/auth` for the
 * current user, and wiring the reverse direction directly would make the two
 * circular -- so the composition happens out here, in the effect layer that is
 * allowed to know about both.
 *
 * `refresh` never throws; a failed read keeps the user it had (signed out on
 * a first read) and settles `readState` as `failed`, unless an earlier read
 * answered, which stays `answered`.
 */
export const session = (): Disposable => {
  /**
   * Wait for the explorer to exist.
   *
   * Effects mount from `app/Effects/Effects.tsx` concurrently with the async
   * `PgExplorer.init()` in `routes/common.tsx`, so a session that resolves
   * first would reconcile against a workspace list that is not there yet --
   * `workspaceNameOf` returns `undefined` for everything and `importWorkspace`
   * throws `NOT_FOUND`. The per-project catch turns that into a diagnostics
   * line, so the entire account sync fails invisibly and the user is left
   * looking at an empty playground. `Flow.tsx` gates on the same event.
   *
   * The initialized check comes first because the event does not replay: if
   * init won the race, subscribing would wait for a second one that never
   * comes.
   */
  const explorerReady = () =>
    new Promise<void>((resolve) => {
      if (PgExplorer.isInitialized) return resolve();
      const sub = PgExplorer.onDidInit(() => {
        sub.dispose();
        resolve();
      });
    });

  /**
   * Take on the account's work, and hand over anything it has not got.
   *
   * `reconcile` decides both directions per project and only asks the user
   * where both copies hold work. What used to be here instead -- take the
   * server's copy of everything, then push -- could not tell "this device is
   * behind" from "this device has work that never uploaded", and resolved that
   * ambiguity by overwriting.
   *
   * @param openLatest whether to open the account's most recently touched
   * project afterwards. True when the user has just signed in from the header,
   * where landing on their newest work is the point of signing in; false when
   * a cookie was merely restored on load, where it would yank them off
   * whatever URL they opened, or when the sign-in started mid-task (a
   * `SignInOrigin`: the assistant panel, or a tutorial's build card).
   */
  const adopt = async ({ openLatest }: { openLatest: boolean }) => {
    let result;
    // Whether the panel left another account's thread, and whether the
    // device's threads are now this account's to adopt and upload
    let fence = { left: false, settled: false };
    try {
      // Inside the `try`, all of it. Pushes are held from the moment this
      // effect is created, and this is the only thing that releases them --
      // so anything that throws on the way to the reconcile, waiting for the
      // explorer or handing the chat threads over, leaves every project on
      // this device unable to save for the rest of the session, silently.
      await explorerReady();
      try {
        fence = await leaveAnotherAccountsThreads();
      } catch (e) {
        report("fence chats", e);
      }
      // Unsettled, the threads here may be another account's, so none is
      // adopted or uploaded. The chat effect settles again on the next
      // project switch, and opens no thread until that works.
      // TODO(HOO-1849): a settle that succeeds on such a retry does
      // not run this adoption and dump; they wait for the next sign-in, and
      // nothing tells the user chats are not syncing meanwhile
      if (fence.settled) {
        // Before the dump: it would upload a thread minted while signed out
        // as a conversation of its own, and the account's would never be
        // found. Held for the same reason when the account's threads could not
        // be read; the next load asks again. Only the dump is held: a turn
        // still pushes the thread it runs in
        let canDump = false;
        try {
          canDump = await PgChatSync.adoptAccountThreads();
        } catch (e) {
          report("adopt chats", e);
        }
        if (canDump) await PgChatSync.pushAll();
      }
      result = await reconcile();
    } finally {
      // Whatever happened, pushes stop waiting here. A reconcile that failed
      // is a reason to let this device save its work, not to hold it forever.
      releaseHold();
    }

    // The panel is still showing the thread it opened before sign-in, which
    // the adoption above may have repointed the workspace away from. Opened
    // again even when it was not: on load the chat effect opens the thread
    // before the cookie is restored, so its pull stands down without asking
    // the server, and this is the first moment a pull is certain to find a
    // session. Skipping an unchanged thread left the panel showing only what
    // this browser had stored, and the other device's messages never arrived.
    //
    // A turn may well be running by now -- this is several round trips after
    // load. For an unchanged thread the server's copy is folded into memory
    // rather than reloaded, which leaves the turn alone. The one case that
    // changes the thread id (the server has never seen the thread and the
    // account holds another for the workspace) repoints the panel and keeps
    // memory too; see `openThread`.
    //
    // The workspace is checked again after the index read: a switch landing
    // inside it has already opened the new workspace's thread, and this must
    // not repaint the old one over it.
    //
    // Caught on its own, so a failure here cannot skip re-opening a
    // workspace whose files reconcile has just replaced.
    try {
      const workspaceId = PgExplorer.currentWorkspaceId;
      const open = PgAssistant.threadId;
      // A thread fenced from under the panel leaves the workspace with none:
      // a fresh one opens, and `openThread` adopts the account's own.
      // Unsettled, the panel stays closed, and the chat effect opens no
      // thread until a settle for this account succeeds
      // (`PgThreadFence.isSettledFor`)
      const reopen = fence.left && fence.settled;
      const wanted =
        workspaceId &&
        (reopen
          ? await PgThreadIndex.ensure(workspaceId)
          : await PgThreadIndex.get(workspaceId));
      if (
        workspaceId &&
        wanted &&
        (open || reopen) &&
        PgExplorer.currentWorkspaceId === workspaceId
      ) {
        await openThread(workspaceId, wanted);
      }
    } catch (e) {
      report("open thread", e);
    }

    const current = PgExplorer.currentWorkspaceName;
    // Only the current workspace has in-memory state, so it is the only one
    // whose files changing underneath leaves the editor showing something
    // that is no longer on disk. Re-opening it is what refreshes that.
    const stale = !!current && result.replaced.includes(current);
    // The workspace the user was in may have been deleted on another device
    // and settled here, in which case there is nothing to go back to
    const gone = !!current && result.removed.includes(current);

    // A browser with nothing open is not being yanked off anything, so it
    // opens the newest project whether or not this was a fresh sign-in --
    // otherwise a device that has just pulled the whole account down sits
    // there saying "No project" with every one of them already on disk.
    const target =
      openLatest || !current || gone
        ? result.latest ?? (gone ? null : current)
        : stale
        ? current
        : null;
    if (target && PgExplorer.allWorkspaceNames?.includes(target)) {
      await PgExplorer.switchWorkspace(target);
    }
  };

  /**
   * Keep the threads of an account whose session ended out of the arriving
   * account's sign-in (HOO-2757).
   *
   * An ended session runs no teardown, on purpose, so its threads and its
   * running turn are still here when someone else signs in, and the dump that
   * follows would upload them into that account. `PgThreadFence.settle` moves
   * them aside for their own account's next sign-in, and puts back the
   * arriving account's, if it was the one fenced.
   *
   * The turn stops and the thread closes first, so nothing writes into a
   * thread while it moves: its request is aborted, an approval it waits on is
   * denied, and `closeThread` persists nothing afterwards. Also in a tab that
   * finds the move already made by another tab and its thread among the
   * fenced. Not `PgAssistant.clear`: with a thread open the panel holds
   * nothing unsaved, and with none open what it holds is the arriving user's
   * typing.
   *
   * @returns `left`, whether the panel left another account's thread and
   * needs a thread opened, and `settled`, whether the device's threads are
   * this account's now. Unsettled, the panel stays closed rather than reopen
   * a thread the fence could not move.
   */
  const leaveAnotherAccountsThreads = async () => {
    const userId = PgSession.get()?.id;
    if (!userId) return { left: false, settled: false };
    const open = PgAssistant.threadId;
    const leaving =
      (await PgThreadFence.isOwnedByAnother(userId)) ||
      (!!open && (await PgThreadFence.isFenced(open)));
    if (leaving) {
      PgAssistant.stopTurn();
      PgAssistant.closeThread();
      await PgAssistant.whenPersisted();
    }
    return { left: leaving, settled: await PgThreadFence.settle(userId) };
  };

  /**
   * Hand everything over, and return how to forget this account.
   *
   * Two halves, and `PgSession.signOut` runs the request between them. The
   * push has to happen while the cookie is still valid; the teardown only once
   * the server has ended the session. Tearing down before the request meant a
   * sign-out the server refused -- cookie intact, user signed back in on
   * reload -- had already closed their conversation, removed their projects
   * from the browser and dropped sync's names and conflicts.
   *
   * The teardown stops any running turn, then closes the thread. Left open,
   * the panel keeps rendering the previous user's transcript and writes it
   * straight back into storage the next time anything changes -- from where
   * the next account's sign-in dump uploads it. What is stored survives the
   * close: the upload has already happened, `closeThread` persists nothing,
   * and `forget` keeps any thread written to since. The turn is stopped on
   * its own (`stopTurn`), because `closeThread` does nothing with no thread
   * open: its request is aborted, an approval it waits on is denied, and
   * nothing it writes afterwards reaches the thread opened next. With no
   * thread open, what the panel holds was never stored, and the next thread
   * to open would adopt it: `clear` drops it. The thread closes again last,
   * because removing the open project switches workspace and the chat effect
   * opens the next one's thread; that effect opens a fresh one once the user
   * is cleared.
   *
   * `releaseLocalProjects` is `forget`'s counterpart for code. It runs before
   * `signOut` clears the user, because a mark is keyed by the user id and
   * `PgSyncMark.read` answers `null` without one -- which would make every
   * project look unsynced and none of them removable.
   */
  const relinquish = async () => {
    // The next account's list is not known until its own pass reads it
    PgAccountList.forget();
    // Independently, not one `try` around both, here and in the teardown: the
    // conversations and the projects are separate data, and one failing is no
    // reason to skip the other.
    // The editor's push is debounced by seconds, so the workspace in front of
    // the user is the one most likely to hold something the server has not
    // seen. Best effort: if this fails, that project fails `isClean` in
    // `releaseLocalProjects` and is kept, which is the outcome we want anyway.
    // Before the conversations: a project made since the last push has no
    // row yet, and the server refuses its thread with `no-project` until it
    // does (HOO-2882), which would keep the thread off the account.
    try {
      await PgProjectSync.pushCurrent();
    } catch (e) {
      report("flush before sign-out", e);
    }

    let handed: HandOver | null = null;
    try {
      // A sign-in whose owner write failed left these threads unowned; a
      // sign-out that keeps any of them must leave them named, or the next
      // account's sign-in takes them as its own
      const userId = PgSession.get()?.id;
      if (userId) await PgThreadFence.claimUnowned(userId);
      handed = await PgChatSync.pushAll();
    } catch (e) {
      report("hand over conversations", e);
    }

    return async () => {
      // Stopped on its own as well: with no thread open the close below does
      // nothing, and a turn running there would carry on for the next account
      await step("stop turn", () => PgAssistant.stopTurn());
      await step("close thread", () => PgAssistant.closeThread());
      // With no thread open the close keeps what the panel holds, for the
      // thread that opens next to adopt -- here, the next account's
      await step("drop unsaved messages", () => PgAssistant.clear());
      // A write the panel queued before closing lands now, so `forget` sees it
      await step("wait for chat writes", () => PgAssistant.whenPersisted());
      await step("forget conversations", () => PgChatSync.forget(handed));
      await step("release local projects", () => releaseLocalProjects());
      await step("close thread", () => PgAssistant.closeThread());
      await step("forget account", () => PgProjectSync.forgetAccount());
    };
  };

  /**
   * Read what the account holds, and return how to forget it once the server
   * has deleted it: the sign-out's two halves (`relinquish`) with a read in
   * place of the upload (`PgSession.deleteAccount`), so only what the server
   * held identically leaves this browser.
   *
   * The read half runs while the cookie is valid and `PgSession.isEnding`
   * holds pushes off. It pushes nothing: `PgChatSync.syncedThreads` asks the
   * server for each thread and hands over those it holds whole; a thread it
   * cannot vouch for stays, and so does every thread when the read fails.
   *
   * The read half also reads each project's sync mark (`readProjectMarks`).
   * `isEnding` holds this tab's pushes only: another tab's push can land
   * between the read and the `DELETE`, and its content then reached only a
   * server copy the deletion removes.
   *
   * The teardown is the sign-out's: the panel closes, `forget` drops the
   * handed-over threads still as they were read, and
   * `releaseProjectsUnchangedSince` removes only projects whose files match
   * this account's sync mark and whose mark is still what the read found, so
   * an unpushed edit, a project never synced, or one another tab pushed
   * meanwhile stays. What stays is owned by the
   * deleted account (`claimUnowned` names it over a folder nobody owns), so
   * the next account's sign-in fences it rather than uploading it. The
   * teardown resolves with how many projects stayed, for the account menu's
   * leftovers line (`AccountDeleted.kept`).
   */
  const releaseDeletedAccount = async () => {
    PgAccountList.forget();
    // eslint-disable-next-line unicorn/no-null -- `forget`'s "nothing known, keep every thread"
    let handed: HandOver | null = null;
    try {
      const userId = PgSession.get()?.id;
      if (userId) await PgThreadFence.claimUnowned(userId);
      handed = await PgChatSync.syncedThreads();
    } catch (e) {
      report("read conversations the account holds", e);
    }
    // Empty when the read fails: nothing is released, every project stays
    let marks: MarkReading = new Map();
    try {
      marks = await readProjectMarks();
    } catch (e) {
      report("read sync marks", e);
    }

    return async () => {
      await step("stop turn", () => PgAssistant.stopTurn());
      await step("close thread", () => PgAssistant.closeThread());
      await step("drop unsaved messages", () => PgAssistant.clear());
      // A write the panel queued before closing lands now, so `forget` sees it
      await step("wait for chat writes", () => PgAssistant.whenPersisted());
      await step("forget conversations", () => PgChatSync.forget(handed));
      await step("release local projects", () =>
        releaseProjectsUnchangedSince(marks)
      );
      // Everything the release left, as the sign-out's leftovers line counts
      // it: a release that failed removed nothing, and all of it stayed. The
      // stored names, which a temporary view lists too
      const kept = PgExplorer.storedWorkspaceNames?.length ?? 0;
      await step("close thread", () => PgAssistant.closeThread());
      await step("forget account", () => PgProjectSync.forgetAccount());
      return kept;
    };
  };

  // Held from here, before anything can fire, and released the moment the
  // reconcile is done. The editor's own push is debounced by seconds and the
  // reconcile is several round trips -- without this, whichever won decided
  // whether the user was told their other device had changed the project.
  PgProjectSync.holdPushes();
  // Exactly once, however many of the paths below get there. The gate is
  // counted, so a second release here would give up somebody else's hold --
  // a merge's, say -- and let the editor upload while it was rewriting files.
  let holding = true;
  const releaseHold = () => {
    if (!holding) return;
    holding = false;
    PgProjectSync.releasePushes();
  };

  // The first answered read that no sign-in started is the cookie being
  // restored on load -- `refresh` fires it before its own promise settles,
  // Home's read may have settled it before this effect mounted, and when the
  // load's read failed, Home's retry is the one that answers. A
  // sign-in's own read, and any transition after the restore, is a real
  // sign-in, and only that one takes the user somewhere.
  let restored = false;
  let signedIn = false;
  let userId: string | null = null;
  const onSessionChange = () => {
    const nowSignedIn = !!PgSession.get();
    // Another account, or none: what the last one's list held says nothing
    // of this one's, however the session ended
    const nowUserId = PgSession.get()?.id ?? null;
    if (nowUserId !== userId) {
      PgAccountList.forget();
      PgProjectSync.settleOtherAccounts();
    }
    userId = nowUserId;
    const restoring =
      !restored &&
      PgSession.readState === "answered" &&
      PgSession.signInState().status !== "pending";
    // Nothing awaits this, so a failure here would otherwise surface as an
    // unhandled rejection and nowhere else. It is reported and swallowed: the
    // app has to keep working offline, and `__pgSyncDiagnostics.failures()` is
    // where a sync that did not happen can be found.
    if (nowSignedIn && !signedIn) {
      // A failed load read gave the hold back; the restore that answers late
      // holds again, so the editor's push cannot beat its reconcile either
      if (restoring && !holding) {
        holding = true;
        PgProjectSync.holdPushes();
      }
      // A sign-in with an origin happens mid-task on the open project: a prompt
      // the assistant panel holds, the deploy the funding card runs next, the
      // files the share dialog posts, or a lesson on its step in a tutorial's
      // build card; the account whose session ended picks up where it stopped
      const isMidTask =
        PgSession.signingInFrom !== undefined || PgSession.isResuming;
      void adopt({ openLatest: !restoring && !isMidTask }).catch((e) =>
        report("adopt", e)
      );
    }
    signedIn = nowSignedIn;
    if (restoring || PgSession.readState === "answered") restored = true;
  };
  const onChange = PgSession.onDidChange(onSessionChange);
  const otherTabs = PgSession.followOtherTabs();
  // Effects mount after a delay, and Home starts the page's read as it draws:
  // a read that settled before this effect existed fired its change unheard
  if (PgSession.hasRead) onSessionChange();

  PgSession.setOnSignOut(relinquish);
  PgSession.setOnAccountDeleted(releaseDeletedAccount);

  void PgSession.refresh().then(() => {
    // A failed read restores nothing: the read that later answers does
    if (PgSession.readState === "answered") restored = true;
    // Signed out, so no reconcile is coming and nothing should be waiting on
    // one. `adopt` releases in its own right when there is a session.
    if (!PgSession.get()) releaseHold();
  });

  return {
    dispose: () => {
      onChange.dispose();
      otherTabs.dispose();
      PgSession.setOnSignOut(undefined);
      PgSession.setOnAccountDeleted(undefined);
      // Nothing is left to release the gate once this is gone
      releaseHold();
    },
  };
};
