// TODO(ui-migration 1.4): a feature importing a feature; chat sync runs only for a signed-in session
import { PgSession } from "@/features/auth";
import { isNetworkFailure } from "@/shared/lib/ai";
import { createLogger } from "@/shared/lib/logger";
import { timeoutErrorOf, timeoutSignal } from "@/shared/lib/timeout-signal";

import type { ChatItem } from "../../../views/sidebar/assistant/store";
import { batchPush, MAX_BATCH_BYTES } from "./chat-batch.mjs";
import {
  decodeThread,
  encodeThread,
  mergeThreads,
  versionOf,
} from "./chat-codec";
import {
  type ChatLimitExceeded,
  NO_PROJECT_REASON,
  readChatLimitExceeded,
} from "./chat-limits.mjs";
import { PgChatStorage, withoutTruncationNotice } from "./chat-storage";
import { DELETED_REASON, isDeletedScope } from "./deleted.mjs";
import { report, reportRefused } from "./diagnostics";
import { sha256 } from "./snapshot";
import { PgSyncClient } from "./sync-client";
import { LOCKED_REQUEST_MS, withSyncLock } from "./sync-lock";
import { PgThreadFence } from "./thread-fence";
import { PgThreadIndex } from "./thread-index";

/**
 * What a hand-over managed.
 *
 * `handedOver` is the threads this device may drop: the server holds them, or
 * has closed them under a project it still has. Each carries a hash of the
 * copy read before its push, because a sign-out drops them only after its
 * request: a thread written to in between holds something the server never
 * took. `complete` says whether that was all of them, which is the only thing
 * that licenses dropping the directory wholesale.
 */
export interface HandOver {
  handedOver: HandedThread[];
  complete: boolean;
}

/** A thread the server took, and the hash of the copy it was pushed from */
interface HandedThread {
  id: string;
  hash: string;
}

/** One of the account's threads as a list answers it, without its messages */
interface AccountThread {
  id: string;
  projectId?: string;
}

/**
 * How a push ended.
 *
 * - `pushed`: the server holds the thread.
 * - `thread-deleted`: the server has tombstoned this thread and will not take
 *   it again, while its project is live -- a tutorial started again on
 *   another device. The caller replaces the thread.
 * - `project-deleted`: the thread's project is tombstoned, so no thread
 *   under it can be pushed. The caller leaves it for the user's answer about
 *   the project (`SyncBanner`): "keep as new" carries the conversation,
 *   "delete" drops it.
 * - `no-project`: the account holds no row for the thread's project yet: a
 *   project made while signed out, whose thread the sign-in dump uploads
 *   before the project. The thread stays, owed, and is pushed again once the
 *   server accepts its project (`awaiting`).
 * - `over-limit`: the account is at a cap in `CHAT_LIMITS`. The thread stays,
 *   owed, and `limit()` names the cap for the panel.
 * - `failed`: nothing is known; the thread stays and is tried again. Also a
 *   thread pushed whole but for items too large for any batch: those stay on
 *   this device, so a sign-out must not drop the thread, and the retry sends
 *   the rest again, which the server's upsert makes harmless.
 *
 * Neither deletion is `failed`: a failed thread is tried again on every
 * turn, and a tombstone never lifts.
 */
export type PushOutcome =
  | "pushed"
  | "thread-deleted"
  | "project-deleted"
  | "no-project"
  | "over-limit"
  | "failed";

/**
 * Whether this device may drop its copy after the push.
 *
 * Named positively, so an outcome added later has to opt in to deletion.
 * `project-deleted` is not in it: that thread is waiting for the user's
 * answer about the project, and `releaseLocalProjects` keeps the project
 * for the same answer -- the two hand-overs have to make the same trade.
 */
export const isHandedOver = (outcome: PushOutcome) =>
  outcome === "pushed" || outcome === "thread-deleted";

/** `PgChatSync.limit`, for the layers above through `index.ts` */
export const chatSyncLimit = () => PgChatSync.limit();

/** `PgChatSync.onDidChangeLimit`, for the layers above through `index.ts` */
export const onDidChangeChatSyncLimit = (cb: () => void) =>
  PgChatSync.onDidChangeLimit(cb);

/** How a read of the server's copy of one thread ended; see `PgChatSync._pull` */
type Pulled =
  | { kind: "items"; items: ChatItem[]; offered: number }
  | { kind: "missing" }
  | { kind: "refused"; status: number }
  | { kind: "failed"; error: unknown };

const log = createLogger("persistence:chat-sync");

/**
 * Whether the server's copy holds every local item at a version at least as
 * new: each id present, and `versionOf` not older. A version that does not
 * parse (`NaN`) holds nothing, on either side.
 */
const isHeldBy = (
  server: readonly ChatItem[],
  local: readonly ChatItem[]
): boolean => {
  const versions = new Map(server.map((item) => [item.id, versionOf(item)]));
  return local.every((item) => {
    const held = versions.get(item.id);
    return held !== undefined && held >= versionOf(item);
  });
};

/**
 * Mirror local threads to Postgres.
 *
 * Every id is minted on the client and the server keeps the newer copy of
 * each, so a push is safe to repeat: signing in on a third device, or
 * retrying after a failure, writes only what is new or has changed since.
 */
export class PgChatSync {
  /**
   * Merge the server's copy of a thread into the stored one, newest copy of
   * each item winning and local on a tie.
   *
   * Only for a thread the panel does not have open. For the open one, storage
   * lags memory -- the store's writes are queued on its own chain, which this
   * read and write are not on -- so writing a merge of the stored copy back
   * can drop an item the panel added a moment ago. That one goes to
   * `PgAssistant.foldIn` instead; `openThread` decides which.
   *
   * @returns the merged thread, or the server's copy alone when the stored one
   * could not be read
   */
  static async storeMerged(
    threadId: string,
    fromServer: ChatItem[]
  ): Promise<ChatItem[]> {
    // No `try` of its own: `PgChatStorage` reports and swallows its failures,
    // answering `null` for a read that failed
    const local = await PgChatStorage.read(threadId);
    // Nothing is written back over a thread this device could not read. The
    // merge is a union by id, so treating an unreadable file as empty would
    // replace it with the server's half -- destroying exactly the messages
    // that had not been uploaded yet. The server's copy is still returned, so
    // the panel shows what the account has.
    if (local === null) return fromServer;

    const merged = mergeThreads(fromServer, local);
    await PgChatStorage.write(threadId, merged);
    return merged;
  }

  /**
   * The server's copy of a thread, without touching storage.
   *
   * @returns the thread's items; **`"missing"`** when the server has never
   * seen the thread; or `null` when sync is unavailable or the request
   * failed. The last two are kept apart because a caller acts on the second:
   * a thread the server lacks is a reason to go looking for the account's
   * own, and a failed request is not -- adopting on it reloaded the open
   * thread mid-turn, denying the card the user had not answered.
   */
  static async fetchThread(
    threadId: string
  ): Promise<ChatItem[] | "missing" | null> {
    if (!(await PgChatSync._ready())) return null;

    const pulled = await PgChatSync._pull(threadId);
    switch (pulled.kind) {
      // A thread this browser started and has not pushed yet does not exist
      // on the server, and saying so is the honest answer rather than a
      // fault: there is simply nothing to merge in.
      case "missing":
        return "missing";
      case "refused":
        reportRefused(`pull ${threadId}`, { status: pulled.status });
        return null;
      case "failed":
        report(`pull ${threadId}`, pulled.error);
        return null;
      case "items": {
        // The server's own count, before decoding. A message that reached
        // Postgres and then failed to decode here is invisible everywhere
        // else: the thread simply looks shorter than it is.
        const { items, offered } = pulled;
        if (items.length < offered) {
          report(
            `pull ${threadId}: dropped ${
              offered - items.length
            } of ${offered} server item(s) as unreadable`,
            null
          );
        }
        return items;
      }
    }
  }

  /**
   * `GET /api/conversations?threadId=`, given `LOCKED_REQUEST_MS` to answer,
   * without a readiness check or a report: each caller decides what a failure
   * means. `offered` is how many items the server sent before decoding.
   */
  private static async _pull(threadId: string): Promise<Pulled> {
    // An account deletion waits on every thread's read (`syncedThreads`)
    const deadline = timeoutSignal(LOCKED_REQUEST_MS);
    try {
      const response = await PgSession.fetchAuthed(
        `/api/conversations?threadId=${encodeURIComponent(threadId)}`,
        { credentials: "include", cache: "no-store", signal: deadline }
      );
      if (response.status === 404) return { kind: "missing" };
      if (!response.ok) return { kind: "refused", status: response.status };
      const body = await response.json();
      return {
        kind: "items",
        items: decodeThread(body?.items),
        offered: Array.isArray(body?.items) ? body.items.length : 0,
      };
    } catch (error) {
      return { kind: "failed", error: timeoutErrorOf(error, deadline) };
    }
  }

  /** @returns how the push ended -- see `PushOutcome` */
  static async push(threadId: string): Promise<PushOutcome> {
    if (!(await PgChatSync._ready())) return "failed";
    // Under the sync lock from the owner check to the last POST: another
    // tab's `PgThreadFence.settle` runs under it, and could otherwise fence
    // the thread after the check while the copy read before still went up
    return withSyncLock(() => PgChatSync._pushOwned(threadId));
  }

  /** `push`, under the sync lock */
  private static async _pushOwned(threadId: string): Promise<PushOutcome> {
    // Only while the folder is recorded as this account's: the owner is
    // written by the sign-in's `PgThreadFence.settle`, or claimed here when
    // nobody owns the folder, which retries a sign-in whose owner write
    // failed. Under another owner the folder may hold that account's
    // threads. A fenced thread can still be written back by a tab that had
    // it open. Refused either way, which keeps it out of a sign-out's
    // `forget` too.
    const userId = PgSession.get()?.id;
    if (!userId) return "failed";
    // Refused as well when storage could not say, which the fence has already
    // reported: blamed on another account, a closed database reached Sentry
    // as one (SOLANA-PLAYGROUND-1C). The next turn's push asks again, which
    // a passing fault clears; a corrupt owner file waits for a `settle`.
    const claim = await PgThreadFence.claimUnowned(userId);
    if (claim === "another")
      PgChatSync._reportRefusal("the chat folder is another account's");
    if (claim !== "owned") return "failed";
    const fence = await PgThreadFence.fenceOf(threadId);
    if (fence === "named")
      PgChatSync._reportRefusal("a fence names the thread");
    if (fence !== "none") return "failed";

    const items = await PgChatStorage.read(threadId);
    // "The thread is now on the server" is a claim, and the caller deletes on
    // it. It cannot be made about a thread this device could not read.
    if (items === null) return "failed";
    if (!items.length) return "pushed";

    // Every thread belongs to a workspace, and the server stores the pair.
    // A thread the index has lost is one nothing can open, so pushing it
    // would only put an orphan in Postgres.
    const projectId = await PgThreadIndex.workspaceOf(threadId);
    if (!projectId) {
      report(`push ${threadId}: no workspace in the index`, null);
      return "failed";
    }

    // In batches under the server's caps: a thread sent whole outgrew the
    // byte cap and got a 413 on every push, for good. The server upserts by
    // id, so the batches land what one body would have.
    const { bodies, oversized } = batchPush(
      { threadId, projectId },
      // The truncation notice is this device's own bookkeeping. The server
      // keeps every message, so uploading it would tell the next device that
      // history it can still read is gone.
      encodeThread(withoutTruncationNotice(items))
    );

    // Said before the batches go, so a batch that fails cannot hide it, and
    // once per item: the push is retried every turn, and a report each time
    // would crowd every other failure out of the diagnostics
    const unreported = oversized.filter(
      (id) => !PgChatSync._oversizedReported.has(`${threadId}:${id}`)
    );
    if (unreported.length) {
      unreported.forEach((id) =>
        PgChatSync._oversizedReported.add(`${threadId}:${id}`)
      );
      report(
        `push ${threadId}: larger than the ${MAX_BATCH_BYTES}-byte batch cap, kept on this device only: ${unreported.join(
          ", "
        )}`,
        // eslint-disable-next-line unicorn/no-null -- no cause, as every other `report` here says it
        null
      );
    }

    for (const body of bodies) {
      const outcome = await PgChatSync._post({ threadId, userId }, body);
      if (outcome === "no-project" && PgChatSync._isSignedInAs(userId))
        PgChatSync._awaiting.set(threadId, projectId);
      if (outcome !== "pushed") return outcome;
    }
    PgChatSync._awaiting.delete(threadId);
    // This thread is on the server. Another one refused for a cap still holds
    // the row: a push that grew nothing passes at the cap too.
    PgChatSync._setLimit(threadId, undefined);
    // The rest is on the server, but not the whole thread: a sign-out drops
    // only what the server holds, so this one must not read as `pushed`
    return oversized.length ? "failed" : "pushed";
  }

  /**
   * Say once per reason that pushes are refused: a refusal repeats on every
   * turn, and would crowd every other failure out of the diagnostics.
   */
  private static _reportRefusal(reason: string) {
    if (PgChatSync._refusalsReported.has(reason)) return;
    PgChatSync._refusalsReported.add(reason);
    report(`push refused: ${reason}`, new Error(reason));
  }

  /** Every reason `_reportRefusal` has reported */
  private static _refusalsReported = new Set<string>();

  /**
   * The cap the latest refused push named, while any thread refused for a cap
   * has not been taken since; otherwise `undefined`. What the assistant
   * panel says while it holds.
   */
  static limit(): ChatLimitExceeded | undefined {
    return [...PgChatSync._limited.values()].at(-1);
  }

  /** Fires whenever `limit()` changes */
  static onDidChangeLimit(cb: () => void): { dispose: () => void } {
    PgChatSync._limitListeners.add(cb);
    return { dispose: () => PgChatSync._limitListeners.delete(cb) };
  }

  /**
   * The threads refused with `no-project` for a project, to push again once
   * the server accepts that project. In memory: a reload pushes every thread
   * again anyway, on the next sign-in dump or turn.
   */
  static awaiting(projectId: string): string[] {
    return [...PgChatSync._awaiting]
      .filter(([, waitsOn]) => waitsOn === projectId)
      .map(([threadId]) => threadId);
  }

  /**
   * Forget the caps and the waits this tab holds: they are one account's, and
   * the next account's pushes say their own. Called on every session change.
   */
  static forgetAccountState() {
    PgChatSync._awaiting.clear();
    if (!PgChatSync._limited.size) return;
    PgChatSync._limited.clear();
    PgChatSync._emitLimit();
  }

  /**
   * Forget the cap and the wait of one thread: `PgThreadIndex` has removed
   * it or moved it to a fresh id, so no push under this id will clear them.
   */
  static forgetThread(threadId: string) {
    PgChatSync._awaiting.delete(threadId);
    PgChatSync._setLimit(threadId, undefined);
  }

  /**
   * Whether the account a push was sent for is still the signed-in one. A
   * session change mid-request has already forgotten that account's caps and
   * waits, and its answer must not put them back for the next account.
   */
  private static _isSignedInAs(userId: string) {
    return PgSession.get()?.id === userId;
  }

  /** Record a thread refused for a cap, or `undefined` once it is taken */
  private static _setLimit(
    threadId: string,
    limit: ChatLimitExceeded | undefined
  ) {
    const before = PgChatSync.limit();
    if (limit) {
      // Re-inserted, so the latest refusal is the one `limit()` names
      PgChatSync._limited.delete(threadId);
      PgChatSync._limited.set(threadId, limit);
    } else {
      PgChatSync._limited.delete(threadId);
    }
    if (PgChatSync.limit() !== before) PgChatSync._emitLimit();
  }

  private static _emitLimit() {
    for (const cb of PgChatSync._limitListeners) cb();
  }

  /** Thread id to the cap its latest push was refused for */
  private static readonly _limited = new Map<string, ChatLimitExceeded>();
  private static readonly _limitListeners = new Set<() => void>();

  /** Thread id to the project id it waits on */
  private static readonly _awaiting = new Map<string, string>();

  /** `<threadId>:<itemId>` of every item `push` has reported as too large */
  private static _oversizedReported = new Set<string>();

  /** One batch of a push. @returns how it ended -- see `PushOutcome` */
  private static async _post(
    { threadId, userId }: { threadId: string; userId: string },
    body: string
  ): Promise<PushOutcome> {
    // Sent under the sync lock (`push`): a stalled request would hold every
    // tab's sync with it
    const deadline = timeoutSignal(LOCKED_REQUEST_MS);
    try {
      const response = await PgSession.fetchAuthed("/api/conversations", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body,
        signal: deadline,
      });
      if (response.ok) return "pushed";
      // Not a failure: the server has decided about this thread, and the
      // body says which tombstone it hit. Reported anyway, so the console
      // says why a thread stopped syncing.
      if (response.status === 410) {
        const scope = await PgChatSync._deletedScope(response);
        if (scope === "unknown") {
          report(`push ${threadId}: unrecognised HTTP 410`, null);
          return "failed";
        }
        report(`push ${threadId}: ${scope} deleted on the server`, null);
        return scope === "project" ? "project-deleted" : "thread-deleted";
      }
      // Expected, not a failure: a project made while signed out is uploaded
      // after its thread (HOO-2882). Unreported; the caller keeps it owed.
      if (response.status === 409) {
        const said = await PgChatSync._body(response);
        if (said?.reason === NO_PROJECT_REASON) return "no-project";
      }
      // An account cap, named for the panel. The body cap's 413 carries
      // `too-large` and no figure, and stays an ordinary failure.
      if (response.status === 413) {
        const limit = readChatLimitExceeded(await PgChatSync._body(response));
        if (limit) {
          if (PgChatSync._isSignedInAs(userId))
            PgChatSync._setLimit(threadId, limit);
          PgChatSync._reportRefusal(`account cap: ${limit.reason}`);
          return "over-limit";
        }
      }
      reportRefused(`push ${threadId}`, { status: response.status });
      return "failed";
    } catch (e) {
      report(`push ${threadId}`, timeoutErrorOf(e, deadline));
      return "failed";
    }
  }

  /** A refusal's JSON body, or `undefined` when it has none that parses */
  private static async _body(
    response: Response
  ): Promise<{ reason?: unknown } | undefined> {
    try {
      return await response.json();
    } catch (e) {
      // The caller reads a missing body as "not ours" and reports the status;
      // this says why the body did not read, without its contents
      report("read conversation refusal body", e);
      return undefined;
    }
  }

  /**
   * Which tombstone a 410 names.
   *
   * Only our own 410 counts: the body has to carry `reason: "deleted"` and a
   * scope, as `api/conversations.mjs` sends them. Anything else -- a body
   * that cannot be read, a platform's or a proxy's 410 page -- is `unknown`,
   * and the push counts as failed: nothing is known, so nothing may be
   * dropped. The caller acts on `thread` by forgetting the conversation, and
   * a status alone must not be what decides that.
   */
  private static async _deletedScope(
    response: Response
  ): Promise<"project" | "thread" | "unknown"> {
    let body: { reason?: unknown; scope?: unknown } | null = null;
    try {
      body = await response.json();
    } catch (e) {
      report("read 410 body", e);
      return "unknown";
    }
    if (body?.reason !== DELETED_REASON) return "unknown";
    return isDeletedScope(body.scope) ? body.scope : "unknown";
  }

  /**
   * Point a workspace at the account's conversation, when the thread this
   * device has for it is one the server has never seen.
   *
   * Sign-out clears the thread index, and a browser that has never seen the
   * account never had one -- so the next open mints a fresh thread id, and a
   * pull by that id finds nothing. The account's thread is still there, keyed
   * by a thread id only the server now knows. This asks by project instead
   * and adopts the newest thread.
   *
   * Anything already in the local thread is carried across rather than left
   * behind: it was typed on this workspace and belongs with its conversation.
   * The newer copy of an id wins, local on a tie -- `mergeThreads`' rule.
   *
   * @returns the thread the workspace now points at, when that changed
   */
  static async adoptAccountThread(workspaceId: string): Promise<string | null> {
    if (!(await PgChatSync._ready())) return null;

    const threads = await PgChatSync._fetchThreads(
      `threads of ${workspaceId}`,
      `/api/conversations?projectId=${encodeURIComponent(workspaceId)}`
    );
    return threads ? PgChatSync._adoptNewest(workspaceId, threads) : null;
  }

  /**
   * A list of the account's threads, newest first, as the server orders them.
   *
   * Given `LOCKED_REQUEST_MS` to answer: a sign-in holds every project's
   * pushes until its adoption is done.
   *
   * @returns `undefined` when the request failed, which is reported
   */
  private static async _fetchThreads(
    what: string,
    url: string
  ): Promise<AccountThread[] | undefined> {
    const deadline = timeoutSignal(LOCKED_REQUEST_MS);
    try {
      const response = await PgSession.fetchAuthed(url, {
        credentials: "include",
        cache: "no-store",
        signal: deadline,
      });
      if (!response.ok) {
        reportRefused(what, { status: response.status });
        return undefined;
      }
      const threads: unknown = (await response.json())?.threads;
      return Array.isArray(threads)
        ? threads.filter((t) => typeof t?.id === "string")
        : [];
    } catch (e) {
      report(what, timeoutErrorOf(e, deadline));
      return undefined;
    }
  }

  /** `adoptAccountThread`, given the account's threads on the workspace */
  private static async _adoptNewest(
    workspaceId: string,
    threads: AccountThread[]
  ): Promise<string | null> {
    const local = await PgThreadIndex.get(workspaceId);
    const ids = threads.map((t) => t.id);
    const remote: string | undefined = ids[0];
    if (!remote || (local && ids.includes(local))) return null;

    if (local) {
      const items = await PgChatStorage.read(local);
      // Neither file is touched unless both could be read: moving what could
      // not be read would lose it, and writing over what could not be read
      // would lose that instead
      if (items === null) return null;
      if (items.length) {
        const existing = await PgChatStorage.read(remote);
        if (existing === null) return null;
        await PgChatStorage.write(remote, mergeThreads(existing, items));
      }
    }

    await PgThreadIndex.set(workspaceId, remote);
    if (local) await PgChatStorage.remove(local);
    return remote;
  }

  /**
   * `adoptAccountThread` for every workspace this device has a thread for.
   *
   * Runs at sign-in ahead of the dump. Afterwards would be too late: the dump
   * uploads a freshly minted thread as a conversation of its own, and from
   * then on the server knows it, so nothing would ever look for the older one.
   *
   * One request for the whole account, not one per workspace: this runs on
   * every load with a session, and a browser full of projects sent a burst of
   * them each time (HOO-3252). `CHAT_LIMITS.threads` keeps the answer small.
   *
   * @returns whether the dump may follow. Not when the account's threads could
   * not be read: every thread minted here would go up at once as a second
   * conversation on a project that may already have one.
   */
  static async adoptAccountThreads(): Promise<boolean> {
    if (!(await PgChatSync._ready())) return false;

    const workspaceIds = Object.keys(await PgThreadIndex.all());
    if (!workspaceIds.length) return true;

    const threads = await PgChatSync._fetchThreads(
      "threads of the account",
      "/api/conversations"
    );
    if (!threads) return false;

    await Promise.all(
      workspaceIds.map((workspaceId) =>
        PgChatSync._adoptNewest(
          workspaceId,
          threads.filter((t) => t.projectId === workspaceId)
        )
      )
    );
    return true;
  }

  /**
   * Push every local thread: the sign-in dump, and a sign-out's upload half,
   * whose result goes to `forget` once the server has ended the session.
   *
   * @returns which threads this device may drop -- the server holds them, or
   * has closed them under a live project -- or `null` when this device
   * could not enumerate its own. `null` rather than an empty result on
   * purpose: "I could not look" and "there were none" license entirely
   * different things at the other end.
   */
  static async pushAll(): Promise<HandOver | null> {
    if (!(await PgChatSync._ready())) return null;

    // The index first: it is what knows which workspace each thread belongs
    // to -- a push has to name one -- and reading it is also what gives a
    // thread file still named after its workspace an id of its own. Listing
    // the directory before that would enumerate names the rename is about to
    // invalidate.
    const indexed = Object.values(await PgThreadIndex.all());

    // And the directory as well, because it is the one that can say "I could
    // not look". Not `[].every(Boolean)`, which is `true`: without this a
    // device that could not list its own threads reported that all of them
    // had been handed over, and sign-out cleared local history on that
    // answer. The index cannot stand in for it -- an unreadable index reads
    // as an empty one.
    const stored = await PgChatStorage.threadIds();
    if (stored === null) return null;

    // A thread the index has not placed is still pushed, and still fails:
    // `push` refuses one it cannot name a workspace for, which keeps it on
    // the device rather than dropping it.
    const threadIds = [...new Set([...indexed, ...stored])];

    // A thread the server has closed under a live project counts as handed
    // over: it will never take it again, and keeping the file for the next
    // user of this browser protects nothing. One under a deleted project
    // stays, like the project it belongs to -- see `isHandedOver`.
    //
    // Hashed before the push reads it, so a write landing in between leaves
    // the stored copy newer than the hash, and `forget` keeps it.
    const outcomes = await Promise.all(
      threadIds.map(async (id) => {
        const hash = await PgChatSync._hashOf(id);
        const handedOver = isHandedOver(await PgChatSync.push(id));
        return hash !== null && handedOver ? { id, hash } : null;
      })
    );
    const handedOver = outcomes.filter((o): o is HandedThread => o !== null);
    return {
      handedOver,
      complete: handedOver.length === threadIds.length,
    };
  }

  /**
   * The threads the server already holds, read without pushing anything: an
   * account deletion's hand-over, whose result goes to `forget` once the
   * server has deleted the account. Pushing first would make work the
   * account never held "saved" seconds before it is deleted.
   *
   * The threads are those `pushAll` would push, and a thread is in only when
   * the server's copy (`GET /api/conversations`, as a pull reads it) holds
   * every local item -- the truncation notice aside, which `push` never
   * uploads -- at a version at least as new (`isHeldBy`). A thread the server
   * lacks or has deleted (404), a read that fails, a local copy that cannot
   * be read, a thread a fence names, and every thread while another account
   * owns the folder, stay on this device: logged, not reported, since each
   * is an answer this hand-over expects, except a read the server refused
   * with any other status, or one that failed for a reason other than the
   * network dropping, which is reported. An empty thread is in, as
   * `push` counts it pushed.
   *
   * Hashed from the copy compared, as `pushAll` hashes before its push, so a
   * write landing afterwards leaves the stored copy newer than the hash and
   * `forget` keeps it.
   *
   * Runs while `PgSession.isEnding` holds pushes off, so its readiness is
   * the session and the sync service alone.
   *
   * @returns as `pushAll`, `null` when this device could not enumerate its
   * threads or sync is unavailable
   */
  static async syncedThreads(): Promise<HandOver | null> {
    // Every thread stays: `forget` keeps all of them for `null`
    const keepAll = (why: string) => {
      log.info("chats kept: the server's copies were not read", {
        context: { why },
      });
      // eslint-disable-next-line unicorn/no-null -- `HandOver | null`, the contract `pushAll` and `forget` share: "could not look"
      return null;
    };
    const userId = PgSession.get()?.id;
    if (!userId) return keepAll("nobody is signed in");
    if (!(await PgSyncClient.available())) {
      return keepAll("sync is unavailable");
    }

    const indexed = Object.values(await PgThreadIndex.all());
    const stored = await PgChatStorage.threadIds();
    if (stored === null) return keepAll("the stored threads cannot be listed");
    const threadIds = [...new Set([...indexed, ...stored])];

    // Another account's threads are not this one's to drop
    if (await PgThreadFence.isOwnedByAnother(userId)) {
      log.info("chats kept: the folder is not known to be this account's", {
        context: { threads: threadIds.length },
      });
      return { handedOver: [], complete: threadIds.length === 0 };
    }

    const outcomes = await Promise.all(
      threadIds.map((id) => PgChatSync._syncedThread(id))
    );
    const handedOver = outcomes.filter(
      (o): o is HandedThread => o !== undefined
    );
    return {
      handedOver,
      complete: handedOver.length === threadIds.length,
    };
  }

  /** One thread of `syncedThreads`: its hash when the server holds it, else why not, logged */
  private static async _syncedThread(
    threadId: string
  ): Promise<HandedThread | undefined> {
    const keep = (why: string) => {
      log.info("chat kept: not known to be on the server", {
        context: { threadId, why },
      });
      return undefined;
    };
    const fence = await PgThreadFence.fenceOf(threadId);
    if (fence === "named") return keep("fenced");
    if (fence === "unknown") return keep("the fences cannot be read");

    const local = await PgChatStorage.read(threadId);
    if (local === null) return keep("unreadable here");
    // `_hashOf`'s hash, of the very copy compared below
    const hash = await sha256(JSON.stringify(local));
    const owed = withoutTruncationNotice(local);
    if (!owed.length) return { id: threadId, hash };

    const pulled = await PgChatSync._pull(threadId);
    switch (pulled.kind) {
      case "missing":
        return keep("not on the server");
      case "refused":
        // A 404 is `missing`, which the hand-over expects; any other refusal
        // (a 401, a 5xx) keeps the thread for a reason the team must hear of
        report(
          `read held thread ${threadId}: HTTP ${pulled.status}`,
          new Error(`thread read answered ${pulled.status}`)
        );
        return undefined;
      case "failed":
        // A dropped connection is the user's network; anything else (a body
        // that does not parse, a read out of time, a fault of ours) is reported
        if (isNetworkFailure(pulled.error)) {
          log.info("chat kept: not known to be on the server", {
            context: { threadId, why: "read failed", error: pulled.error },
          });
        } else {
          report(`read held thread ${threadId}`, pulled.error);
        }
        return undefined;
      case "items":
        return isHeldBy(pulled.items, owed)
          ? { id: threadId, hash }
          : keep("an item is missing or newer here");
    }
  }

  /**
   * Forget the threads a sign-out's `pushAll` handed over.
   *
   * Separate from the push because a sign-out spans both: the push runs while
   * the request is still authenticated, and this only once the server has
   * ended the session. A sign-out that fails leaves the user signed in, with
   * every thread still on the device.
   *
   * A thread is only dropped once the server holds it, or has closed it
   * under a project it still has (`isHandedOver`). A failed push leaves
   * that thread where it is and the next sign-in tries again -- losing
   * messages to a flaky network is the worse failure, and the cost of being
   * wrong the other way is that the next user of this browser sees a thread
   * that is not theirs.
   *
   * Decided per thread, not for the set. It used to be all-or-nothing, and
   * that got both halves of the trade wrong at once: one thread failing to
   * upload kept every *other* thread on the device too -- including ones the
   * account demonstrably already held, which had nothing left to lose -- so a
   * single flaky request handed the next user the entire transcript. Nothing
   * was gained for it: the failed thread is kept either way.
   *
   * And only while it still holds what was pushed. The sign-out request runs
   * between the push and this, with the panel still open: a reply finishing
   * or a message sent in that window was written after the push, and dropping
   * the thread deleted it unsent.
   */
  static async forget(handed: HandOver | null): Promise<void> {
    if (!handed) return;

    const unchanged = (
      await Promise.all(
        handed.handedOver.map(async ({ id, hash }) =>
          (await PgChatSync._hashOf(id)) === hash ? id : null
        )
      )
    ).filter((id): id is string => id !== null);

    // Wholesale when everything made it and nothing has been written since,
    // because that is the one case where dropping the directory itself is
    // provably safe -- and it takes with it anything `threadIds` does not
    // enumerate, which a file-by-file delete would leave behind for the next
    // account to inherit. A thread that appeared since was never pushed.
    const stored = await PgChatStorage.threadIds();
    const untouched =
      handed.complete &&
      unchanged.length === handed.handedOver.length &&
      stored !== null &&
      stored.every((id) => unchanged.includes(id));
    if (untouched) {
      await PgChatStorage.clear();
      // The directory went with it, but the index also caches that migration
      // has run -- and for the next user of this browser it has not.
      await PgThreadIndex.clear();
      // Nothing left belongs to this account, so the next account's sign-in
      // has nothing to fence. A partial hand-over keeps the owner: what failed
      // to upload is this account's, and must not upload into the next one.
      // So does a removal that failed, which `clear` only reports: checked
      // on what is left, not on what was meant to go
      const left = await PgChatStorage.threadIds();
      if (left?.length === 0) await PgThreadFence.clearOwner();
      return;
    }

    // Partial: the index keeps pointing at the threads that stayed, and at
    // the ones just removed. A stale entry costs an empty thread on the next
    // open, which `PgChatStorage.read` answers with `[]` -- not the wrong
    // account's messages, which is what this is protecting.
    await Promise.all(unchanged.map((id) => PgChatStorage.remove(id)));
  }

  /** A hash of the stored thread, or `null` when it cannot be read */
  private static async _hashOf(threadId: string): Promise<string | null> {
    const items = await PgChatStorage.read(threadId);
    return items === null ? null : sha256(JSON.stringify(items));
  }

  /** No push may start while a sign-out tears down or an account deletion is under way, see `PgSession.isEnding` */
  private static async _ready() {
    return (
      !!PgSession.get() &&
      !PgSession.isEnding &&
      (await PgSyncClient.available())
    );
  }
}

if (import.meta.vitest) {
  const { describe, it, expect, vi, beforeAll, beforeEach, afterEach } =
    import.meta.vitest;
  type Mock = import("vitest").Mock;
  type BackendParams =
    import("../../../views/sidebar/assistant/store").BackendParams;
  describe("features/persistence/model/chat-sync", () => {
    let uuid: typeof import("@/shared/lib/ids").uuid;
    let PgFs: typeof import("../../../utils/explorer/fs").PgFs;
    beforeAll(async () => {
      ({ uuid } = await import("@/shared/lib/ids"));
      ({ PgFs } = await import("../../../utils/explorer/fs"));
    });
    /**
     * A minted id, but the same one every time a key is asked for.
     *
     * The merge test writes `item(2)` locally and has the server answer with
     * `item(2)` as well, and proves the pull does not duplicate it -- which only
     * means anything while the two share an id. So the ids are real uuids rather
     * than hand-written strings, and stable rather than fresh per call.
     */
    const minted = new Map<string, string>();
    const idOf = (key: string): string => {
      const known = minted.get(key);
      if (known) return known;

      const fresh = uuid();
      minted.set(key, fresh);
      return fresh;
    };

    const item = (n: number): ChatItem => ({
      kind: "user",
      id: idOf(`item:${n}`),
      createdAt: new Date(n * 1000).toISOString(),
      text: `m${n}`,
    });

    const reply = (n: number, origin?: BackendParams): ChatItem => {
      const id = idOf(`reply:${n}`);
      const createdAt = new Date(n * 1000).toISOString();
      const text = `r${n}`;
      if (!origin) return { kind: "assistant", id, createdAt, text };
      return { kind: "assistant", id, createdAt, text, origin };
    };

    /**
     * Fetch the server's copy and merge it into storage: what `openThread` does
     * for a thread the panel does not have open.
     *
     * @returns the merged thread, or `null` when there was nothing to merge
     */
    const pull = async (threadId: string) => {
      const fromServer = await PgChatSync.fetchThread(threadId);
      if (!Array.isArray(fromServer)) return null;
      return await PgChatSync.storeMerged(threadId, fromServer);
    };

    /** Only `id` matters to sync; the rest of the session user is display */
    /** Signed in, with the sign-in's settle done, as `adopt` does it */
    const signedIn = async () => {
      await PgSession.refreshWith({
        id: "u1",
        name: undefined,
        image: undefined,
        login: undefined,
      });
      await PgThreadFence.settle("u1");
    };

    /**
     * The spy standing in for `fetch`, reinstalled for each test.
     *
     * `vi.spyOn` rather than assigning `global.fetch`: `restoreAllMocks` then
     * puts the global back afterwards, so a stub one test installed cannot answer
     * the next one's request. The stand-in it replaces comes from
     * `setupTests.ts`, which throws, so an unstubbed request fails loudly.
     */
    let fetchMock: Mock;

    beforeEach(() => {
      fetchMock = vi.spyOn(globalThis, "fetch") as unknown as Mock;
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** `/api/sync` says yes; everything else is the caller's to describe */
    const respondingWith = (
      rest: (url: string, init?: RequestInit) => unknown
    ) =>
      fetchMock.mockImplementation((url: string, init?: RequestInit) =>
        url === "/api/sync"
          ? Promise.resolve({
              ok: true,
              json: async () => ({ enabled: true, db: "ok" }),
            })
          : rest(url, init)
      );

    /** The body of the one POST that was made */
    const postedBody = () => {
      const call = fetchMock.mock.calls.find(
        ([, init]) => init?.method === "POST"
      );
      return JSON.parse(call![1].body);
    };

    describe("PgChatSync", () => {
      /** A workspace with a thread on it, which is what push needs to name one */
      let threadId: string;
      let clearFailures: typeof import("./diagnostics").clearFailures;
      let getFailures: typeof import("./diagnostics").getFailures;
      beforeAll(async () => {
        ({ clearFailures, getFailures } = await import("./diagnostics"));
      });

      beforeEach(async () => {
        // A refusal is reported once per page load, so one an earlier test
        // met would hide this test's
        PgChatSync["_refusalsReported"].clear();
        await PgChatStorage.clear();
        await PgThreadFence.clearOwner();
        await PgThreadIndex.clear();
        PgSession.reset();
        PgSyncClient.reset();
        threadId = await PgThreadIndex.ensure("w1");
      });

      it("refuses a thread while the device's threads are another account's", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgThreadFence.clearOwner();
        await PgThreadFence.settle("someone-else");
        await PgChatStorage.write(threadId, [item(1)]);

        clearFailures();
        const outcome = await PgChatSync.push(threadId);
        await PgThreadFence.clearOwner();

        expect(outcome).toBe("failed");
        expect(getFailures().map(({ what }) => what)).toEqual([
          "push refused: the chat folder is another account's",
        ]);
        expect(
          fetchMock.mock.calls.some(([, init]) => init?.method === "POST")
        ).toBe(false);
      });

      it("claims a folder nobody owns before it uploads from it", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgThreadFence.clearOwner();
        await PgChatStorage.write(threadId, [item(1)]);

        expect(await PgChatSync.push(threadId)).toBe("pushed");
        expect(await PgThreadFence.isOwnedByAnother("u2")).toBe(true);
      });

      it("refuses a thread while no owner can be recorded", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgThreadFence.clearOwner();
        await PgChatStorage.write(threadId, [item(1)]);
        const write = PgFs.writeFile.bind(PgFs);
        vi.spyOn(PgFs, "writeFile").mockImplementation(
          // eslint-disable-next-line max-params -- `PgFs.writeFile`'s own signature
          async (path, data, opts) => {
            if (path.endsWith("chats-owner.json")) throw new Error("Quota");
            return write(path, data, opts);
          }
        );
        clearFailures();

        expect(await PgChatSync.push(threadId)).toBe("failed");
        expect(getFailures().map(({ what }) => what)).toEqual([
          "write chat owner",
        ]);
      });

      it("neither uploads nor claims a folder whose owner file is corrupt", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        await PgFs.writeFile("/.config/chats-owner.json", "{not json");
        clearFailures();

        expect(await PgChatSync.push(threadId)).toBe("failed");
        expect(getFailures().map(({ what }) => what)).toEqual([
          "read chat owner: not JSON",
        ]);
        expect(
          fetchMock.mock.calls.some(([, init]) => init?.method === "POST")
        ).toBe(false);
        expect(await PgFs.readToString("/.config/chats-owner.json")).toBe(
          "{not json"
        );
      });

      // Sentry SOLANA-PLAYGROUND-1C: the browser had closed or deleted the
      // files database, and one account's own chats were reported as another's
      it("does not call the folder another account's when its owner cannot be read", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgThreadFence.clearOwner();
        await PgThreadFence.settle("u1");
        await PgChatStorage.write(threadId, [item(1)]);
        const read = PgFs.readToString.bind(PgFs);
        const reading = vi
          .spyOn(PgFs, "readToString")
          .mockImplementation(async (path) => {
            if (path.endsWith("chats-owner.json")) throw new Error("closing");
            return read(path);
          });
        clearFailures();

        expect(await PgChatSync.push(threadId)).toBe("failed");
        expect(getFailures().map(({ what }) => what)).toEqual([
          "read chat owner",
        ]);

        // The next turn's push, once the storage answers again
        reading.mockRestore();
        expect(await PgChatSync.push(threadId)).toBe("pushed");
      });

      it("does not say a fence names a thread when the fences cannot be listed", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        vi.spyOn(PgFs, "readDir").mockRejectedValue(new Error("closing"));
        clearFailures();

        expect(await PgChatSync.push(threadId)).toBe("failed");
        expect(getFailures().map(({ what }) => what)).toEqual([
          "list fenced chats",
        ]);
      });

      it("refuses a thread a fence names", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        vi.spyOn(PgThreadFence, "fenceOf").mockResolvedValue("named");
        clearFailures();

        expect(await PgChatSync.push(threadId)).toBe("failed");
        expect(getFailures().map(({ what }) => what)).toEqual([
          "push refused: a fence names the thread",
        ]);
        expect(
          fetchMock.mock.calls.some(([, init]) => init?.method === "POST")
        ).toBe(false);
      });

      it("holds the sync lock from the owner check to the upload", async () => {
        // Another tab's settle could otherwise fence the thread between the
        // check and the POST, and the stale copy would still go up
        let isHeld = false;
        const locks = {
          // eslint-disable-next-line layers/curry-order -- `LockManager.request`'s own signature
          request: async (_name: string, grant: () => Promise<void>) => {
            isHeld = true;
            try {
              await grant();
            } finally {
              isHeld = false;
            }
          },
        };
        Object.defineProperty(navigator, "locks", {
          value: locks,
          configurable: true,
        });
        const heldAtPost: boolean[] = [];
        respondingWith(() => {
          heldAtPost.push(isHeld);
          return Promise.resolve({
            ok: true,
            json: async () => ({ written: 1 }),
          });
        });
        try {
          await signedIn();
          await PgChatStorage.write(threadId, [item(1)]);

          expect(await PgChatSync.push(threadId)).toBe("pushed");
        } finally {
          Reflect.deleteProperty(navigator, "locks");
        }

        expect(heldAtPost).toEqual([true]);
        // Bounded, as every request under the lock: a stalled POST would
        // hold every tab's sync
        const post = fetchMock.mock.calls.find(
          ([, init]) => init?.method === "POST"
        );
        expect(post?.[1].signal).toBeInstanceOf(AbortSignal);
      });

      it("does nothing when signed out", async () => {
        await PgChatStorage.write(threadId, [item(1)]);

        await PgChatSync.push(threadId);

        expect(fetchMock).not.toHaveBeenCalled();
      });

      it("posts the local thread when signed in", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        await PgChatSync.push(threadId);

        expect(fetchMock).toHaveBeenCalledWith(
          "/api/conversations",
          expect.objectContaining({ method: "POST" })
        );
      });

      it("names the thread and its workspace, so the server can key both", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        await PgChatSync.push(threadId);

        expect(postedBody()).toMatchObject({ threadId, projectId: "w1" });
      });

      describe("a thread past the batch cap", () => {
        /**
         * 200 items, the most a device keeps, each of a three-byte
         * character: about 12 MB on the wire against a 2 MB cap
         */
        const longReplyOf =
          (chars: number) =>
          (n: number): ChatItem => ({
            kind: "assistant",
            id: idOf(`long:${n}`),
            createdAt: new Date(n * 1000).toISOString(),
            text: "語".repeat(chars),
          });
        const longReply = longReplyOf(20_000);
        const longThread = () =>
          Array.from({ length: 200 }, (_, n) => longReply(n));

        const posts = () =>
          fetchMock.mock.calls
            .filter(([, init]) => init?.method === "POST")
            .map(([, init]) => init.body as string);

        it("goes up in batches the server takes, every item once", async () => {
          respondingWith(() =>
            Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
          );
          await signedIn();
          const thread = longThread();
          await PgChatStorage.write(threadId, thread);

          expect(await PgChatSync.push(threadId)).toBe("pushed");

          const bodies = posts();
          expect(bodies.length).toBeGreaterThan(1);
          bodies.forEach((body) =>
            expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(
              MAX_BATCH_BYTES
            )
          );
          const sent = bodies.flatMap((body) =>
            JSON.parse(body).items.map((i: ChatItem) => i.id)
          );
          expect(sent).toEqual(thread.map((i) => i.id));
        });

        it("stops at a refused batch and counts the push as failed", async () => {
          let n = 0;
          respondingWith(() =>
            Promise.resolve(
              ++n === 2
                ? { ok: false, status: 413, json: async () => ({}) }
                : { ok: true, json: async () => ({ written: 1 }) }
            )
          );
          await signedIn();
          await PgChatStorage.write(threadId, longThread());

          expect(await PgChatSync.push(threadId)).toBe("failed");
          expect(posts()).toHaveLength(2);
        });

        describe("an account refusal (HOO-2882)", () => {
          // Static state: each case starts with none of the last case's
          beforeEach(() => PgChatSync.forgetAccountState());

          const capped = {
            reason: "too-many-messages",
            limit: 20_000,
            count: 20_001,
          };
          const answering = (status: number, body: unknown) =>
            respondingWith(() =>
              Promise.resolve(
                status === 200
                  ? { ok: true, json: async () => ({ written: 1 }) }
                  : { ok: false, status, json: async () => body }
              )
            );

          it("names the cap a 413 carries, until a push is taken again", async () => {
            await signedIn();
            await PgChatStorage.write(threadId, [item(1)]);
            const changed = vi.fn();
            const sub = PgChatSync.onDidChangeLimit(changed);

            answering(413, {
              error: "over",
              reason: capped.reason,
              limit: capped.limit,
              count: capped.count,
            });
            expect(await PgChatSync.push(threadId)).toBe("over-limit");
            expect(PgChatSync.limit()).toEqual(capped);
            expect(changed).toHaveBeenCalledTimes(1);

            answering(200, {});
            expect(await PgChatSync.push(threadId)).toBe("pushed");
            expect(PgChatSync.limit()).toBeUndefined();
            expect(changed).toHaveBeenCalledTimes(2);
            sub.dispose();
          });

          it("keeps naming the cap while another thread is still refused", async () => {
            // At the thread cap a push to an old thread grows nothing and
            // passes, while the new thread still does not sync
            await signedIn();
            await PgChatStorage.write(threadId, [item(1)]);
            const other = await PgThreadIndex.ensure("w2");
            await PgChatStorage.write(other, [item(2)]);

            answering(413, {
              error: "over",
              reason: capped.reason,
              limit: capped.limit,
              count: capped.count,
            });
            expect(await PgChatSync.push(threadId)).toBe("over-limit");
            answering(200, {});
            expect(await PgChatSync.push(other)).toBe("pushed");

            expect(PgChatSync.limit()).toEqual(capped);
          });

          it("forgets the cap and the waits when the account changes", async () => {
            await signedIn();
            await PgChatStorage.write(threadId, [item(1)]);
            answering(413, {
              error: "over",
              reason: capped.reason,
              limit: capped.limit,
              count: capped.count,
            });
            await PgChatSync.push(threadId);
            answering(409, { error: "No such project", reason: "no-project" });
            await PgChatSync.push(threadId);
            const changed = vi.fn();
            const sub = PgChatSync.onDidChangeLimit(changed);

            PgChatSync.forgetAccountState();

            expect(PgChatSync.limit()).toBeUndefined();
            expect(PgChatSync.awaiting("w1")).toEqual([]);
            expect(changed).toHaveBeenCalledTimes(1);
            sub.dispose();
          });

          it("does not take a refusal for an account that has signed out meanwhile", async () => {
            await signedIn();
            await PgChatStorage.write(threadId, [item(1)]);
            const switchedAnd = (status: number, body: unknown) =>
              respondingWith(async () => {
                // The session changes while the POST is out, as a refresh can
                await PgSession.refreshWith({
                  id: "u2",
                  name: undefined,
                  image: undefined,
                  login: undefined,
                });
                PgChatSync.forgetAccountState();
                return { ok: false, status, json: async () => body };
              });

            switchedAnd(413, {
              error: "over",
              reason: capped.reason,
              limit: capped.limit,
              count: capped.count,
            });
            expect(await PgChatSync.push(threadId)).toBe("over-limit");
            expect(PgChatSync.limit()).toBeUndefined();

            await signedIn();
            switchedAnd(409, {
              error: "No such project",
              reason: "no-project",
            });
            expect(await PgChatSync.push(threadId)).toBe("no-project");
            expect(PgChatSync.awaiting("w1")).toEqual([]);
          });

          it("forgets the cap and the wait of a thread that is dropped", async () => {
            await signedIn();
            await PgChatStorage.write(threadId, [item(1)]);
            answering(413, {
              error: "over",
              reason: capped.reason,
              limit: capped.limit,
              count: capped.count,
            });
            await PgChatSync.push(threadId);
            const other = await PgThreadIndex.ensure("w2");
            await PgChatStorage.write(other, [item(2)]);
            answering(409, { error: "No such project", reason: "no-project" });
            await PgChatSync.push(other);

            PgChatSync.forgetThread(threadId);
            PgChatSync.forgetThread(other);

            expect(PgChatSync.limit()).toBeUndefined();
            expect(PgChatSync.awaiting("w2")).toEqual([]);
          });

          it("keeps the body cap's 413 an ordinary failure", async () => {
            await signedIn();
            await PgChatStorage.write(threadId, [item(1)]);

            answering(413, { error: "too big", reason: "too-large" });

            expect(await PgChatSync.push(threadId)).toBe("failed");
            expect(PgChatSync.limit()).toBeUndefined();
          });

          it("keeps a thread refused for no-project waiting on its project", async () => {
            await signedIn();
            await PgChatStorage.write(threadId, [item(1)]);

            answering(409, { error: "No such project", reason: "no-project" });
            const outcome = await PgChatSync.push(threadId);

            expect(outcome).toBe("no-project");
            expect(isHandedOver(outcome)).toBe(false);
            expect(PgChatSync.awaiting("w1")).toEqual([threadId]);

            answering(200, {});
            expect(await PgChatSync.push(threadId)).toBe("pushed");
            expect(PgChatSync.awaiting("w1")).toEqual([]);
          });

          it("reads a 409 without the reason as a failure", async () => {
            await signedIn();
            await PgChatStorage.write(threadId, [item(1)]);

            answering(409, { error: "something else" });

            expect(await PgChatSync.push(threadId)).toBe("failed");
            expect(PgChatSync.awaiting("w1")).toEqual([]);
          });
        });

        it("still posts a thread holding only the truncation notice, empty", async () => {
          respondingWith(() =>
            Promise.resolve({ ok: true, json: async () => ({ written: 0 }) })
          );
          await signedIn();
          await PgChatStorage.write(threadId, [
            {
              kind: "notice",
              id: `truncated:${threadId}`,
              createdAt: new Date(0).toISOString(),
              text: "Earlier messages are not kept on this device.",
            },
          ]);

          expect(await PgChatSync.push(threadId)).toBe("pushed");
          expect(posts().map((body) => JSON.parse(body).items)).toEqual([[]]);
        });

        it("reads a tombstone on a later batch as it reads one on the first", async () => {
          let n = 0;
          respondingWith(() =>
            Promise.resolve(
              ++n === 2
                ? {
                    ok: false,
                    status: 410,
                    json: async () => ({ reason: "deleted", scope: "project" }),
                  }
                : { ok: true, json: async () => ({ written: 1 }) }
            )
          );
          await signedIn();
          await PgChatStorage.write(threadId, longThread());

          expect(await PgChatSync.push(threadId)).toBe("project-deleted");
          expect(posts()).toHaveLength(2);
        });

        it("sends the rest past an item too large to send, and keeps the thread", async () => {
          respondingWith(() =>
            Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
          );
          await signedIn();
          const huge = longReplyOf(1_000_000)(1);
          await PgChatStorage.write(threadId, [item(0), huge, item(2)]);

          // Not `pushed`: a sign-out drops what the server holds, and the
          // server does not hold this one
          expect(await PgChatSync.push(threadId)).toBe("failed");
          const sent = posts().flatMap((body) =>
            JSON.parse(body).items.map((i: ChatItem) => i.id)
          );
          expect(sent).toEqual([item(0).id, item(2).id]);
        });
      });

      it("never sends the API key, under any name", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [
          item(1),
          reply(2, { provider: "anthropic", model: "claude-opus-5" }),
        ]);

        await PgChatSync.push(threadId);

        const body = postedBody();
        // The backend a reply came from rides along, inside the message that
        // produced it -- the thread itself records no backend at all
        expect(body.items[1].origin).toEqual({
          provider: "anthropic",
          model: "claude-opus-5",
        });
        expect(JSON.stringify(body)).not.toMatch(/apiKey|"key"|token|sk-/);
      });

      it("refuses to push a thread the index cannot place", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );
        await signedIn();
        const unknown = uuid();
        await PgChatStorage.write(unknown, [item(1)]);

        const outcome = await PgChatSync.push(unknown);

        expect(outcome).toBe("failed");
      });

      describe("a thread the server has deleted", () => {
        const refusedWith = (json: () => Promise<unknown>) =>
          respondingWith(() =>
            Promise.resolve({ ok: false, status: 410, json })
          );

        // A 410 used to be `!ok`, so a thread deleted with its project was
        // pushed and refused again on every turn. Only our own body counts:
        // `thread-deleted` is acted on by forgetting the conversation, so a
        // proxy's error page, a platform's 410 for a deleted deployment, or a
        // body that names no tombstone must not read as one.
        const cases: {
          body: string;
          json: () => Promise<unknown>;
          outcome: PushOutcome;
        }[] = [
          {
            body: "names the thread",
            json: async () => ({ reason: "deleted", scope: "thread" }),
            outcome: "thread-deleted",
          },
          {
            body: "names the project",
            json: async () => ({ reason: "deleted", scope: "project" }),
            outcome: "project-deleted",
          },
          {
            body: "names no scope",
            json: async () => ({ reason: "deleted" }),
            outcome: "failed",
          },
          {
            body: "names a scope it does not know",
            json: async () => ({ reason: "deleted", scope: "account" }),
            outcome: "failed",
          },
          {
            body: "is not ours",
            json: async () => ({
              error: "DEPLOYMENT_DELETED",
              scope: "thread",
            }),
            outcome: "failed",
          },
          {
            body: "cannot be read",
            json: async () => {
              throw new Error("not json");
            },
            outcome: "failed",
          },
        ];
        cases.forEach(({ body, json, outcome }) => {
          it(`reads a 410 whose body ${body} as ${outcome}`, async () => {
            refusedWith(json);
            await signedIn();
            await PgChatStorage.write(threadId, [item(1)]);

            expect(await PgChatSync.push(threadId)).toBe(outcome);
          });
        });
      });

      it("keeps the local thread when the push fails, so nothing is lost", async () => {
        respondingWith(() => Promise.reject(new Error("offline")));
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        const handed = await PgChatSync.pushAll();

        expect(handed).toEqual({ handedOver: [], complete: false });
        expect(await PgChatStorage.read(threadId)).toHaveLength(1);
      });

      it("merges the server thread with local items on pull, without duplicates", async () => {
        respondingWith(() =>
          Promise.resolve({
            ok: true,
            json: async () => ({ items: [item(1), item(2)] }),
          })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(2), item(3)]);

        const merged = await pull(threadId);

        expect(merged!.map((i) => (i as { text: string }).text)).toEqual([
          "m1",
          "m2",
          "m3",
        ]);
      });

      describe("when both copies hold the same message", () => {
        /** `reply(1)` as it stood at second `at`, holding `text` */
        const replyAt = (text: string, at?: number): ChatItem => {
          const { id, createdAt } = reply(1);
          if (!at) return { kind: "assistant", id, createdAt, text };
          return {
            kind: "assistant",
            id,
            createdAt,
            text,
            updatedAt: new Date(at * 1000).toISOString(),
          };
        };

        const pulled = async (server: ChatItem, local: ChatItem) => {
          respondingWith(() =>
            Promise.resolve({
              ok: true,
              json: async () => ({ items: [server] }),
            })
          );
          await signedIn();
          await PgChatStorage.write(threadId, [local]);

          const merged = await pull(threadId);
          // And what was written back, which is what the panel reloads from
          expect(await PgChatStorage.read(threadId)).toEqual(merged);
          return (merged![0] as { text: string }).text;
        };

        it("takes the server's when it is newer", async () => {
          // This device pulled a reply mid-stream; the device that ran the turn
          // has since pushed the finished one
          expect(await pulled(replyAt("Done.", 5), replyAt("Do", 2))).toBe(
            "Done."
          );
        });

        it("takes the server's over a local copy that was never changed", async () => {
          // Old data and a fresh item carry no `updatedAt`; their version is
          // `createdAt`, which every later change is stamped after
          expect(await pulled(replyAt("Done.", 5), replyAt(""))).toBe("Done.");
        });

        it("keeps the local copy when it is newer", async () => {
          expect(await pulled(replyAt("Do", 2), replyAt("Done.", 5))).toBe(
            "Done."
          );
        });

        it("keeps the local copy on a tie", async () => {
          expect(await pulled(replyAt("server", 5), replyAt("local", 5))).toBe(
            "local"
          );
        });
      });

      it("pulls by thread id, not by workspace", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ items: [] }) })
        );
        await signedIn();

        await pull(threadId);

        expect(fetchMock).toHaveBeenCalledWith(
          `/api/conversations?threadId=${threadId}`,
          expect.anything()
        );
      });

      it("treats a thread the server has never seen as nothing to merge", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: false, status: 404, json: async () => ({}) })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        PgChatStorage.clearLastFailure();

        expect(await PgChatSync.fetchThread(threadId)).toBe("missing");
        expect(await pull(threadId)).toBeNull();
        expect(await PgChatStorage.read(threadId)).toHaveLength(1);
        // Not a fault: a thread that has never been pushed is simply not there
        expect(PgChatStorage.lastFailure).toBeNull();
      });

      it("leaves the local thread alone when the server cannot be reached", async () => {
        respondingWith(() => Promise.reject(new Error("offline")));
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        // Not "missing": a request that failed says nothing about whether the
        // server has the thread, and `openThread` adopts only on the latter
        expect(await PgChatSync.fetchThread(threadId)).toBeNull();
        expect(await pull(threadId)).toBeNull();
        expect(await PgChatStorage.read(threadId)).toHaveLength(1);
      });

      it("stays local when the deployment has no database", async () => {
        fetchMock.mockImplementation((url: string) =>
          url === "/api/sync"
            ? Promise.resolve({
                ok: true,
                json: async () => ({ enabled: false, db: "unconfigured" }),
              })
            : Promise.reject(new Error("should not be called"))
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        expect(await PgChatSync.push(threadId)).toBe("failed");
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
    });

    describe("handing conversations over at sign-out", () => {
      let mockFiles: Map<string, string>;
      beforeAll(() => {
        mockFiles = (PgFs as unknown as { __files: Map<string, string> })
          .__files;
      });

      const accepted = () =>
        respondingWith(() =>
          Promise.resolve({ ok: true, json: async () => ({ written: 1 }) })
        );

      /** A thread the index can place, which is what `push` needs */
      let threadId: string;

      beforeEach(async () => {
        await PgChatStorage.clear();
        await PgThreadFence.clearOwner();
        await PgThreadIndex.clear();
        PgSession.reset();
        PgSyncClient.reset();
        threadId = await PgThreadIndex.ensure("w1");
      });

      it("clears local threads once the server has them", async () => {
        accepted();
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        await PgChatSync.forget(await PgChatSync.pushAll());

        expect(await PgChatStorage.threadIds()).toEqual([]);
      });

      it("forgets whose threads these were once all of them are handed over", async () => {
        accepted();
        await signedIn();
        await PgThreadFence.settle("u1");
        await PgChatStorage.write(threadId, [item(1)]);

        await PgChatSync.forget(await PgChatSync.pushAll());

        expect(await PgThreadFence.isOwnedByAnother("u2")).toBe(false);
      });

      it("keeps whose threads these are when the folder could not be removed", async () => {
        accepted();
        await signedIn();
        await PgThreadFence.settle("u1");
        await PgChatStorage.write(threadId, [item(1)]);
        // `clear` reports a failed removal and returns as if it went
        vi.spyOn(PgChatStorage, "clear").mockResolvedValue(undefined);

        await PgChatSync.forget(await PgChatSync.pushAll());

        expect(await PgThreadFence.isOwnedByAnother("u2")).toBe(true);
        await PgThreadFence.clearOwner();
      });

      it("keeps whose threads these are while one stays behind", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: false, status: 500, json: async () => ({}) })
        );
        await signedIn();
        await PgThreadFence.settle("u1");
        await PgChatStorage.write(threadId, [item(1)]);

        await PgChatSync.forget(await PgChatSync.pushAll());

        expect(await PgThreadFence.isOwnedByAnother("u2")).toBe(true);
        await PgThreadFence.clearOwner();
      });

      it("keeps them when a push failed", async () => {
        respondingWith(() =>
          Promise.resolve({ ok: false, status: 500, json: async () => ({}) })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        await PgChatSync.forget(await PgChatSync.pushAll());

        expect(await PgChatStorage.read(threadId)).toHaveLength(1);
      });

      it("drops the threads the server took and keeps only the one that failed", async () => {
        // This used to be all-or-nothing. One thread failing to upload kept every
        // other thread on the device as well -- including ones the account
        // demonstrably already held -- so a single flaky request handed the next
        // user of this browser the whole transcript, and nothing was gained for
        // it: the failed thread is kept either way.
        const second = await PgThreadIndex.ensure("w2");
        const third = await PgThreadIndex.ensure("w3");
        fetchMock.mockImplementation((url: string, init?: RequestInit) => {
          if (url === "/api/sync") {
            return Promise.resolve({
              ok: true,
              json: async () => ({ enabled: true, db: "ok" }),
            });
          }
          const body = JSON.parse(String(init?.body));
          return Promise.resolve(
            body.threadId === second
              ? { ok: false, status: 500, json: async () => ({}) }
              : { ok: true, json: async () => ({ written: 1 }) }
          );
        });
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        await PgChatStorage.write(second, [item(2)]);
        await PgChatStorage.write(third, [item(3)]);

        await PgChatSync.forget(await PgChatSync.pushAll());

        expect((await PgChatStorage.threadIds())?.sort()).toEqual([second]);
        expect(await PgChatStorage.read(second)).toHaveLength(1);
      });

      it("keeps them when the threads could not even be listed", async () => {
        // `[].every(Boolean)` is `true`. An enumeration that failed used to answer
        // the same as an account with no conversations, and sign-out deleted every
        // thread on the device having uploaded none of them.
        accepted();
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        vi.spyOn(PgFs, "readDir").mockRejectedValue(new Error("quota"));

        expect(await PgChatSync.pushAll()).toBeNull();

        vi.restoreAllMocks();
        expect(await PgChatStorage.read(threadId)).toHaveLength(1);
      });

      it("does not report a thread it could not read as uploaded", async () => {
        // Same shape one level down: an unreadable thread read as an empty one,
        // and `push` reported success for a thread the server never saw -- which
        // is what then let `forget` delete the one file worth recovering
        accepted();
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        mockFiles.set(`/.config/chats/${threadId}.json`, "{ not json");

        expect(await PgChatSync.push(threadId)).toBe("failed");
        expect(fetchMock).not.toHaveBeenCalledWith(
          "/api/conversations",
          expect.anything()
        );
      });

      it("still reports a genuinely empty thread as handed over", async () => {
        accepted();
        await signedIn();

        expect(await PgChatSync.push(await PgThreadIndex.ensure("w9"))).toBe(
          "pushed"
        );
      });

      it("drops a thread the server closed under a live project, as handed over", async () => {
        // The server will never take it again; keeping the file for the next
        // user of this browser protects nothing. Counted as `failed`, one such
        // thread kept every other thread on the device too.
        respondingWith(() =>
          Promise.resolve({
            ok: false,
            status: 410,
            json: async () => ({ reason: "deleted", scope: "thread" }),
          })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        await PgChatSync.forget(await PgChatSync.pushAll());

        expect(await PgChatStorage.threadIds()).toEqual([]);
      });

      it("keeps a thread whose project was deleted, as the project is kept", async () => {
        // `releaseLocalProjects` keeps a project that is waiting for the user's
        // answer about a delete elsewhere, and "keep as new" carries its chat.
        // Dropping the chat here handed that answer an empty conversation.
        respondingWith(() =>
          Promise.resolve({
            ok: false,
            status: 410,
            json: async () => ({ reason: "deleted", scope: "project" }),
          })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        await PgChatSync.forget(await PgChatSync.pushAll());

        expect(await PgChatStorage.read(threadId)).toEqual([item(1)]);
      });

      it("drops a closed thread and keeps a deleted project's in one hand-over", async () => {
        // Decided per thread: the one under a live project is handed over even
        // though the hand-over as a whole is not complete
        const underDeleted = await PgThreadIndex.ensure("w2");
        fetchMock.mockImplementation((url: string, init?: RequestInit) => {
          if (url === "/api/sync") {
            return Promise.resolve({
              ok: true,
              json: async () => ({ enabled: true, db: "ok" }),
            });
          }
          const body = JSON.parse(String(init?.body));
          const scope = body.threadId === underDeleted ? "project" : "thread";
          return Promise.resolve({
            ok: false,
            status: 410,
            json: async () => ({ reason: "deleted", scope }),
          });
        });
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        await PgChatStorage.write(underDeleted, [item(2)]);

        await PgChatSync.forget(await PgChatSync.pushAll());

        expect(await PgChatStorage.threadIds()).toEqual([underDeleted]);
      });

      it("keeps a thread written to after its push", async () => {
        // The sign-out request runs between the push and `forget`, with the panel
        // still open. A reply that finished in that window was deleted unsent.
        accepted();
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        const handed = await PgChatSync.pushAll();
        await PgChatStorage.write(threadId, [item(1), item(2)]);
        await PgChatSync.forget(handed);

        expect(await PgChatStorage.read(threadId)).toEqual([item(1), item(2)]);
      });

      it("keeps a thread that appeared after the push, and drops the rest", async () => {
        // Nothing pushed it, so the directory may no longer be dropped wholesale
        accepted();
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);

        const handed = await PgChatSync.pushAll();
        const later = uuid();
        await PgChatStorage.write(later, [item(2)]);
        await PgChatSync.forget(handed);

        expect(await PgChatStorage.threadIds()).toEqual([later]);
      });

      it("sends nothing while a sign-out tears down", async () => {
        // The server has ended the session by then, so every request answered
        // 401 and was reported as a sync failure on an ordinary sign-out
        accepted();
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        let outcome: PushOutcome | undefined;
        PgSession.setOnSignOut(async () => async () => {
          outcome = await PgChatSync.push(threadId);
        });

        await PgSession.signOut();

        expect(outcome).toBe("failed");
        expect(fetchMock).not.toHaveBeenCalledWith(
          "/api/conversations",
          expect.anything()
        );
      });
    });

    describe("a session the server no longer knows", () => {
      let logger: typeof import("@/shared/lib/logger");
      beforeAll(async () => {
        logger = await import("@/shared/lib/logger");
      });
      let logged: ReturnType<typeof logger.memoryProvider>;
      let threadId: string;

      beforeEach(async () => {
        await PgChatStorage.clear();
        await PgThreadFence.clearOwner();
        await PgThreadIndex.clear();
        PgSession.reset();
        PgSyncClient.reset();
        threadId = await PgThreadIndex.ensure("w1");
        // Drops what earlier tests left for the first provider to replay
        logger.resetLogger();
        logged = logger.memoryProvider();
        logger.initLogger({ providers: [logged] });
      });
      afterEach(() => logger.resetLogger());

      const requests: [string, () => Promise<unknown>][] = [
        ["pull", () => PgChatSync.fetchThread(threadId)],
        ["push", () => PgChatSync.push(threadId)],
        ["threads of", () => PgChatSync.adoptAccountThread("w1")],
        ["threads of the account", () => PgChatSync.adoptAccountThreads()],
      ];
      it.each(requests)(
        "ends the session on a 401 to %s, and reports nothing",
        async (_, request) => {
          await signedIn();
          await PgChatStorage.write(threadId, [item(1)]);
          respondingWith(() =>
            Promise.resolve({ ok: false, status: 401, json: async () => ({}) })
          );

          await request();

          expect(
            logged.entries
              .filter((e) => e.ns === "persistence:diagnostics")
              .map((e) => [e.level, e.message])
          ).toEqual([
            [
              "warn",
              expect.stringContaining(
                ": HTTP 401, so the session may have ended"
              ),
            ],
          ]);
          await vi.waitFor(() => expect(PgSession.get()).toBeUndefined());
          expect(logged.entries.filter((e) => e.report)).toEqual([]);
        }
      );
    });

    describe("handing conversations over at account deletion", () => {
      let getFailures: typeof import("./diagnostics").getFailures;
      let clearFailures: typeof import("./diagnostics").clearFailures;
      let logger: typeof import("@/shared/lib/logger");
      beforeAll(async () => {
        ({ clearFailures, getFailures } = await import("./diagnostics"));
        logger = await import("@/shared/lib/logger");
      });
      afterEach(() => logger.resetLogger());
      // The list is capped, and these tests compare its length
      beforeEach(() => clearFailures());

      /** A thread the index can place */
      let threadId: string;

      beforeEach(async () => {
        await PgChatStorage.clear();
        await PgThreadFence.clearOwner();
        await PgThreadIndex.clear();
        PgSession.reset();
        PgSyncClient.reset();
        threadId = await PgThreadIndex.ensure("w1");
      });

      /** The server holds `held` for each thread id; any other is a 404 */
      const serverHolds = (held: Map<string, ChatItem[]>) =>
        respondingWith((url) => {
          const id = new URL(url, "https://playground.test").searchParams.get(
            "threadId"
          );
          const items = id ? held.get(id) : undefined;
          return Promise.resolve(
            items
              ? { ok: true, status: 200, json: async () => ({ items }) }
              : { ok: false, status: 404, json: async () => ({}) }
          );
        });

      /** `item(n)`, changed at second `at` */
      const changed = (n: number, at: number): ChatItem => ({
        kind: "user",
        id: item(n).id,
        createdAt: item(n).createdAt,
        updatedAt: new Date(at * 1000).toISOString(),
        text: `m${n} edited`,
      });

      const posted = () =>
        fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");

      it("hands over a thread the server holds whole, and forget drops it", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [item(1), item(2)]);
        serverHolds(new Map([[threadId, [item(1), item(2), item(3)]]]));

        const handed = await PgChatSync.syncedThreads();

        expect(handed?.handedOver.map(({ id }) => id)).toEqual([threadId]);
        expect(handed?.complete).toBe(true);
        expect(posted()).toEqual([]);
        await PgChatSync.forget(handed);
        expect(await PgChatStorage.threadIds()).toEqual([]);
      });

      it("keeps a thread with a local item the server lacks", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [item(1), item(2)]);
        serverHolds(new Map([[threadId, [item(1)]]]));

        const handed = await PgChatSync.syncedThreads();

        expect(handed).toEqual({ handedOver: [], complete: false });
        await PgChatSync.forget(handed);
        expect(await PgChatStorage.read(threadId)).toEqual([item(1), item(2)]);
      });

      it("keeps a thread whose local copy of an item is newer than the server's", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [changed(1, 50)]);
        serverHolds(new Map([[threadId, [changed(1, 40)]]]));

        expect(await PgChatSync.syncedThreads()).toEqual({
          handedOver: [],
          complete: false,
        });
      });

      it("hands over a thread whose server copy is newer", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [changed(1, 40)]);
        serverHolds(new Map([[threadId, [changed(1, 50)]]]));

        expect(
          (await PgChatSync.syncedThreads())?.handedOver.map(({ id }) => id)
        ).toEqual([threadId]);
      });

      it.each([
        ["the server has never seen it", () => serverHolds(new Map())],
        [
          "the connection drops",
          () =>
            respondingWith(() =>
              Promise.reject(new TypeError("Failed to fetch"))
            ),
        ],
      ])("keeps a thread when %s, and reports nothing", async (_, arrange) => {
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        arrange();
        const failures = getFailures().length;

        const handed = await PgChatSync.syncedThreads();

        expect(handed).toEqual({ handedOver: [], complete: false });
        expect(getFailures()).toHaveLength(failures);
        await PgChatSync.forget(handed);
        expect(await PgChatStorage.read(threadId)).toEqual([item(1)]);
      });

      it.each([500, 401])(
        "keeps a thread the server refuses with %i, and reports it",
        async (status) => {
          await signedIn();
          await PgChatStorage.write(threadId, [item(1)]);
          respondingWith(() =>
            Promise.resolve({ ok: false, status, json: async () => ({}) })
          );
          const failures = getFailures().length;
          // Drops what earlier tests left for the first provider to replay
          logger.resetLogger();
          const logged = logger.memoryProvider();
          logger.initLogger({ providers: [logged] });

          const handed = await PgChatSync.syncedThreads();

          expect(handed).toEqual({ handedOver: [], complete: false });
          expect(getFailures().slice(failures)).toEqual([
            expect.objectContaining({
              what: `read held thread ${threadId}: HTTP ${status}`,
            }),
          ]);
          // Reported, a 401 too: a conversation stays on this device
          expect(
            logged.entries.filter((e) => e.ns === "persistence:diagnostics")
          ).toEqual([
            expect.objectContaining({ level: "error", report: true }),
          ]);
          await PgChatSync.forget(handed);
          expect(await PgChatStorage.read(threadId)).toEqual([item(1)]);
        }
      );

      it("keeps a thread written to between the read and forget", async () => {
        // The deletion request runs between the two, with the panel open
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        serverHolds(new Map([[threadId, [item(1)]]]));

        const handed = await PgChatSync.syncedThreads();
        await PgChatStorage.write(threadId, [item(1), item(2)]);
        await PgChatSync.forget(handed);

        expect(await PgChatStorage.read(threadId)).toEqual([item(1), item(2)]);
      });

      it("keeps every thread while the folder is another account's", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        await PgThreadFence.clearOwner();
        await PgThreadFence.settle("someone-else");
        await PgSession.refreshWith({
          id: "u1",
          name: undefined,
          image: undefined,
          login: undefined,
        });
        serverHolds(new Map([[threadId, [item(1)]]]));

        const handed = await PgChatSync.syncedThreads();
        await PgChatSync.forget(handed);
        const kept = await PgChatStorage.read(threadId);
        await PgThreadFence.clearOwner();

        expect(handed).toEqual({ handedOver: [], complete: false });
        expect(kept).toEqual([item(1)]);
      });

      it("keeps a thread a fence names, though the server holds it", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        serverHolds(new Map([[threadId, [item(1)]]]));
        vi.spyOn(PgThreadFence, "fenceOf").mockImplementation(async (id) =>
          id === threadId ? "named" : "none"
        );

        const handed = await PgChatSync.syncedThreads();

        expect(handed).toEqual({ handedOver: [], complete: false });
      });

      it("keeps a thread while the fences cannot be read", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        serverHolds(new Map([[threadId, [item(1)]]]));
        vi.spyOn(PgThreadFence, "fenceOf").mockResolvedValue("unknown");

        const handed = await PgChatSync.syncedThreads();

        expect(handed).toEqual({ handedOver: [], complete: false });
      });

      it("keeps a thread whose item's version does not parse, on either side", async () => {
        await signedIn();
        // A bad `updatedAt` is dropped on decode for `createdAt`; a bad
        // `createdAt` has nothing to fall back on
        const unparseable: ChatItem = {
          kind: "user",
          id: item(1).id,
          createdAt: "not a date",
          text: "m1",
        };
        await PgChatStorage.write(threadId, [unparseable]);
        serverHolds(new Map([[threadId, [unparseable]]]));

        expect(await PgChatSync.syncedThreads()).toEqual({
          handedOver: [],
          complete: false,
        });
      });

      it("reports a failed read that is not the network dropping", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        const failure = new SyntaxError("Unexpected token < in JSON");
        respondingWith(() =>
          Promise.resolve({
            ok: true,
            status: 200,
            json: async () => {
              throw failure;
            },
          })
        );
        const failures = getFailures().length;

        const handed = await PgChatSync.syncedThreads();

        expect(handed).toEqual({ handedOver: [], complete: false });
        expect(getFailures().slice(failures)).toEqual([
          expect.objectContaining({
            what: `read held thread ${threadId}`,
          }),
        ]);
      });

      it("keeps a thread whose read is still out at its time limit, and records it", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        // The limit in the test's hands: `AbortSignal.timeout` keeps real time
        const limit = new AbortController();
        vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
        const timedOut = new Error("signal timed out");
        timedOut.name = "TimeoutError";
        // As `fetch` does, the read ends when its signal aborts. The limit
        // passes while the read is out, and only then does the server answer
        respondingWith(
          (_, init) =>
            new Promise((resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(timedOut));
              limit.abort();
              resolve({
                ok: true,
                status: 200,
                json: async () => ({ items: [item(1)] }),
              });
            })
        );
        const failures = getFailures().length;

        const handed = await PgChatSync.syncedThreads();

        expect(handed).toEqual({ handedOver: [], complete: false });
        expect(getFailures().slice(failures)).toEqual([
          expect.objectContaining({
            what: `read held thread ${threadId}`,
            error: timedOut,
          }),
        ]);
      });

      it("reads even while a deletion holds pushes off", async () => {
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        serverHolds(new Map([[threadId, [item(1)]]]));
        vi.spyOn(PgSession, "isEnding", "get").mockReturnValue(true);

        expect(
          (await PgChatSync.syncedThreads())?.handedOver.map(({ id }) => id)
        ).toEqual([threadId]);
      });
    });

    describe("pulling a thread that cannot be read locally", () => {
      let mockFiles: Map<string, string>;
      beforeAll(() => {
        mockFiles = (PgFs as unknown as { __files: Map<string, string> })
          .__files;
      });

      let threadId: string;

      beforeEach(async () => {
        await PgChatStorage.clear();
        await PgThreadFence.clearOwner();
        await PgThreadIndex.clear();
        PgSession.reset();
        PgSyncClient.reset();
        threadId = await PgThreadIndex.ensure("w1");
      });

      it("does not overwrite the local file with the server's half", async () => {
        // `pull` merges local into server and writes the result back. With the
        // local read answering `[]` for a file it could not parse, that write
        // replaces a recoverable file with the server's copy alone -- destroying
        // exactly the messages that had not been uploaded.
        respondingWith(() =>
          Promise.resolve({
            ok: true,
            json: async () => ({ items: [] }),
          })
        );
        await signedIn();
        await PgChatStorage.write(threadId, [item(1)]);
        const corrupt = "{ not json";
        mockFiles.set(`/.config/chats/${threadId}.json`, corrupt);

        await pull(threadId);

        expect(mockFiles.get(`/.config/chats/${threadId}.json`)).toBe(corrupt);
      });
    });

    describe("finding the account's thread for a workspace", () => {
      /**
       * Sign-out clears the thread index, so the next open mints a fresh thread
       * id -- and a pull by that id 404s while the account's conversation sits on
       * the server under the old one.
       */
      let mintedThread: string;
      let accountThread: string;
      beforeAll(() => {
        accountThread = uuid();
      });

      /** The project's threads, newest first; POSTs and pulls are accepted */
      const serverHolds = (ids: string[]) =>
        respondingWith((url) =>
          Promise.resolve({
            ok: true,
            json: async () =>
              url.includes("projectId=")
                ? { threads: ids.map((id) => ({ id })) }
                : { items: [] },
          })
        );

      beforeEach(async () => {
        await PgChatStorage.clear();
        await PgThreadFence.clearOwner();
        await PgThreadIndex.clear();
        PgSession.reset();
        PgSyncClient.reset();
        mintedThread = await PgThreadIndex.ensure("w1");
      });

      it("asks by project and repoints the workspace at the newest thread", async () => {
        serverHolds([accountThread, uuid()]);
        await signedIn();

        expect(await PgChatSync.adoptAccountThread("w1")).toBe(accountThread);

        expect(fetchMock).toHaveBeenCalledWith(
          "/api/conversations?projectId=w1",
          expect.anything()
        );
        expect(await PgThreadIndex.get("w1")).toBe(accountThread);
      });

      it("carries what was typed locally into the account's thread", async () => {
        serverHolds([accountThread]);
        await signedIn();
        await PgChatStorage.write(mintedThread, [item(3)]);
        await PgChatStorage.write(accountThread, [item(1)]);

        await PgChatSync.adoptAccountThread("w1");

        expect(await PgChatStorage.read(accountThread)).toEqual([
          item(1),
          item(3),
        ]);
        expect(await PgChatStorage.threadIds()).toEqual([accountThread]);
      });

      it("leaves a thread the server already knows alone", async () => {
        serverHolds([uuid(), mintedThread]);
        await signedIn();

        expect(await PgChatSync.adoptAccountThread("w1")).toBeNull();
        expect(await PgThreadIndex.get("w1")).toBe(mintedThread);
      });

      it("keeps the minted thread when the account has none for the project", async () => {
        serverHolds([]);
        await signedIn();

        expect(await PgChatSync.adoptAccountThread("w1")).toBeNull();
        expect(await PgThreadIndex.get("w1")).toBe(mintedThread);
      });

      it("keeps the local thread when the server cannot be reached", async () => {
        respondingWith(() => Promise.reject(new Error("offline")));
        await signedIn();
        await PgChatStorage.write(mintedThread, [item(1)]);

        expect(await PgChatSync.adoptAccountThread("w1")).toBeNull();
        expect(await PgThreadIndex.get("w1")).toBe(mintedThread);
        expect(await PgChatStorage.read(mintedThread)).toHaveLength(1);
      });

      it("does nothing when signed out", async () => {
        await PgChatSync.adoptAccountThreads();

        expect(fetchMock).not.toHaveBeenCalled();
      });

      it("adopts for every workspace in the index with one request", async () => {
        await PgThreadIndex.ensure("w2");
        const untouched = await PgThreadIndex.ensure("w3");
        const other = uuid();
        respondingWith(() =>
          Promise.resolve({
            ok: true,
            // Newest first across the account, as the server orders them
            json: async () => ({
              threads: [
                { id: other, projectId: "w2" },
                { id: accountThread, projectId: "w1" },
                { id: uuid(), projectId: "w1" },
                { id: uuid(), projectId: "not-on-this-device" },
              ],
            }),
          })
        );
        await signedIn();

        await PgChatSync.adoptAccountThreads();

        const asked = fetchMock.mock.calls
          .map(([url]) => String(url))
          .filter((url) => url.startsWith("/api/conversations"));
        expect(asked).toEqual(["/api/conversations"]);
        expect(await PgThreadIndex.get("w1")).toBe(accountThread);
        expect(await PgThreadIndex.get("w2")).toBe(other);
        expect(await PgThreadIndex.get("w3")).toBe(untouched);
        expect(await PgThreadIndex.get("not-on-this-device")).toBeNull();
      });

      it.each([
        [
          "refused",
          () =>
            Promise.resolve({ ok: false, status: 500, json: async () => ({}) }),
        ],
        ["dropped", () => Promise.reject(new Error("offline"))],
      ])(
        "leaves every workspace alone and says so when the list is %s",
        async (_how, answer) => {
          const second = await PgThreadIndex.ensure("w2");
          respondingWith(answer);
          await signedIn();
          await PgChatStorage.write(mintedThread, [item(1)]);

          expect(await PgChatSync.adoptAccountThreads()).toBe(false);

          expect(await PgThreadIndex.get("w1")).toBe(mintedThread);
          expect(await PgThreadIndex.get("w2")).toBe(second);
          expect(await PgChatStorage.read(mintedThread)).toHaveLength(1);
        }
      );

      it("gives the list a deadline, since a sign-in waits on it", async () => {
        serverHolds([]);
        await signedIn();

        await PgChatSync.adoptAccountThreads();

        expect(fetchMock).toHaveBeenCalledWith(
          "/api/conversations",
          expect.objectContaining({ signal: expect.any(AbortSignal) })
        );
      });

      it("asks nothing when no workspace has a thread", async () => {
        await PgThreadIndex.clear();
        respondingWith(() => Promise.reject(new Error("not expected")));
        await signedIn();

        await PgChatSync.adoptAccountThreads();

        expect(fetchMock).not.toHaveBeenCalledWith(
          expect.stringMatching(/^\/api\/conversations/),
          expect.anything()
        );
      });
    });
  });
}
