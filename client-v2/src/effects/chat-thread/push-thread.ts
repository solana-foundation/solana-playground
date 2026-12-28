import { PgSession } from "../../features/auth";
import { PgChatSync } from "../../features/persistence/model/chat-sync";
import { report } from "../../features/persistence/model/diagnostics";
import { PgThreadIndex } from "../../features/persistence/model/thread-index";
import { PgExplorer } from "../../utils/explorer/explorer";
import { PgAssistant } from "../../views/sidebar/assistant/store";
import { openThread } from "./open-thread";

/**
 * Upload a thread once the store's last write to it has landed.
 *
 * `push` reads the thread from storage, and the store's writes are fired and
 * forgotten, so the one the final streamed delta queued may still be in
 * flight. Pushing straight away uploaded the reply short of it. Ordinarily the
 * write has long landed and the wait costs a microtask.
 *
 * Shared by the end-of-turn push in `useTurn` and the chat effect's flush. Its
 * own file, outside the `index.ts` barrel: every export there is mounted as
 * an effect.
 *
 * A thread the server has deleted is not pushed again as though the push
 * had merely failed:
 *
 * - deleted under a live project -- a tutorial started again on another
 *   device -- it is forgotten and, if the panel has it open, replaced by a
 *   fresh thread for the workspace, which then adopts the account's;
 * - deleted with its project, it is left alone and stays owed. The user is
 *   about to be asked about the project (`SyncBanner`), and the answer
 *   settles the chat too: "keep as new" carries it, "delete" drops it.
 *   Forgetting it here would lose the conversation before that question is
 *   on screen. Owed rather than settled because the tombstone may not
 *   last: a tutorial restarted on this device revives its project with the
 *   project push, and the thread then has to follow it.
 *
 * Two refusals keep it owed as well (HOO-2882): `no-project`, which the
 * chat effect answers by pushing it again once its project is accepted, and
 * `over-limit`, which the panel names.
 *
 * @returns whether the thread is settled: on the server, or closed by it
 * and forgotten here. `false` means it is still owed and the caller should
 * try again.
 */
export const pushThread = async (threadId: string): Promise<boolean> => {
  await PgAssistant.whenPersisted();
  const outcome = await PgChatSync.push(threadId);
  switch (outcome) {
    case "pushed":
      return true;
    case "thread-deleted":
      return replaceDeleted(threadId);
    case "project-deleted":
    case "no-project":
    case "over-limit":
    case "failed":
      return false;
  }
};

/**
 * Workspaces whose conversation was replaced and not yet named over the
 * account's copy, for the chat effect to name when it next opens one
 * (HOO-1921): replaced while another project was open, or the open one
 * while its reopen runs, since a switch then takes the notice down.
 *
 * In this tab's memory only, like the notice itself: a reload drops it.
 */
const replaced = new Set<string>();

/**
 * Whether `workspaceId`'s conversation was replaced and not yet named, once:
 * the answer is taken, so the notice shows a single time.
 */
export const takeReplaced = (workspaceId: string) =>
  replaced.delete(workspaceId);

/**
 * Drop every pending replacement, when the account changes: the next
 * account's, or no account's, conversations were never replaced.
 */
export const forgetReplacements = () => replaced.clear();

/**
 * Forget a thread the server has closed, and open a new one in its place.
 *
 * The panel leaves the dead thread before its file goes, and waits for the
 * store's last write to it: a message sent while `forget` waits on the lock
 * was written into the file `forget` then deleted, and vanished with the
 * reply streaming after it. Typed while no thread is open, it is adopted by
 * the next one (`PgAssistant.loadThread`).
 *
 * The user is told (`PgAssistant.markReplaced`): at once when the panel
 * shows the thread, else when its project's thread opens next
 * (`takeReplaced`).
 *
 * @returns whether the thread is forgotten
 */
const replaceDeleted = async (threadId: string): Promise<boolean> => {
  const account = PgSession.get()?.id;
  const workspaceId = await PgThreadIndex.workspaceOf(threadId);
  if (!workspaceId) return true;

  // Only when the panel is still showing the dead thread on the workspace
  // it belongs to. Switched away, nothing is closed or reopened here; the
  // replacement is left pending for the next open (below).
  const showing =
    PgAssistant.threadId === threadId &&
    PgExplorer.currentWorkspaceId === workspaceId;
  if (showing) PgAssistant.closeThread();
  await PgAssistant.whenPersisted();

  const forgotten = await PgThreadIndex.forget(workspaceId);

  // Asked again after every wait: `forget` waits on the sync lock, and the
  // user may meanwhile have switched project, away or back, or account
  const isSameAccount = () => PgSession.get()?.id === account;
  const isCurrentWorkspace = () =>
    PgExplorer.currentWorkspaceId === workspaceId;
  /** Named when this project opens next; never for another account's */
  const leavePending = () => {
    if (forgotten && isSameAccount()) replaced.add(workspaceId);
    return forgotten;
  };

  // The explorer sets the workspace before it announces the switch, so the
  // panel may still hold the last project's thread here: left for the open
  // that announcement brings
  if (!isCurrentWorkspace()) return leavePending();
  // Came back during the waits, and the open read the index before `forget`
  const onDead = PgAssistant.threadId === threadId;
  if (!showing && !onDead) return leavePending();
  if (onDead) {
    PgAssistant.closeThread();
    await PgAssistant.whenPersisted();
    if (!isCurrentWorkspace()) return leavePending();
  }

  // Named before the reopen, so the notice is up while the account's copy
  // loads. Not forgotten, nothing was replaced; signed out meanwhile, it is
  // no longer this account's conversation to explain. Raised even if the
  // reopen or the adoption fails: the account deleted the conversation
  // either way, and the notice says why it is gone from the panel.
  if (forgotten && isSameAccount()) {
    // Also pending until the reopen ends with the notice up: a switch during
    // it closes the thread, and with it the notice
    replaced.add(workspaceId);
    PgAssistant.markReplaced();
  }
  const closes = PgAssistant.closes;

  // Not forgotten, the same thread opens again, which is still better than
  // a panel with nothing open; it is pushed again on the next turn
  try {
    const next = await PgThreadIndex.ensure(workspaceId);
    // Switched during the read: that open's `closeThread` took the notice
    // down, so it waits for this project's next open instead. Reopened
    // whatever the account: the dead thread is closed, and nothing else
    // reopens one after a session that merely expired.
    if (!isCurrentWorkspace()) return leavePending();
    await openThread(workspaceId, next);
  } catch (e) {
    report(`reopen ${workspaceId} after its thread was deleted`, e);
  }
  // The panel never left the conversation since the mark: the notice was
  // named over it, and is up or was dismissed, so the stand-in goes. Left by
  // a switch, even one back here, it stays for this project's next open.
  // Counted, not compared by thread id: adoption repoints the thread.
  if (PgAssistant.closes === closes) replaced.delete(workspaceId);
  return forgotten;
};
