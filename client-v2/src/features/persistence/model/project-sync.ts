// TODO(ui-migration 1.4): a feature importing a feature; project sync runs only for a signed-in session
import {
  checkProjectLimits,
  isSyncedPath,
  type LimitExceeded,
  readLimitExceeded,
} from "@/entities/project";
import { PgSession } from "@/features/auth";
import { uuid } from "@/shared/lib/ids";
import { timeoutErrorOf, timeoutSignal } from "@/shared/lib/timeout-signal";

// Deep import rather than the `utils` barrel: the barrel reaches `settings.ts`,
// which reads `GLOBAL_SETTINGS`, a global only webpack defines, so the unit
// tests could not load this module.
import { PgExplorer } from "../../../utils/explorer/explorer";
import { PgFs } from "../../../utils/explorer/fs";
import type { Disposable } from "../../../utils/types";
import { DELETED_REASON } from "./deleted.mjs";
import {
  isMissing,
  report,
  reportExpected,
  reportRefused,
  transportCause,
} from "./diagnostics";
import type { FileConflict, MergePlan, ResolvedFiles } from "./merge";
import {
  baseAfterMerge,
  merge3,
  planMerge,
  sameFiles,
  settleConflicts,
  withLocalKeypair,
} from "./merge";
import {
  MAX_PROJECT_BODY_BYTES,
  NO_FILES_REASON,
  projectKindOf,
  TUTORIAL_ID_PREFIX,
} from "./project-write.mjs";
import type { FileHashes, Snapshot } from "./snapshot";
import { diffFiles, hashFiles, sameUserFiles, snapshotOf } from "./snapshot";
import { PgSyncBase } from "./sync-base";
import { PgSyncClient } from "./sync-client";
import { LOCKED_REQUEST_MS, withSyncLock } from "./sync-lock";
import type { SyncMark } from "./sync-mark";
import { PgSyncMark } from "./sync-mark";
import { reloadCurrentFromDisk } from "./tab-reload";
import { type LimitByParam, persistenceTelemetry } from "./telemetry";
import { PgThreadIndex } from "./thread-index";
import { PgWorkspaceRegistry } from "./workspace-registry";

/**
 * How a push ended.
 * - `unchanged`: the server already holds these files under this name, so
 *   there was nothing to send.
 * - `refused`: the server answered the body with a 400, which sending it again
 *   cannot change; reported already.
 * - `unsent`: worth trying again unchanged. The request did not come back (a
 *   dropped connection, our time limit) or the server could not take it just
 *   then (a 5xx, a 429). The editor's effect tries it again on its own.
 * - `skipped`: not sent, and trying again unchanged would not help: sync
 *   declining on purpose, an error of ours, or any other refusal (a 401
 *   re-reads the session through `PgSession.fetchAuthed`).
 *
 * "Try again" settles the question on `ok` or `unchanged`, and puts it back on
 * any other answer.
 */
type PushResult =
  | "ok"
  | "conflict"
  | "unchanged"
  | "refused"
  | "skipped"
  | "unsent";

/**
 * How a merge with the server's copy ended. `merged-unsent`: merged here, and
 * its upload did not get through (`unsent`), so the merged copy is still owed
 * to the server. Read with `isMerged` wherever only the merge itself matters.
 */
type MergeOutcome = "merged" | "merged-unsent" | "conflict" | "failed";

/** Whether a merge settled this device's copy, whether or not it uploaded */
export const isMerged = (outcome: MergeOutcome) =>
  outcome === "merged" || outcome === "merged-unsent";

/** `push`'s options -- see there */
type PushOptions = {
  immediate?: boolean;
  merging?: boolean;
  generation?: number;
};

/**
 * Why sync left a project alone as another account's.
 *
 * - `not-uploaded`: a push or a reconcile met the previous user's leftover
 *   project and did not upload it. Expected on a shared browser, so it is
 *   warned of and never reaches error tracking.
 * - `hiding-account-copy`: the account signed in holds a project under the
 *   same id, a tutorial's, and the leftover is in its way: the user sees the
 *   other account's files and their edits do not sync. A known gap until each
 *   account has workspaces of its own (HOO-3294); the banner says so, and it is
 *   warned of under its own message.
 */
export type Disowned = "not-uploaded" | "hiding-account-copy";

const DISOWNED_REPORTS: Record<Disowned, string> = {
  "not-uploaded": "another account's project on this browser, not uploaded",
  "hiding-account-copy": "another account's leftover hides this account's copy",
};

/** A project as `/api/projects` lists it */
export interface ServerProject {
  id: string;
  name: string;
  kind: "project" | "tutorial";
  updatedAt: string;
}

/**
 * A project with its name as the explorer would hold it.
 *
 * `renameWorkspace` trims what it is given, so an untrimmed name from the
 * server never matched the workspace renamed to it. Trimmed here, where every
 * read of the server comes in, the adopt, the merge and the stand-in all
 * compare the same name.
 */
const trimmedName = <T extends ServerProject>(project: T): T =>
  typeof project.name === "string"
    ? { ...project, name: project.name.trim() }
    : project;

/**
 * What kind of question the user is being asked.
 *
 * The first two are about which copy of a project to keep:
 *
 * - `divergent`: both sides moved. Keep this device's copy, or take the other.
 * - `deleted-elsewhere`: the project was deleted on another device, but this
 *   one holds work that never got uploaded. Finish the delete, or keep the
 *   work as a project of its own.
 *
 * One is not a question, and has no answer yet (HOO-3294):
 *
 * - `other-account`: a tutorial another account on this browser started, whose
 *   copy holds the id this account needs. Raised for tutorials only: any other
 *   project's id is its own, so it is just not this account's project.
 *
 * The last two are not about versions at all -- the server refused the upload
 * outright, for a reason only the user can clear:
 *
 * - `name-taken`: another live project in this account already holds this
 *   name, which the unique index on `(user_id, name)` will not have twice.
 * - `too-large`: the project is over a limit (`limit` says which), or the
 *   request body is over `MAX_PROJECT_BODY_BYTES` (no `limit`). `push` refuses
 *   either before sending; the endpoint refuses either it receives. The
 *   account cap (`too-many-projects`) arrives here too, from the server only:
 *   the project stays local, writes no mark, and waits for "Try again".
 *
 * They share the conflict machinery because they need exactly what it gives:
 * pushes for the project stop (there is no point re-uploading every three
 * seconds against a refusal that cannot change on its own), and the banner is
 * the only thing anywhere that says the project has stopped syncing. Before
 * this they were `!response.ok` -- a diagnostics line and silence.
 */
export type ConflictKind = Refusal["kind"];

/** A question as the server's refusal, or the client's own check, raises it */
type Refusal =
  | {
      kind: "divergent";
      /**
       * The files both devices changed in the same place. Every other file
       * has already been merged, so these are all the user is asked about.
       * Absent when the merge could not get that far. Always `files`' paths,
       * in order, when `files` is there.
       */
      paths?: string[];
      /**
       * Each of `paths` with the lines in question, or the whole file, and
       * the hashes of the two copies it was read from. In memory only, as the
       * conflict itself is: a reload re-raises it with fresh ones. Absent
       * where `paths` is.
       */
      files?: FileConflict[];
    }
  | { kind: "deleted-elsewhere" }
  | { kind: "other-account" }
  | { kind: "name-taken" }
  | {
      kind: "too-large";
      /**
       * The limit it is over and what is over it: a project limit, from the
       * client's own check or a 413's body, or the account cap, from a 413's
       * body only. Absent for the body cap, which names no
       * limit. A field rather than five more kinds: every one of them stops
       * pushes and offers "Try again", as `too-large` does.
       */
      limit?: LimitExceeded;
    };

export type Conflict = { projectId: string } & Refusal;

/**
 * What the user picked.
 *
 * `keep-local`, `take-server` and `resolved` settle the files of a
 * `divergent` that could not be merged -- everything else has merged already,
 * and stays merged whichever is picked. `resolved` is the user's own content
 * per file, applied only to the copies it was made against (see
 * `mergeWithServer`). `delete-local` and `keep-as-new` answer
 * `deleted-elsewhere`, and `retry` answers both refusals -- the user has gone
 * and changed the thing that was wrong, and is saying so.
 */
export type Resolution =
  | "keep-local"
  | "take-server"
  | "delete-local"
  | "keep-as-new"
  | "retry"
  | { kind: "resolved"; files: ResolvedFiles };

/** A resolution as diagnostics name it */
const describeResolution = (resolution: Resolution) =>
  typeof resolution === "string" ? resolution : resolution.kind;

/**
 * The divergent conflict a merge plan raises: its files, and their paths for
 * everything that reads only those.
 */
const divergentOf = (projectId: string, plan: MergePlan): Conflict => ({
  projectId,
  kind: "divergent",
  paths: plan.conflicts.map(({ path }) => path),
  files: plan.conflicts,
});

/**
 * The question a refused content answer raises again: every file the plan
 * still cannot settle, and every other file the answer was about, as it now
 * merges on its own (`settled`). The user answered about those too, about
 * copies that are gone, so the view shows them as they stand rather than
 * settling them behind the user's back. In path order, as the plan's.
 */
const refusedOf = ({
  projectId,
  plan,
  answer,
  hashes,
}: {
  projectId: string;
  plan: MergePlan;
  /** The refused answer: which files it was about */
  answer: ResolvedFiles;
  /** Both copies' hashes as they stand now, which the files are pinned to */
  hashes: { local: FileHashes; server: FileHashes };
}): Conflict => {
  const conflicted = new Set(plan.conflicts.map(({ path }) => path));
  const settled = Object.keys(answer)
    .filter((path) => !conflicted.has(path))
    .map((path): FileConflict => {
      const file: FileConflict = { kind: "settled", path };
      if (path in plan.files) file.content = plan.files[path];
      if (hashes.local[path] !== undefined) file.localHash = hashes.local[path];
      if (hashes.server[path] !== undefined) {
        file.serverHash = hashes.server[path];
      }
      return file;
    });
  const files = [...plan.conflicts, ...settled].sort((a, b) =>
    a.path < b.path ? -1 : Number(a.path > b.path)
  );
  return {
    projectId,
    kind: "divergent",
    paths: files.map(({ path }) => path),
    files,
  };
};

/**
 * Whether every file of a content answer is still the two copies it was
 * written against: each entry's `localHash` and `serverHash` equal to the
 * hashes read now, `undefined` matching a side that has no file.
 *
 * Every entry, not only the files still in conflict. An answer is one
 * decision about the versions the user saw; once any of them is gone, the
 * rest of it is an answer to a question nobody asked, and applying part of
 * it would settle the remaining files on the user's behalf.
 */
const pinsHold = (
  files: ResolvedFiles,
  hashes: { local: FileHashes; server: FileHashes }
) =>
  Object.entries(files).every(
    ([path, entry]) =>
      entry.localHash === hashes.local[path] &&
      entry.serverHash === hashes.server[path]
  );

/**
 * Whether an answer settles every conflict of this plan.
 *
 * A side's answer (`"local"`, `"server"`) is a rule, and settles any conflict
 * on a file the user was asked about. Content needs an entry for every
 * conflicted file. Its pins are checked before this, by `pinsHold`: an answer
 * whose pins miss never arrives here.
 */
const answers = (
  plan: MergePlan,
  prefer: "local" | "server" | ResolvedFiles | undefined,
  asked: readonly string[] | undefined
) => {
  if (!plan.conflicts.length) return true;
  if (!prefer) return false;
  if (asked && !plan.conflicts.every(({ path }) => asked.includes(path))) {
    return false;
  }
  if (typeof prefer === "string") return true;
  return plan.conflicts.every(({ path }) =>
    Object.prototype.hasOwnProperty.call(prefer, path)
  );
};

/**
 * Which question a refusal is actually asking.
 *
 * The server answers three problems with a 409: a compare-and-swap that
 * missed, a write refused by a tombstone, and a name another live project
 * already holds. The first two carry `conflict: true`; the last two name
 * themselves in `reason`. Branching on the status alone would put "Keep this
 * version / Take the other version" in front of a name collision -- a
 * question about versions, asked about something that is not one, with no
 * answer that does anything -- and in front of a delete, where "take the
 * other version" has nothing to take and "keep this version" quietly
 * un-deletes the project for every device.
 *
 * A 413 comes here too, and is `too-large` whether or not its body says so.
 * A limit's reason (`too-many-files` and the rest) is `too-large` with the
 * body read into its `limit`, so the banner names a project limit as the
 * client's own check would, and names the account cap, which no client
 * check finds. A limit body this client cannot read is reported and asked
 * as the plain `too-large`: the banner still goes up, without the measure.
 *
 * An unreadable body falls back to the older meaning, whose prompt is at least
 * about the right project.
 */
const refusalOf = async (response: Response): Promise<Refusal> => {
  let body: unknown;
  try {
    body = await response.json();
  } catch (e) {
    // A refusal with no readable body is still a refusal, read by its status
    // alone. A platform's or a proxy's 413 is not JSON; it is reported here,
    // once.
    report("read refusal body", e);
    return response.status === 413
      ? { kind: "too-large" }
      : { kind: "divergent" };
  }
  const reason = (body as { reason?: unknown } | undefined)?.reason;

  if (reason === "name-taken") return { kind: "name-taken" };
  if (reason === DELETED_REASON) return { kind: "deleted-elsewhere" };
  const limit = readLimitExceeded(body);
  if (limit) return { kind: "too-large", limit };
  if (reason === "too-large" || response.status === 413) {
    if (reason !== "too-large") {
      report(`unreadable 413 body: ${JSON.stringify(body)}`, null);
    }
    return { kind: "too-large" };
  }
  return { kind: "divergent" };
};

/**
 * A merge re-reads the server and tries again when another write lands
 * between its fetch and its upload. Three is generous for one person's
 * devices; past it the user is asked rather than looped.
 */
/**
 * Which name a project should carry, given what it was called at the last
 * agreement and what each side calls it now.
 *
 * The same three-way rule as for files: a side that did not move takes the
 * other side's name. When both moved, this device's wins -- it is the one the
 * upload is about to send, and the later rename is the one the user meant --
 * unless the user has answered "Take the other version", which takes the
 * other device's name along with its files.
 *
 * @returns `"server"` when the local workspace should be renamed to the
 * server's name, `"local"` when the local name stands
 */
export const mergeName = (
  base: string | undefined,
  local: string,
  server: string,
  prefer?: "local" | "server"
): "local" | "server" => {
  if (server === local) return "local";
  if (base !== undefined && local === base) return "server";
  // Both moved, and the user has just said which version to take
  return prefer === "server" ? "server" : "local";
};

/**
 * A name for a workspace that wants `base`, stepped around any other local
 * workspace that holds it.
 *
 * `base` itself while it is free; then `"<base> imported"`,
 * `"<base> imported 2"` and on. The suffix the explorer's name rule accepts:
 * the parentheses an import used to add are refused by `renameWorkspace`, so
 * every clash failed rather than stepping around. A `base` the rule rejects,
 * from before it, is stepped from what is left of it once the characters it
 * rejects are dropped.
 *
 * Read off the live list, so a name taken earlier in the same pass counts.
 *
 * @param own the workspace being renamed, whose own name is not in the way
 */
export const freeName = (base: string, own?: string) => {
  const taken = new Set(PgExplorer.allWorkspaceNames ?? []);
  if (own !== undefined) taken.delete(own);
  if (!taken.has(base)) return base;

  const stem = PgExplorer.isWorkspaceNameValid(base)
    ? base
    : base
        .replace(/[^\w\s-]/g, "")
        .replace(/\s+/g, " ")
        .trim() || "Project";
  for (let n = 1; ; n++) {
    const name = `${stem} imported${n > 1 ? ` ${n}` : ""}`;
    if (!taken.has(name)) return name;
  }
};

/**
 * Rename a local workspace to what the server calls it.
 *
 * A name another local workspace already holds is stepped around
 * (`freeName`), and it is not this project's to displace. The holder may be
 * unsynced, or another account's -- or one of this account's own, renamed on
 * the other device too and not yet reached by this pass: the other device
 * renamed "Bar" to "Baz" and then "Foo" to "Bar". `settleSteppedNames` gives
 * the name back once the holder has moved.
 *
 * A server name the explorer's rule rejects, from before the rule, is left
 * alone without a report: `renameWorkspace` would refuse it on every pass.
 * The workspace keeps its name, and the caller records it as the stand-in.
 *
 * @returns the name the workspace ended up with, which is the old one when
 * the rename was skipped or failed before moving anything -- a stale name
 * rather than a failed exchange
 */
const renameToServer = async (
  projectId: string,
  local: string,
  serverName: string
) => {
  if (local === serverName || !PgExplorer.isWorkspaceNameValid(serverName)) {
    return local;
  }
  const name = freeName(serverName, local);
  if (name === local) return local;

  try {
    await PgExplorer.renameWorkspace(name, { from: local });
    return name;
  } catch (e) {
    report(`rename ${local} to ${name}`, e);
    // A failure part-way may have moved it already
    return PgExplorer.workspaceNameOf(projectId) ?? local;
  }
};

const MERGE_ATTEMPTS = 3;

/**
 * Mirror project snapshots to Postgres.
 *
 * One user, one project at a time -- this is a playground, not a collaborative
 * editor. The job is that everything you type ends up on the server, and that
 * signing in elsewhere picks up where you left off. Changes from two devices
 * are merged file by file and line by line; the user is asked only about
 * lines both changed (`mergeWithServer`).
 *
 * The concurrency this still has to survive is a *stale writer*: a second tab,
 * or a laptop left open at home. Two things guard against one of those quietly
 * flattening real work:
 *
 * - `PgSyncMark` -- what the server last accepted from this device, persisted,
 *   so a fresh load can tell a local copy that is behind from one that is
 *   ahead. That is the whole of the reconcile decision (`project-restore.ts`).
 * - the server's compare-and-swap on `updated_at`, as a backstop for the race
 *   between deciding and writing. When it refuses, this merges with the
 *   server's copy, and stops pushing that project and asks only when the
 *   merge cannot settle it -- rather than retrying against a token that can
 *   never match again, which is what made a single conflict permanent.
 */
export class PgProjectSync {
  /**
   * Upload the workspace the user is looking at.
   *
   * The counterpart to the reconcile pass: that brings other devices' projects
   * down, and without this there was nothing to bring.
   */
  static async pushCurrent(): Promise<PushResult> {
    // Cheap early exit, before paying for `_ready` and the gate -- but not
    // trusted past this point. Both can wait long enough for the user to
    // switch projects, so this is not the `id` the push below uses.
    if (!PgExplorer.currentWorkspaceId) return "skipped";
    if (!(await PgProjectSync._ready())) return "skipped";

    // Waited on before anything is read, not only before sending. The gate is
    // held while a merge or an adoption rewrites the workspace, and a snapshot
    // taken before that and sent after it is the pre-merge copy: patched
    // against the merged mark, it passes the server's swap and silently
    // reverts every line the other device contributed.
    await PgProjectSync._gate;

    return await withSyncLock(async () => {
      // Read now that the gate and the lock have both had their say, and
      // together, with no `await` between them: `id` and `name` have to
      // describe the same workspace, or a switch landing between the two
      // uploads one project's files under another's id -- and writes that
      // project's mark with them, which a later cheap path then trusts.
      const id = PgExplorer.currentWorkspaceId;
      const name = PgExplorer.currentWorkspaceName;
      if (!id || !name) return "skipped";

      // Another tab may have renamed or deleted this workspace since this
      // tab last read the list. Its files are then gone from under `name`,
      // or were never this id's, and uploading what is there would put that
      // back on the account.
      if (!(await PgWorkspaceRegistry.has(name, id))) {
        report(
          `push project ${id}: workspace no longer registered on disk`,
          null
        );
        return "skipped";
      }

      // Read before the snapshot, so a rewrite that starts while it is being
      // built is still caught before anything is sent
      const generation = PgProjectSync._generationOf(id);
      // Off the store, which every tab shares, not this tab's memory: a tab
      // that fell behind another tab's write would otherwise upload its old
      // copy over the new one, and the server's swap would accept it because
      // the shared mark already carries the newer token.
      const snapshot = await snapshotOf(name);
      // An empty one is refused by `push` itself -- see there
      return await PgProjectSync.push(id, snapshot, name, { generation });
    });
  }

  /**
   * How many times this project's local files have been rewritten by sync.
   *
   * A snapshot is only as current as the files it was read from. Pass this,
   * read before building one, as `push`'s `generation`, and a rewrite that
   * lands in between makes the push stand down instead of uploading a copy
   * the rewrite has already replaced.
   */
  static generationOf(projectId: string) {
    return PgProjectSync._generationOf(projectId);
  }

  /**
   * @param name what to call the project on the server. The local name is
   * authoritative: it is what the user typed, and what they renamed. Without
   * it this fell back to the id, so every project that originated here was
   * stored under its own id -- and a tutorial imported elsewhere as
   * `tut:hello-anchor` is a name `PgTutorial` does not match, so the tutorial
   * read as unstarted on the second device.
   * @param opts -
   * - `immediate`: do not wait on the push gate. Only for the two callers
   *   that run *inside* a hold of the gate: `reconcile`, and the merge's own
   *   upload -- see below. `pushCurrent` and `resolve` wait like any push.
   * - `merging`: set by the merge's own upload, so a refusal is reported
   *   rather than merged again.
   * - `generation`: `generationOf(projectId)` as it was when `snapshot` was
   *   read. A snapshot older than the latest rewrite is not sent; whatever
   *   rewrote the files already uploaded them, or left them to the next
   *   reconcile.
   */
  static async push(
    projectId: string,
    snapshot: Snapshot,
    // eslint-disable-next-line layers/curry-order -- the public signature is the one project-restore and its tests spy on and assert; curried here it would break callers outside this change
    name?: string,
    // eslint-disable-next-line layers/curry-order -- same: the public `push(projectId, snapshot, name?, opts?)` stays
    opts: PushOptions = {}
  ): Promise<PushResult> {
    // Held from reading the mark to writing the new one -- and through a
    // merge a refusal leads to -- so no other tab decides against a mark that
    // is about to change. Re-entrant within this tab: `pushCurrent`,
    // `reconcile` and the merge's own upload already hold it.
    return await withSyncLock(() =>
      PgProjectSync._push(opts, projectId, snapshot, name)
    );
  }

  private static async _push(
    opts: PushOptions & {
      /** Send the whole set even with a mark -- see the `no-files` 400 */
      whole?: boolean;
    },
    projectId: string,
    snapshot: Snapshot,
    name: string | undefined
  ): Promise<PushResult> {
    if (!(await PgProjectSync._ready())) return "skipped";

    // An empty snapshot is not an edit. It is a workspace read mid-rewrite --
    // `replaceWorkspaceFiles` clears the directory before writing the taken
    // copy back -- or one whose directory another tab renamed or deleted
    // away. Sent, it uploads nothing over whatever the server holds.
    //
    // Here rather than in each caller, because every caller reads its
    // snapshot off the same store and can land in the same window: the
    // editor's push, reconcile's, and the user's answer to a banner. Taking
    // another device's copy re-opens the workspace, which is exactly when a
    // push is most likely to be pending -- the version the user just asked
    // to keep, replaced by an empty project.
    if (!Object.keys(snapshot.files).length) {
      report(`push project ${projectId}: refused an empty snapshot`, null);
      return "skipped";
    }

    // Nothing goes up before this browser has reconciled with the account. A
    // push that arrives first carries no token, which the server can only treat
    // as a blind create and refuse -- a "conflict" caused by load order rather
    // than by anything the user did.
    //
    // `reconcile` and the merge's own upload are the exceptions, and have to
    // be: each holds the gate across its whole run and releases it when it
    // returns, so a push issued from inside one that waited here would wait
    // for itself. The gate exists to keep the *editor's* debounced pushes
    // from racing those runs, and a push one of them decided on is not
    // racing anything. `pushCurrent` and the banner's `retry` are not inside
    // a hold, and wait here like the editor's pushes.
    if (!opts.immediate) await PgProjectSync._gate;

    const mark = await PgSyncMark.read(projectId);

    // Only reconcile used to ask whose a project was, and the editor's push
    // uploaded the previous user's leftover project into the account signed
    // in now. Asked only without a mark: one of this account's own settles it.
    if (!mark && (await PgSyncMark.belongsToAnotherAccount(projectId))) {
      PgProjectSync.disown(projectId, "not-uploaded");
      return "skipped";
    }
    // The leftover is gone, so the notice about it must not hold this
    // account's own project
    PgProjectSync.settleOtherAccount(projectId);

    const hashes = await hashFiles(snapshot);
    const localName = name ?? PgProjectSync._names.get(projectId) ?? projectId;
    // A stand-in sync gave the workspace here -- see `SyncMark.localName` --
    // is not a rename, and goes up as the name it stands in for
    const pinned =
      mark?.localName !== undefined && localName === mark.localName;
    const storedName = pinned ? mark!.name : localName;
    // Relative to the last agreement, when there is one. Without a mark there
    // is nothing to be relative to.
    const patch =
      mark && !opts.whole ? diffFiles(mark.files, hashes) : undefined;

    // Before anything that can decline to send. What these files held at the
    // last agreement is the one thing a later merge cannot rebuild, and a
    // project with a question outstanding goes on being edited.
    if (patch) await PgSyncBase.capture(projectId, patch.changed, mark!.files);

    // A project with a question outstanding is not pushed again. This is what
    // turns a conflict from a permanent 409 loop -- the editor's debounce
    // re-firing every few seconds against a token that can never match -- into
    // one refusal and one prompt.
    if (PgProjectSync._conflicts.has(projectId)) {
      return "skipped";
    }

    // After the last await before sending, so a rewrite anywhere since the
    // snapshot was read is seen. Measured against the mark that rewrite left,
    // this snapshot would read as this device undoing it.
    if (
      opts.generation !== undefined &&
      opts.generation !== PgProjectSync._generationOf(projectId)
    ) {
      return "skipped";
    }

    // Nothing the server does not already have. The name matters as much as
    // the files: a rename changes what the row should say without changing a
    // byte.
    //
    // Deliberately not conditioned on `dirty`. That flag is set by any write
    // at all, including rewriting a workspace file with the content it already
    // had -- which `PgProgramInfo` does on every load -- so letting it force
    // an upload meant every reload bumped the row, and a bumped row is what
    // the *other* browser reads as "this project changed elsewhere".
    if (
      patch &&
      !patch.changed.length &&
      !patch.removed.length &&
      mark!.name === storedName
    ) {
      return "unchanged";
    }

    // The whole project, not the patch: a patch is small even when the
    // project it lands in is not, and the server would refuse it for the
    // count or the size. Not sent, the mark stays as it was, and the banner
    // holds pushes for the project until "Try again" finds it under every
    // limit.
    const limit = checkProjectLimits(snapshot.files);
    if (limit) {
      PgProjectSync._raiseFoundBy("client")({
        projectId,
        kind: "too-large",
        limit,
      });
      return "conflict";
    }

    const body = JSON.stringify({
      id: projectId,
      name: storedName,
      kind: projectKindOf(projectId),
      ...(patch
        ? {
            changed: Object.fromEntries(
              patch.changed.map((path) => [path, snapshot.files[path]])
            ),
            removed: patch.removed,
          }
        : { files: snapshot.files }),
      baseUpdatedAt: mark?.updatedAt,
    });

    // Refused here, not sent to be refused: the handler would refuse it the
    // same way, so this saves the round trip and raises the same banner --
    // and, like the handler's refusal, nothing is recorded. Reached only by
    // a body JSON escaping pushed past the cap, since the limits above
    // already hold a project to half of it.
    const bytes = new TextEncoder().encode(body).length;
    if (bytes > MAX_PROJECT_BODY_BYTES) {
      // eslint-disable-next-line unicorn/no-null -- `report` records `null` for a failure with no exception; `undefined` would change the reported message
      report(`push project ${projectId}: ${bytes} bytes, over the limit`, null);
      PgProjectSync._raise({ projectId, kind: "too-large" });
      return "conflict";
    }

    const deadline = timeoutSignal(LOCKED_REQUEST_MS);
    try {
      const response = await PgSession.fetchAuthed("/api/projects", {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body,
        signal: deadline,
      });

      // A refusal this device can do nothing about on its own. 413 joins 409
      // here rather than falling through to the silent branch below: a
      // workspace too big to upload is a project that has stopped syncing, and
      // reporting it only to the console meant nothing on screen ever said so.
      if (response.status === 409 || response.status === 413) {
        const refusal = await refusalOf(response);
        // A swap that missed: another device wrote since this one last
        // agreed. Fold its changes in rather than asking -- the merge asks
        // only about lines both sides changed. Not from inside a merge,
        // which starts over on its own.
        if (refusal.kind === "divergent" && !opts.merging) {
          const local = PgExplorer.workspaceNameOf(projectId);
          if (local) {
            const outcome = await PgProjectSync.mergeWithServer(
              projectId,
              local
            );
            if (outcome === "merged") return "ok";
            // Merged, but the merged copy did not get through: owed, and
            // tried again like any upload the network did not carry
            if (outcome === "merged-unsent") return "unsent";
            if (outcome === "conflict") return "conflict";
            // A merge that could not read the server -- offline since the
            // refusal -- raised nothing, and returning without raising would
            // let the next debounce send the same doomed swap. The plain
            // question below is the fallback. A row that is gone is not this
            // case: the merge has asked about the delete already.
          }
        }
        // Deliberately without recording anything: the upload has not been
        // accepted, and remembering it would make every later attempt look
        // unchanged and strand the project out of sync for good.
        PgProjectSync._raiseFoundBy("server")({ projectId, ...refusal });
        return "conflict";
      }
      if (!response.ok) {
        // The server's own words, when it sent any: a 400 names the check
        // the body failed, which "HTTP 400" alone leaves to guesswork
        const refusal = await response.json().then(
          (answer) => answer,
          // No readable body; the status is reported below all the same
          () => undefined
        );
        // A patch that would leave the account's copy with no files. This
        // device builds its patches from a non-empty snapshot, so the row is
        // already empty -- emptied before the server refused that -- and the
        // whole set puts the files back. Past the gate already, and a whole
        // set is never refused for this, so it is sent once.
        if (patch && refusal?.reason === NO_FILES_REASON) {
          // eslint-disable-next-line unicorn/no-null -- `report` records `null` for a failure with no exception; `undefined` would change the reported message
          report(`push project ${projectId}: account copy was empty`, null);
          return await PgProjectSync._push(
            {
              immediate: true,
              merging: opts.merging,
              generation: opts.generation,
              whole: true,
            },
            projectId,
            snapshot,
            name
          );
        }
        const said = refusal?.error;
        // A 5xx or a 429 may pass on its own, so it is tried again, and
        // reported once until an upload is accepted. A 400 is this body's and
        // comes back for it every time. A 401 has had the session re-read
        // (`PgSession.fetchAuthed`); asking again before that settles would
        // only be refused again.
        const passing = response.status >= 500 || response.status === 429;
        if (!passing || !PgProjectSync._serverFailing.has(projectId)) {
          reportRefused(`push project ${projectId}`, {
            status: response.status,
            said: typeof said === "string" ? said : undefined,
          });
        }
        if (passing) {
          PgProjectSync._serverFailing.add(projectId);
          return "unsent";
        }
        return response.status === 400 ? "refused" : "skipped";
      }

      const accepted = await response.json();
      await PgSyncMark.write(projectId, {
        files: hashes,
        name: storedName,
        ...(pinned ? { localName } : {}),
        updatedAt: accepted.updatedAt,
        dirty: false,
      });
      await PgSyncBase.accepted(
        projectId,
        snapshot,
        projectId === PgExplorer.currentWorkspaceId
      );
      PgProjectSync._clear(projectId);
      PgProjectSync._serverFailing.delete(projectId);
      // Not awaited: a listener pushes conversations, which must not hold
      // up this push or the queue behind it
      for (const cb of PgProjectSync._acceptListeners) cb(projectId);
      return "ok";
    } catch (e) {
      // Nothing recorded: the mark stays where the server last agreed, so the
      // next attempt sends this edit again. If the server did write it before
      // the answer was lost, that attempt is refused and merges this edit
      // with itself, asking nothing.
      const error = timeoutErrorOf(e, deadline);
      report(`push project ${projectId}`, error);
      // Anything else thrown is ours, and would only fail again
      return transportCause(error) ? "unsent" : "skipped";
    }
  }

  /**
   * What the server holds for this user.
   *
   * @returns the project list, or `null` when it could not be read -- sync
   * unavailable, offline, a refused session, a failing server. Never empty for
   * those: reconcile reads a project missing from the list as deleted on
   * another device, so an unreadable list passed off as an empty one deleted
   * every clean synced project on this browser, and tombstoned their rows.
   */
  static async list(): Promise<ServerProject[] | null> {
    if (!(await PgProjectSync._ready())) return null;

    const deadline = timeoutSignal(LOCKED_REQUEST_MS);
    try {
      const response = await PgSession.fetchAuthed("/api/projects", {
        credentials: "include",
        cache: "no-store",
        signal: deadline,
      });
      if (!response.ok) {
        reportRefused("list projects", { status: response.status });
        return null;
      }
      const body = await response.json();
      if (!Array.isArray(body?.projects)) {
        report("list projects: malformed", null);
        return null;
      }
      return body.projects.map(trimmedName);
    } catch (e) {
      report("list projects", timeoutErrorOf(e, deadline));
      return null;
    }
  }

  /** Read one project, snapshot included. Records nothing -- callers decide */
  static async fetch(
    projectId: string
  ): Promise<(ServerProject & { snapshot: Snapshot | null }) | null> {
    const found = await PgProjectSync.read(projectId);
    if (found === "gone") {
      report(`fetch project ${projectId}: HTTP 404`, null);
      return null;
    }
    return found;
  }

  /**
   * `fetch`, telling a row that is not there from a read that did not happen.
   *
   * The two call for different questions. A row tombstoned or never stored
   * is a project deleted elsewhere, which the user can settle; a network
   * failure is a project whose state is simply unknown. Folded into one
   * `null`, a push refused on a deleted row asked the version question, and
   * both of its answers merge against a server with nothing to merge with.
   *
   * @returns the project, `"gone"` for a 404, or `null` for anything else
   * that did not produce one
   */
  static async read(
    projectId: string
  ): Promise<(ServerProject & { snapshot: Snapshot | null }) | "gone" | null> {
    if (!(await PgProjectSync._ready())) return null;

    const deadline = timeoutSignal(LOCKED_REQUEST_MS);
    try {
      const response = await PgSession.fetchAuthed(
        `/api/projects?id=${encodeURIComponent(projectId)}`,
        {
          credentials: "include",
          cache: "no-store",
          signal: deadline,
        }
      );
      if (response.status === 404) return "gone";
      if (!response.ok) {
        reportRefused(`fetch project ${projectId}`, {
          status: response.status,
        });
        return null;
      }

      const body = await response.json();
      if (!body.project) return null;

      const project = trimmedName(body.project);
      PgProjectSync._names.set(project.id, project.name);
      return project;
    } catch (e) {
      report(`fetch project ${projectId}`, timeoutErrorOf(e, deadline));
      return null;
    }
  }

  /**
   * Tombstone a project.
   *
   * The row stays behind on the server so the *other* devices see "deleted"
   * rather than "missing" and do not push their copy back up. Without this the
   * whole tombstone mechanism was unreachable and deleting a project was undone
   * by the next reload.
   */
  static async remove(projectId: string): Promise<boolean> {
    if (!(await PgProjectSync._ready())) return false;

    try {
      const response = await PgSession.fetchAuthed(
        `/api/projects?id=${encodeURIComponent(projectId)}`,
        { method: "DELETE", credentials: "include" }
      );
      if (!response.ok) {
        reportRefused(`delete project ${projectId}`, {
          status: response.status,
        });
        return false;
      }
      return true;
    } catch (e) {
      report(`delete project ${projectId}`, e);
      return false;
    }
  }

  /**
   * Take the server's copy of a project into the local workspace.
   *
   * Only ever takes it over a local copy that is expendable: one whose user
   * files are exactly what the mark says this device last agreed with the
   * server. That is checked here, inside the project's queue, rather than
   * trusted from the caller -- `replaceWorkspaceFiles` clears the directory
   * first, so taking it over anything else is the data loss this whole design
   * exists to prevent. A copy that is not clean is left alone, and nothing is
   * written.
   *
   * @returns the local workspace name, or `null` if nothing was taken
   */
  static adopt(projectId: string): Promise<string | null> {
    // The lock before the queue, on every path that takes both: a task
    // queued here waiting for the lock, behind a holder that then queues
    // here too, would wait for each other forever
    return withSyncLock(() =>
      PgProjectSync._exclusive(projectId, () => PgProjectSync._adopt(projectId))
    );
  }

  private static async _adopt(projectId: string): Promise<string | null> {
    await PgProjectSync._catchUpWithDisk(projectId);
    const full = await PgProjectSync.fetch(projectId);
    // A snapshot that is not a file map would empty the workspace:
    // `replaceWorkspaceFiles` removes the directory before it discovers it has
    // nothing to write back. The server validates this on the way in as well;
    // this is the half that protects rows written before it did.
    if (!isUsableSnapshot(full?.snapshot)) {
      if (full) report(`adopt ${projectId}: unusable snapshot`, null);
      return null;
    }

    let local = PgExplorer.workspaceNameOf(projectId);
    if (!local) return null;

    // Held and counted for the same reasons as a merge's -- see there
    PgProjectSync.holdPushes();
    let bumped = false;
    try {
      // The caller found the local copy expendable, but that was before the
      // fetch above, and possibly before this queued behind a merge. Typing
      // that autosave stored during the round trip, or work a merge left
      // unsent, is in the local copy now and in no other. So it is asked
      // again, here, every time -- and the copy read to answer it is the one
      // the editor is measured against below: any keystroke after this read
      // is folded in rather than overwritten.
      //
      // Declining returns rather than merging in place. The work is already
      // owed to the server, so the editor's next push meets the swap and
      // merges through the ordinary path, and a reconcile that runs first
      // finds the copy dirty and merges it there. Merging here instead would
      // be a second route to the same result with its own ordering to get
      // right.
      const before = (await snapshotOf(local)).files;
      const mark = await PgSyncMark.read(projectId);
      if (!mark || !(await isCleanAgainst(mark, local, before))) return null;

      // Only once the copy is known to be expendable: a push already reading
      // this copy is carrying work, and stopping it would leave that work to
      // wait for whatever runs next
      PgProjectSync._bump(projectId);
      bumped = true;
      // The account's copy, except for a keypair only this device holds: a
      // device that built before generated files were uploaded has the one
      // keypair its program was deployed with, and dropping it here made the
      // next build mint a new address
      const files = withLocalKeypair(full!.snapshot!.files, before);
      await PgExplorer.replaceWorkspaceFiles(local, files);
      // Renamed on the other device. The copy is clean, so its name is the
      // one last agreed, and only the server's moved. After the files, so a
      // rename of the open workspace, which re-opens it, reads the new ones.
      //
      // A stand-in name this device already had for the project counts as
      // the agreed one: it is what sync left here, not a rename.
      const agreedName = mark.localName === local ? mark.name : local;
      if (mergeName(mark.name, agreedName, full!.name) === "server") {
        local = await renameToServer(projectId, local, full!.name);
      }
      // Still the server's hashes, carried keypair or not. That is what makes
      // the keypair read as a local change, which the next push uploads: the
      // write event the rewrite fires for the file schedules it for the open
      // project, and opening any other one rewrites the file and does the same.
      const agreed = await hashFiles(full!.snapshot!);
      await PgSyncMark.write(projectId, {
        files: agreed,
        name: full!.name,
        // Still not the server's name: taken here, or the rename failed
        ...(local !== full!.name ? { localName: local } : {}),
        updatedAt: full!.updatedAt,
        dirty: false,
      });
      // The local copy is now the server's, so nothing kept against the old
      // agreement is a base for anything
      await PgSyncBase.clear(projectId);

      // Done here rather than in the callers because every path that adopts
      // has the same problem: the reconcile's own, and a backgrounded tab
      // coming back. The latter had no re-read at all, so a tab that adopted
      // on regaining focus kept showing files that were no longer on disk --
      // and pushed them back up on the next edit.
      //
      // Re-opening is not inert -- `PgProgramInfo` rewrites the keypair file
      // -- so the workspace will differ from the snapshot just adopted within
      // a moment. That is why reconcile decides on the mark's per-file hashes,
      // compared on user files only: the user's files are what this cannot
      // change, and the generated ones ride along on the next upload.
      const owed = await PgProjectSync._catchUp(local, before, files);
      // The account's copy of a file typed into is its base from here on --
      // see `PgSyncBase`. Kept now, while it is known: the shadow is re-taken
      // from memory, which holds the folded copy once typing is folded in,
      // before the re-open or after it.
      await PgSyncBase.capture(projectId, owed, agreed, files);
      // Typing folded into the server's copy is on this device alone. After
      // the mark above, which said the copy was exactly the server's, or the
      // cheap path in reconcile would skip the project until the next edit. A
      // carried keypair is owed too, and flagged for the same honesty, though
      // what uploads it is the push described above rather than reconcile.
      if (owed.length || files !== full!.snapshot!.files) {
        await PgSyncMark.markDirty(projectId);
      }
    } finally {
      if (bumped) PgProjectSync._bump(projectId);
      PgProjectSync.releasePushes();
    }

    return local;
  }

  /**
   * Bring every other copy of a workspace's files level with the store, once
   * sync has rewritten it: the editor's buffers, then -- for the current
   * workspace -- the explorer's memory, then any buffer that appeared during
   * the re-open, as an editor that mounted in between has.
   *
   * `replaceWorkspaceFiles` writes the store and nothing else. The explorer
   * re-reads on a re-open, but Monaco keeps a model per path and reuses it on
   * the next open rather than taking the file's new content, and its autosave
   * writes `editor.getValue()` back half a second after any keystroke. Left
   * alone, the open file went on showing the pre-merge text and the next
   * keystroke saved it over the merged one -- on every merge of an open file.
   *
   * Runs inside the push gate, so nothing uploads before memory and editor
   * agree with the store.
   *
   * @param before what the caller read as the local copy before rewriting.
   * A buffer that no longer matches it was typed into since, and is folded
   * into the new content rather than overwritten.
   * @returns the paths something was folded into: the store holds content
   * for them that is not `after`, which is all the caller has recorded or
   * uploaded
   */
  private static async _catchUp(
    localName: string,
    before: Record<string, string>,
    after: Record<string, string>
  ): Promise<string[]> {
    const paths = [
      ...new Set([...Object.keys(before), ...Object.keys(after)]),
    ].sort();
    const folded: string[] = [];
    // Paths a pass below has brought level, so the next one leaves them be.
    // A path that failed is not among them, and the next pass tries it again.
    const caughtUp = new Set<string>();

    const catchUpBuffers = async (when: "before re-open" | "after re-open") => {
      // Read on every pass, not once: the editor can mount between them
      const buffers = PgExplorer.editorBuffers;
      if (!buffers) return;

      for (const path of paths) {
        if (caughtUp.has(path)) continue;
        const full = `/${localName}/${path}`;
        let content: string | undefined;
        try {
          // Read and written with nothing awaited in between, so a keystroke
          // cannot land after the read and be overwritten by the write
          const buffer = buffers.read(full);
          if (buffer === undefined) continue;
          const read = before[path];

          if (!(path in after)) {
            if (buffer !== read) {
              report(
                `catch up ${localName}: ${path} was edited here while sync removed it; the edit was discarded`,
                // eslint-disable-next-line unicorn/no-null -- `report` records `null` for a failure with no exception; `undefined` would change the reported message
                null
              );
            }
            buffers.discard(full);
            caughtUp.add(path);
            // Dropping the model flushes its pending autosave, and memory
            // still lists the file until the re-open, so that save -- or one
            // that fired while the caller awaited -- wrote the file back.
            // Left there, the next push uploads it over the other device's
            // delete. Removed without reading first: a read that fails
            // cannot tell a written-back file from an absent one.
            try {
              await PgFs.removeFile(full);
            } catch (e) {
              if (!isMissing(e)) report(`remove ${full}`, e);
            }
            continue;
          }

          content = after[path];
          if (read !== undefined && buffer !== read && buffer !== content) {
            // Nobody is asked here: the typing is seconds old and the user is
            // still in the file, so an overlap keeps the synced copy and says so
            const merged = merge3(read, buffer, content);
            if (merged.kind === "conflict") {
              report(
                `catch up ${localName}: what was typed in ${path} during sync overlaps what sync wrote; the synced copy was kept`,
                // eslint-disable-next-line unicorn/no-null -- `report` records `null` for a failure with no exception; `undefined` would change the reported message
                null
              );
            } else {
              content = merged.text;
            }
          }
          if (buffer !== content) buffers.write(full, content);
          caughtUp.add(path);
          if (content !== after[path]) folded.push(path);
          // Nothing more to do when nothing was folded in, the buffer held
          // either copy, and the store still holds `after`: writing it again
          // would announce a change to the other tabs that is none.
          //
          // Read, not assumed. Between writing `after` and getting here the
          // caller awaited its upload (merge) or its mark (adopt), and a
          // pending autosave fired in that window writes the old buffer over
          // `after`. From here the buffer is `after`, and an autosave already
          // under way with the old text is ahead of this read in the fs queue.
          if (
            content === after[path] &&
            (buffer === read || buffer === content) &&
            (await PgProjectSync._readStored(full)) === content
          ) {
            continue;
          }
        } catch (e) {
          report(`catch up ${localName}: editor buffer ${path} (${when})`, e);
          continue;
        }

        // The store too, after any autosave that fired during the rewrite, or
        // during the caller's await, with the old text. Before the re-open, so its re-read finds what
        // the editor shows. After it, memory has been read already, so it is
        // set here too: a fold that left the buffer as it was fires no
        // autosave to bring memory along, and a build reads memory.
        try {
          await PgFs.writeFile(full, content, { createParents: true });
          if (when === "after re-open") {
            PgExplorer.saveFileToState(full, content);
          }
        } catch (e) {
          report(`catch up ${localName}: write ${path} (${when})`, e);
          // The store lacks the fold: the next pass writes it again, and
          // until one does, no base is kept for content the store never held
          caughtUp.delete(path);
          const at = folded.indexOf(path);
          if (at !== -1) folded.splice(at, 1);
        }
      }
    };

    await catchUpBuffers("before re-open");

    // Only the current workspace is held in memory. Re-opening it inside the
    // gate is safe now the gate is counted: the reconcile its switch starts
    // takes a hold of its own, and skips this project while a merge of it is
    // still running.
    if (localName === PgExplorer.currentWorkspaceName) {
      // A failed re-open is reported, not thrown: the folds above are in the
      // store already, and a caller that never gets `folded` keeps no base
      // for them and leaves the mark clean, so the next exchange asked about
      // the whole file, or never sent the typing at all
      try {
        await PgExplorer.switchWorkspace(localName);
      } catch (e) {
        report(`catch up ${localName}: re-open`, e);
      }
      // Again, for buffers the pass above could not reach. The editor
      // registers its buffers only once its lazy chunk has loaded and
      // `initLanguages` has resolved, which on a slow machine is after any
      // rewrite that lands soon after load: the first reconcile's adoption,
      // a banner answered at once. An editor that registered between the
      // pass above and the re-read built its models from the text just
      // replaced, and the re-open reused them, so the pane kept showing the
      // replaced file. One that registers after this reads memory re-opened.
      await catchUpBuffers("after re-open");
    }

    return folded;
  }

  /**
   * Fold the server's copy into this device's, asking only about the lines
   * both changed.
   *
   * The order of the writes is what makes an interruption harmless. Local
   * files first: a tab closed after that still holds the old agreement, so
   * the next reconcile sees both sides moved and merges again -- converging,
   * because the server's changes are already in. Then the mark and base, which
   * make the server's copy the agreement. Then the upload, which a closed tab
   * leaves to the next reconcile as an ordinary "this device is ahead".
   *
   * @param prefer how to settle the files that cannot be merged: one side's
   * copy of each, or the user's own content per file (`ResolvedFiles`).
   * Content is pinned to the two copies the user was shown: it is applied
   * only when, on the first attempt's read, every entry -- in conflict now
   * or not -- has the `localHash` and `serverHash` of the copies there now,
   * and every conflicted file has an entry. Any pin that misses refuses the
   * whole answer: nothing is written or uploaded, and the question is raised
   * again with the files as they are now -- those still in conflict, and the
   * answered ones that now merge on their own as `settled` (`refusedOf`) --
   * even when nothing conflicts any more, since the user answered about
   * copies that are gone. Once applied, the content is this device's copy:
   * a retry after a refused upload merges that copy with the server's newer
   * one as any merge would, without the answer, and asks again only about
   * lines that overlap. Without `prefer`, a conflict is raised and nothing
   * written. The name merges as for `"local"`.
   * @param asked the files the user was shown when they picked `prefer`. The
   * answer covers those and no others: when the server has moved since and
   * something else now overlaps too, the question is asked again, with the
   * new set, rather than answered on the user's behalf. Absent when the
   * question was about the whole project.
   */
  static mergeWithServer(
    projectId: string,
    localName: string,
    prefer?: "local" | "server" | ResolvedFiles,
    asked?: readonly string[]
  ): Promise<MergeOutcome> {
    // Lock, then queue -- see `adopt`
    return withSyncLock(() =>
      PgProjectSync._exclusive(projectId, () =>
        PgProjectSync._mergeWithServer(projectId, localName, prefer, asked)
      )
    );
  }

  private static async _mergeWithServer(
    projectId: string,
    localName: string,
    prefer?: "local" | "server" | ResolvedFiles,
    asked?: readonly string[]
  ): Promise<MergeOutcome> {
    await PgProjectSync._catchUpWithDisk(projectId);
    // Held for the whole merge, re-open included. Counted, so a reconcile
    // that starts or finishes meanwhile can neither open it early nor have
    // it opened under it.
    PgProjectSync.holdPushes();
    // Every snapshot of this project read before now is of files this may be
    // about to replace, so none of them may be sent
    PgProjectSync._bump(projectId);
    // What was read as local on the first attempt -- what the editor's
    // buffers were last known to agree with -- and what the store holds now
    let first: Record<string, string> | null = null;
    let written: Record<string, string> | null = null;
    // What the workspace holds after an attempt that wrote it, kept rather
    // than re-read: a retry has to start from exactly what the first attempt
    // wrote, folded typing included, and take nothing else for local work --
    // or it would undo, silently, the server's changes that attempt merged in.
    let carried: Record<string, string> | null = null;

    try {
      for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
        const full = await PgProjectSync.read(projectId);
        // Deleted on another device, most likely while this one was editing:
        // the question is whether to keep the work, not which version wins
        if (full === "gone") {
          PgProjectSync._raise({ projectId, kind: "deleted-elsewhere" });
          return "conflict";
        }
        if (!full || !isUsableSnapshot(full.snapshot)) {
          // Unreadable is reported where the read failed; a row holding
          // nothing a merge can start from is reported here
          if (full?.snapshot) {
            // eslint-disable-next-line unicorn/no-null -- `report` records `null` for a failure with no exception; `undefined` would change the reported message
            report(`merge project ${projectId}: unusable snapshot`, null);
          }
          return "failed";
        }

        // Only what sync carries: a row stored before the server refused
        // other `.workspace/` paths may hold one, which an upload may not
        const server = Object.fromEntries(
          Object.entries(full.snapshot.files).filter(([path]) =>
            isSyncedPath(path)
          )
        );
        const local = carried ?? (await snapshotOf(localName)).files;
        first ??= local;
        // The same state `push` refuses: a store emptied by
        // `replaceWorkspaceFiles` or another tab reads as a project with every
        // file deleted, and merging that would
        // delete them on the server too
        if (!Object.keys(local).length) {
          report(
            `merge project ${projectId}: refused an empty local copy`,
            null
          );
          return "failed";
        }
        const mark = await PgSyncMark.read(projectId);
        const [localHashes, serverHashes] = await Promise.all([
          hashFiles({ files: local }),
          hashFiles({ files: server }),
        ]);

        // What a push would have kept before sending. A merge that reconcile
        // starts can reach an edit no push has seen -- autosaved, its
        // debounce still pending -- and without this it had no base for it.
        // First attempt only: a retry's local copy is the merge's own result,
        // and the shadow's hash check refuses anything but the agreement.
        if (mark && !carried) {
          await PgSyncBase.capture(
            projectId,
            diffFiles(mark.files, localHashes).changed,
            mark.files
          );
        }

        const plan = planMerge({
          base: mark?.files ?? {},
          baseContents: await PgSyncBase.read(projectId),
          local,
          localHashes,
          server,
          serverHashes,
        });

        // Content written against copies that are no longer these is no
        // answer at all, for any of its files, and the user sees where the
        // files stand now before anything is written -- even a file that
        // would now merge on its own. Checked before content is applied;
        // once it is (`carried`), it is this device's copy, merged on a
        // retry like any other.
        const hashes = { local: localHashes, server: serverHashes };
        if (
          typeof prefer === "object" &&
          !carried &&
          !pinsHold(prefer, hashes)
        ) {
          PgProjectSync._raise(
            refusedOf({ projectId, plan, answer: prefer, hashes })
          );
          return "conflict";
        }
        const answer =
          typeof prefer === "object" && carried ? undefined : prefer;

        // Unanswered, or answered about other files than these. Checked on
        // every attempt: a retry re-reads a server that may have moved again.
        if (!answers(plan, answer, asked)) {
          PgProjectSync._raise(divergentOf(projectId, plan));
          return "conflict";
        }

        const merged = settleConflicts(plan, answer ?? "server", local, server);
        if (!Object.keys(merged).length) {
          report(`merge project ${projectId}: refused an empty result`, null);
          return "failed";
        }

        // The name merges like a file, against the one last agreed. Renamed
        // only on the other device, the workspace takes the server's name
        // here, before anything is written under the old one. Renamed here,
        // or on both, the local name stands, and the upload below sends it.
        //
        // A stand-in name sync gave the workspace earlier counts as the
        // agreed one, and one this rename leaves -- the server's name taken
        // here, or the rename failed -- is recorded as such, so no push
        // sends it: see `SyncMark.localName`.
        //
        // Content the user wrote is this device's answer, so it keeps this
        // device's name as "Keep this version" would.
        const standIn = mark?.localName === localName;
        const takeServer =
          mergeName(
            mark?.name,
            standIn ? mark!.name : localName,
            full.name,
            typeof answer === "object" ? "local" : answer
          ) === "server";
        if (takeServer && localName !== full.name) {
          localName = await renameToServer(projectId, localName, full.name);
        }
        const localStandIn =
          (takeServer || standIn) && localName !== full.name
            ? localName
            : undefined;

        if (!sameFiles(merged, local)) {
          await PgExplorer.replaceWorkspaceFiles(localName, merged);
          written = merged;
        }
        await PgSyncMark.write(projectId, {
          files: serverHashes,
          name: full.name,
          ...(localStandIn ? { localName: localStandIn } : {}),
          updatedAt: full.updatedAt,
          // Clean when the merge came out as the server's copy -- identical
          // copies, or only the server moved. Left set otherwise, so a merge
          // whose upload never lands still reads as work owed. A name of this
          // device's own is owed as well; a stand-in is not, no push sends it.
          dirty:
            !sameFiles(merged, server) ||
            (localName !== full.name && !localStandIn),
        });
        await PgSyncBase.replace(
          projectId,
          baseAfterMerge(merged, server, serverHashes)
        );

        // Cleared before uploading: `push` refuses a project with a question
        // outstanding, and this is the answer to it
        PgProjectSync._clear(projectId);
        const result = await PgProjectSync.push(
          projectId,
          { files: merged },
          localName,
          { immediate: true, merging: true }
        );
        // "unchanged" is nothing left to send, "unsent" an upload that did not
        // get through (said, so the editor's push that led here tries again),
        // "skipped" one sync declined or could not make; all leave a mark the
        // next reconcile continues from. A refused upload merged nothing into the account's copy, and no
        // question was up for it: the push cleared it above. Ask, or the
        // project stops syncing with nothing on screen.
        if (result === "refused") {
          // TODO: a 400 asks the version question, whose answers
          // meet the same refusal; it needs a refusal banner of its own
          PgProjectSync._raise({ projectId, kind: "divergent" });
          return "conflict";
        }
        if (result === "unsent") return "merged-unsent";
        if (result !== "conflict") return "merged";

        // A refusal that is not about versions is the user's to clear: a
        // merged project over a limit keeps the limit's banner
        if (PgProjectSync._conflicts.get(projectId)?.kind !== "divergent") {
          return "conflict";
        }
        // Another write landed between the fetch and the upload. The mark and
        // base above are still an honest record, so start over from it.
        PgProjectSync._clear(projectId);
        carried = merged;
      }

      PgProjectSync._raise({ projectId, kind: "divergent" });
      return "conflict";
    } finally {
      try {
        // Before the gate opens: until the editor and memory hold what the
        // store now does, any push would read the pre-merge copy
        const folded = written
          ? await PgProjectSync._catchUp(localName, first!, written)
          : [];
        if (folded.length) {
          // What the merge wrote is the agreement for these files, or its
          // base is kept already -- the merged copy when its upload landed,
          // the server's when it did not. Kept now, as in `_adopt`: the
          // shadow is re-taken from memory, which holds the folded copy and
          // so no longer matches the mark.
          const mark = await PgSyncMark.read(projectId);
          if (mark) {
            await PgSyncBase.capture(projectId, folded, mark.files, written!);
          }
          // The mark was written, and the upload made, from the merged copy
          // alone. What the editor folded in on top is on this device only,
          // and a mark that says nothing is owed would have reconcile's cheap
          // path skip the project until the next edit.
          await PgSyncMark.markDirty(projectId);
        }
      } finally {
        // And after catching up, so a snapshot read while it ran is not sent
        PgProjectSync._bump(projectId);
        PgProjectSync.releasePushes();
      }
    }
  }

  /**
   * Whether a merge or adoption of this project is running, or waiting to.
   *
   * Reconcile leaves such a project for its next pass: the merge is already
   * reading the server and rewriting the workspace, and a second pass over
   * the same project would only queue behind it with a decision made before
   * it ran.
   */
  static isMerging(projectId: string) {
    return PgProjectSync._merging.has(projectId);
  }

  /**
   * Give a workspace the server's name back, where sync left it a stand-in
   * (`SyncMark.localName`) and the name has since come free here.
   *
   * In the project's queue, and not while a merge of it runs: a merge holds
   * the workspace's name for the whole exchange, and a rename under it sent
   * its reads and writes to a name that no longer exists.
   *
   * @returns whether the workspace was renamed
   */
  static settleStandIn(projectId: string, serverName: string) {
    if (PgProjectSync.isMerging(projectId)) return Promise.resolve(false);
    return PgProjectSync._exclusive(projectId, async () => {
      const local = PgExplorer.workspaceNameOf(projectId);
      const mark = await PgSyncMark.read(projectId);
      if (
        !local ||
        !mark ||
        mark.localName !== local ||
        mark.name !== serverName ||
        // Refused by `renameWorkspace` on every pass: see `renameToServer`
        !PgExplorer.isWorkspaceNameValid(serverName) ||
        PgExplorer.allWorkspaceNames?.includes(serverName)
      ) {
        return false;
      }
      try {
        await PgExplorer.renameWorkspace(serverName, { from: local });
      } catch (e) {
        report(`rename ${local} back to ${serverName}`, e);
        return false;
      }
      const settled = { ...mark };
      delete settled.localName;
      await PgSyncMark.write(projectId, settled);
      return true;
    });
  }

  /**
   * What the store holds for a file, or `undefined` when it cannot say --
   * missing or unreadable. `undefined` makes `_catchUp` write, which at worst
   * repeats a write.
   */
  private static async _readStored(path: string): Promise<string | undefined> {
    try {
      return await PgFs.readToString(path);
    } catch (e) {
      if (!isMissing(e)) report(`read ${path}`, e);
      return undefined;
    }
  }

  /**
   * Bring the open workspace in line with the store before an adopt or a
   * merge reads it.
   *
   * Both read the local copy off the store, which every tab shares, and then
   * treat an editor buffer that differs from it as typing to fold in. In a
   * tab that has not yet caught up with another tab's write, the buffer is
   * not typing, it is the stale copy -- and folding it in reverted the other
   * tab's edit and uploaded the revert. A reconcile pass reloads first on its
   * own; this is for the paths that arrive without one: a push refused with a
   * 409, and an answer to the banner.
   */
  private static async _catchUpWithDisk(projectId: string) {
    if (projectId !== PgExplorer.currentWorkspaceId) return;
    try {
      await reloadCurrentFromDisk();
    } catch (e) {
      report(`reload before sync ${projectId}`, e);
    }
  }

  /**
   * Run `task` once nothing else is rewriting this project, then let the
   * next one in.
   *
   * Two merges of one project cannot overlap safely. Each reads the local copy
   * and the agreement from the mark, at different moments: a
   * second merge that read memory before the first had re-opened the
   * workspace, and the mark after the first had written it, planned the
   * pre-merge copy against the new agreement -- so every line only the other
   * device changed read as this device reverting it, and it uploaded the
   * revert, which the swap accepted. The second push to arrive -- a debounce
   * refused mid-reconcile, or the user answering the banner -- reaches here
   * as easily as the first.
   *
   * So a later caller waits, and then runs from scratch: fresh reads, its own
   * `prefer`. Handing it the earlier call's outcome instead would answer the
   * banner with whatever the reconcile decided.
   *
   * Nothing a task awaits may wait on this project's chain in turn. The merge's
   * own upload does not merge again (`merging`), and the reconcile its re-open
   * starts is not awaited and skips a project that `isMerging`.
   *
   * @param task given whether it had to wait, since what the caller decided
   * before calling may no longer hold
   */
  private static async _exclusive<T>(
    projectId: string,
    task: (waited: boolean) => Promise<T>
  ): Promise<T> {
    const previous = PgProjectSync._tails.get(projectId);
    let finish!: () => void;
    // Resolves whatever the task does, so a failure cannot wedge the chain
    const tail = new Promise<void>((resolve) => (finish = resolve));
    PgProjectSync._tails.set(projectId, tail);
    PgProjectSync._merging.set(
      projectId,
      (PgProjectSync._merging.get(projectId) ?? 0) + 1
    );

    try {
      if (previous) await previous;
      return await task(!!previous);
    } finally {
      const left = (PgProjectSync._merging.get(projectId) ?? 1) - 1;
      if (left) PgProjectSync._merging.set(projectId, left);
      else PgProjectSync._merging.delete(projectId);
      // Only the newest link is kept, and only while it is outstanding, so
      // the map holds at most one promise per project that is busy
      if (PgProjectSync._tails.get(projectId) === tail) {
        PgProjectSync._tails.delete(projectId);
      }
      finish();
    }
  }

  /**
   * Act on the user's answer to a conflict, and stop asking.
   *
   * `keep-local`, `take-server` and `resolved` all go through
   * `mergeWithServer`, answering for the paths the conflict named. A
   * `resolved` answer made against copies that have moved since is refused
   * there, and the conflict comes back with the files as they are now.
   *
   * @returns whether the conflict is now settled. `false` leaves the prompt up
   * rather than pretending a failed resolution succeeded.
   */
  static resolve(projectId: string, resolution: Resolution): Promise<boolean> {
    // Held for the whole answer: every branch reads or writes the sync marks,
    // and the user's answer must not land between another tab's read and its
    // write any more than the automatic paths may
    return withSyncLock(() => PgProjectSync._resolve(projectId, resolution));
  }

  private static async _resolve(
    projectId: string,
    resolution: Resolution
  ): Promise<boolean> {
    const name = PgExplorer.workspaceNameOf(projectId);

    try {
      // Every answer but a delete reads this workspace's files off the store,
      // under the name this tab has for it. Another tab may have renamed or
      // deleted it since this tab last read the list, and the files under
      // that name are then gone, or another project's: `retry` would upload
      // them over the account's copy, and `keep-as-new` would keep them. The
      // question stays up instead, for an answer made against the list as it
      // is now.
      if (
        name &&
        resolution !== "delete-local" &&
        !(await PgWorkspaceRegistry.has(name, projectId))
      ) {
        report(
          `resolve ${projectId} as ${describeResolution(
            resolution
          )}: workspace no longer registered on disk`,
          null
        );
        return false;
      }

      if (typeof resolution === "object") {
        if (!name) return false;
        // The same path as the two whole-file answers below, with the
        // user's content for the conflicted files. The merge applies it only
        // to the copies it was written against, and asks again otherwise.
        const outcome = await PgProjectSync.mergeWithServer(
          projectId,
          name,
          resolution.files,
          PgProjectSync._askedPaths(projectId)
        );
        return isMerged(outcome);
      }

      switch (resolution) {
        case "keep-local":
        case "take-server": {
          if (!name) return false;
          // Only the files that could not be merged follow the user's answer;
          // everything that merged stays merged. Only the files the banner
          // named, too: the merge re-reads the server, and an answer about
          // `src/lib.rs` is not an answer about a file that has come to
          // overlap since.
          const outcome = await PgProjectSync.mergeWithServer(
            projectId,
            name,
            resolution === "keep-local" ? "local" : "server",
            PgProjectSync._askedPaths(projectId)
          );
          return isMerged(outcome);
        }

        case "delete-local": {
          if (name) await PgExplorer.deleteWorkspace(name);
          await PgSyncMark.remove(projectId);
          await PgSyncBase.clear(projectId);
          // The server tombstoned its conversation with it, and a tutorial
          // started again under this id must not inherit the old chat
          await PgThreadIndex.forget(projectId);
          PgProjectSync._clear(projectId);
          return true;
        }

        case "keep-as-new": {
          if (!name) return false;
          // A new id, because the old one is tombstoned on the server and
          // every push under it would be refused for the life of the account.
          // Imported alongside, then the original is removed -- there is no
          // API for re-keying a workspace in place.
          const snapshot = await snapshotOf(name);
          // Nothing to keep, and the original goes below: an empty copy
          // under a new name would be the work lost, with a project left
          // standing to say it was kept
          if (!Object.keys(snapshot.files).length) {
            report(
              `resolve ${projectId} as keep-as-new: nothing to keep`,
              null
            );
            return false;
          }
          const fresh = `${name} (kept)`;
          const freshId = uuid();
          await PgExplorer.importWorkspace(fresh, {
            id: freshId,
            files: snapshot.files,
          });
          // The conversation is part of the work being kept. Under a fresh
          // thread id, because the old one is tombstoned on the server
          // along with the project, and would be refused for ever.
          //
          // Not carried, the original stays and the copy goes, so the
          // question can be answered again: deleting the original would
          // forget the conversation that failed to move.
          if (!(await PgThreadIndex.carry({ from: projectId, to: freshId }))) {
            await PgExplorer.deleteWorkspace(fresh);
            return false;
          }
          // The mark before the workspace. The delete event settles every
          // mark whose workspace is gone, and this project is being settled
          // here: with its mark still present, the event deleted it on the
          // server a second time and forgot its conversation by id.
          await PgSyncMark.remove(projectId);
          await PgSyncBase.clear(projectId);
          await PgExplorer.deleteWorkspace(name);
          PgProjectSync._clear(projectId);
          await PgExplorer.switchWorkspace(fresh);
          return true;
        }

        case "retry": {
          if (!name) return false;
          // Cleared before pushing, not after: `push` refuses a project that
          // has a question outstanding, and this *is* the answer to it.
          //
          // A push that is refused again raises from inside, so the banner
          // comes back by itself and says which refusal it hit this time --
          // renaming into a *second* taken name keeps the same prompt, and a
          // project that shrank below the size cap only to hit a real
          // divergence gets the version question it now deserves. A push with
          // nothing to send is settled too: the user undid whatever went
          // over a limit, and the server already holds the project as it is
          // now. The outcomes that raise nothing are a push that never
          // reached the server and one refused with a 400, which is why the
          // original question is put back for them: being offline does not
          // mean the name is free, and a refusal is no answer. Put
          // back through `_raise`, so no limit event fires twice for one
          // banner.
          const previous = PgProjectSync._conflicts.get(projectId) ?? null;
          PgProjectSync._clear(projectId);

          const result = await PgProjectSync.push(
            projectId,
            await snapshotOf(name),
            name
          );
          if (result === "ok" || result === "unchanged") return true;

          if (previous && !PgProjectSync._conflicts.has(projectId)) {
            PgProjectSync._raise(previous);
          }
          return false;
        }
      }
    } catch (e) {
      report(`resolve ${projectId} as ${describeResolution(resolution)}`, e);
      return false;
    }
  }

  /** Raise a conflict from outside the push path -- reconcile's cases */
  static raise(conflict: Conflict) {
    PgProjectSync._raise(conflict);
  }

  /** Every project currently waiting on an answer */
  static get conflicts(): Conflict[] {
    return [...PgProjectSync._conflicts.values()];
  }

  static conflictFor(projectId: string | null | undefined): Conflict | null {
    if (!projectId) return null;
    return PgProjectSync._conflicts.get(projectId) ?? null;
  }

  /**
   * Fires with a project's id each time the server accepts a push of it, so
   * a conversation refused for `no-project` can follow its project up
   * (HOO-2882). A listener must not throw and must not wait.
   */
  static onDidAccept(cb: (projectId: string) => void): Disposable {
    PgProjectSync._acceptListeners.add(cb);
    return {
      dispose: () => PgProjectSync._acceptListeners.delete(cb),
    };
  }

  /**
   * Fires whenever the set of outstanding conflicts changes, raised *or*
   * settled. The banner had no way to hear the second, so once shown it stayed
   * up for the rest of the session -- including over projects with no conflict.
   */
  static onDidChangeConflicts(cb: () => void): Disposable {
    PgProjectSync._conflictListeners.add(cb);
    return {
      dispose: () => PgProjectSync._conflictListeners.delete(cb),
    };
  }

  /**
   * Whether syncing is possible at all: signed in, against a deployment that
   * has a database.
   *
   * Exposed so callers can bail out *before* doing the work that feeds a
   * request. Every method here already short-circuits, but `push` takes a
   * snapshot as an argument, so a caller that builds one first pays for
   * reading the whole workspace off disk to hand it to a function that will
   * discard it -- once per project, on every reconcile.
   */
  static async isAvailable() {
    return await PgProjectSync._ready();
  }

  /**
   * Whether the project rows go on reading marks with nobody signed in: a
   * session that ended keeps its account's (`currentUserId` in `sync-mark`).
   * Apart from `isAvailable`, because reconcile asks that, and must not run.
   */
  static async hasExpiredMarks() {
    return !!PgSession.expiredUser && (await PgSyncClient.available());
  }

  /** Remember a name for a project whose workspace may not exist locally yet */
  static rememberName(projectId: string, name: string) {
    PgProjectSync._names.set(projectId, name);
  }

  /**
   * Whether this tab is currently giving the browser back.
   *
   * Sign-out removes this device's copy of projects the account keeps, so the
   * next person here is not shown them. Every one of those removals reaches
   * the explorer as an ordinary delete, and `project-sync` answers a workspace
   * that no longer resolves by tombstoning it -- which is right when the user
   * deleted it and catastrophic when they merely signed out. The two are
   * indistinguishable from the event alone: `onDidDeleteWorkspace` carries no
   * id, and nothing else says who asked.
   *
   * So the sign-out path says so itself, and the effect stops treating its own
   * teardown as user activity. Without it, signing out emptied the account --
   * the rows were tombstoned and their snapshots cleared -- and signing back
   * in restored nothing, because there was nothing left to restore.
   */
  static get isSigningOut() {
    return PgProjectSync._signingOut;
  }

  /**
   * Run the sign-out teardown with this tab's own deletes disowned.
   *
   * A counter rather than a boolean: a nested or repeated release must not
   * clear the flag while an outer one is still running.
   */
  static async whileSigningOut<T>(fn: () => Promise<T>): Promise<T> {
    PgProjectSync._signingOut++;
    try {
      return await fn();
    } finally {
      PgProjectSync._signingOut--;
    }
  }

  /**
   * Hold every push until `releasePushes`.
   *
   * Called on load and again whenever a backgrounded tab comes back, before
   * anything can fire. The alternative is a race: the editor's own debounce is
   * a few seconds, the reconcile is several round trips, and whichever wins
   * decides whether the user is accused of a conflict. Holding makes the answer
   * the same every time.
   *
   * Open by default, so a caller that never reconciles -- a test, or any entry
   * point that does not run the session effect -- is not left waiting on
   * something that will never happen.
   */
  static holdPushes() {
    // Counted, not a single slot. Load, a tab coming back, and a merge each
    // hold for their own reasons and overlap freely; with one slot, whichever
    // finished first opened the gate for all of them -- a reconcile ending
    // mid-merge let the editor upload the pre-merge copy, and a merge ending
    // mid-reconcile did the same to the reconcile.
    if (PgProjectSync._holds++ > 0) return;
    PgProjectSync._gate = new Promise((resolve) => {
      PgProjectSync._release = resolve;
    });
  }

  /**
   * Give up one hold. Pushes go through once every holder has let go. A
   * release with no hold outstanding does nothing, so it cannot open a gate
   * someone else is holding.
   */
  static releasePushes() {
    if (!PgProjectSync._holds) return;
    if (--PgProjectSync._holds > 0) return;
    PgProjectSync._openGate();
  }

  /**
   * Drop everything derived from the signed-in account.
   *
   * Called on sign-out as well as from tests. Leaving it behind meant the next
   * user on this browser was shown a conflict banner for a project they had
   * never touched: tutorial ids are derived from the name and so are identical
   * across accounts, and the previous account's token was still in memory.
   */
  static reset() {
    PgProjectSync._names.clear();
    PgProjectSync._conflicts.clear();
    PgProjectSync._conflictListeners.clear();
    PgProjectSync._signingOut = 0;
    PgProjectSync._merging.clear();
    PgProjectSync._tails.clear();
    PgProjectSync._generations.clear();
    PgProjectSync._disowned.clear();
    PgProjectSync._serverFailing.clear();
    // Every hold at once: a reset is the one place that is allowed to
    PgProjectSync._holds = 0;
    PgProjectSync._openGate();
  }

  /**
   * Leave a project alone as another account's
   * (`PgSyncMark.belongsToAnotherAccount`): tell the user, for a tutorial, and
   * warn of it once per project and case per account. The editor's push meets
   * it every few seconds while the user types, and reconcile on every switch
   * and refocus.
   */
  static disown(projectId: string, why: Disowned) {
    if (projectId.startsWith(TUTORIAL_ID_PREFIX)) {
      PgProjectSync._raise({ projectId, kind: "other-account" });
    }

    const key = `${why}:${projectId}`;
    if (PgProjectSync._disowned.has(key)) return;
    PgProjectSync._disowned.add(key);
    reportExpected(`sync ${projectId}: ${DISOWNED_REPORTS[why]}`);
  }

  /** Take the `other-account` notice down: the workspace is this account's */
  static settleOtherAccount(projectId: string) {
    if (PgProjectSync._conflicts.get(projectId)?.kind === "other-account") {
      PgProjectSync._clear(projectId);
    }
  }

  /** The notices were the last account's; another one's pass raises its own */
  static settleOtherAccounts() {
    for (const projectId of [...PgProjectSync._conflicts.keys()]) {
      PgProjectSync.settleOtherAccount(projectId);
    }
  }

  /** Sign-out: the account's state goes, the listeners stay */
  static forgetAccount() {
    PgProjectSync._names.clear();
    PgProjectSync._disowned.clear();
    const had = PgProjectSync._conflicts.size;
    PgProjectSync._conflicts.clear();
    if (had) PgProjectSync._emit();
  }

  private static _gate: Promise<void> = Promise.resolve();
  private static _release: (() => void) | null = null;
  private static _holds = 0;
  private static _signingOut = 0;

  private static readonly _names = new Map<string, string>();
  private static readonly _conflicts = new Map<string, Conflict>();
  private static readonly _conflictListeners = new Set<() => void>();
  private static readonly _acceptListeners = new Set<
    (projectId: string) => void
  >();
  /** Merges and adoptions running or queued, per project -- see `_exclusive` */
  private static readonly _merging = new Map<string, number>();
  /** The last queued merge or adoption per project, while any is outstanding */
  private static readonly _tails = new Map<string, Promise<void>>();
  /** Rewrites of each project's local files -- see `generationOf` */
  private static readonly _generations = new Map<string, number>();
  /** `<case>:<projectId>` already warned of -- see `disown` */
  private static readonly _disowned = new Set<string>();
  /**
   * Projects whose upload a server failure (a 5xx, a 429) has already
   * reported, until one is accepted. The editor tries such an upload again
   * every two minutes, and an outage would otherwise send one event per tab
   * per attempt.
   */
  private static readonly _serverFailing = new Set<string>();

  private static _openGate() {
    PgProjectSync._release?.();
    PgProjectSync._release = null;
    PgProjectSync._gate = Promise.resolve();
  }

  private static _generationOf(projectId: string) {
    return PgProjectSync._generations.get(projectId) ?? 0;
  }

  private static _bump(projectId: string) {
    PgProjectSync._generations.set(
      projectId,
      PgProjectSync._generationOf(projectId) + 1
    );
  }

  /**
   * Put a question up, or replace the one up for the project.
   *
   * The same question again is not announced: reconcile re-raises on every
   * pass. "The same" includes the copies a divergent conflict's files were
   * read from, so the same paths with a side that has moved since replace
   * the files -- an answer pinned to the old ones can only be refused. A
   * limit question is identified by its limit and measure, so two different
   * limits are never taken for the same question.
   *
   * Sends no limit event: it raises the questions no limit check found,
   * reconcile's, and puts back a question after a retry that never reached
   * the server, whose banner was counted when it first went up. A limit a
   * check finds goes through `_raiseFoundBy`.
   *
   * @returns whether the question is new
   */
  private static _raise(conflict: Conflict) {
    const existing = PgProjectSync._conflicts.get(conflict.projectId);
    if (existing && sameQuestion(existing, conflict)) return false;
    PgProjectSync._conflicts.set(conflict.projectId, conflict);
    PgProjectSync._emit();
    return true;
  }

  /**
   * `_raise` for a refusal a check found: the client's own (`by` "client")
   * or a 413 (`by` "server"), the two places a limit is found. A limit's
   * event fires only for a question that is new, so a banner already up
   * sends nothing more while the user keeps editing, and after the banner is
   * up, so an event that fails cannot keep it down.
   */
  private static _raiseFoundBy(by: LimitByParam) {
    return (conflict: Conflict) => {
      if (!PgProjectSync._raise(conflict)) return;
      if (conflict.kind === "too-large" && conflict.limit) {
        trackLimitFoundBy(by)(conflict.limit);
      }
    };
  }

  /** The files a divergent question up for the project named, if any */
  private static _askedPaths(projectId: string) {
    const conflict = PgProjectSync._conflicts.get(projectId);
    return conflict?.kind === "divergent" ? conflict.paths : undefined;
  }

  private static _clear(projectId: string) {
    if (PgProjectSync._conflicts.delete(projectId)) PgProjectSync._emit();
  }

  private static _emit() {
    for (const cb of PgProjectSync._conflictListeners) cb();
  }

  /** Not while a sign-out tears down: the cookie is gone, see `PgSession.isEnding` */
  private static async _ready() {
    return (
      !!PgSession.get() &&
      !PgSession.isEnding &&
      (await PgSyncClient.available())
    );
  }
}

/** Whether two conflicts ask the same question, file contents aside */
const sameQuestion = (a: Conflict, b: Conflict) => {
  if (a.kind === "divergent" && b.kind === "divergent") {
    const key = (c: typeof a) =>
      JSON.stringify([
        c.paths,
        c.files?.map(({ kind, path, localHash, serverHash }) => [
          kind,
          path,
          localHash,
          serverHash,
        ]),
      ]);
    return key(a) === key(b);
  }
  if (a.kind === "too-large" && b.kind === "too-large") {
    return JSON.stringify(a.limit) === JSON.stringify(b.limit);
  }
  return a.kind === b.kind;
};

/** Send the event named for the limit a banner was raised for */
const trackLimitFoundBy = (by: LimitByParam) => (limit: LimitExceeded) => {
  switch (limit.reason) {
    case "path-too-long":
    case "file-too-large":
      persistenceTelemetry.track("sync_file_limit_exceeded", {
        by,
        limit: limit.reason === "path-too-long" ? "path" : "size",
        files: limit.paths.length,
      });
      return;
    case "too-many-files":
      persistenceTelemetry.track("sync_files_count_limit_exceeded", {
        by,
        files: limit.count,
      });
      return;
    case "project-too-large":
      persistenceTelemetry.track("sync_project_limit_exceeded", {
        by,
        kib: Math.ceil(limit.size / 1024),
      });
      return;
    case "too-many-projects":
      // Only the server counts an account's projects
      persistenceTelemetry.track("sync_projects_count_limit_exceeded", {
        by: "server",
        kind: limit.kind,
        projects: limit.count,
      });
      return;
  }
};

/**
 * Whether a local copy's user files are exactly what a mark says this device
 * last agreed with the server, under the name it is called now.
 *
 * Shared by reconcile and adoption, because adoption re-asks the question
 * reconcile decided on and the two must not disagree about the answer.
 */
export const isCleanAgainst = async (
  mark: SyncMark | null,
  localName: string,
  files: Record<string, string>
): Promise<boolean> => {
  // The name this device's copy goes by under the agreement: the server's,
  // or the stand-in sync gave it here
  if (!mark || (mark.localName ?? mark.name) !== localName) return false;
  return sameUserFiles(mark.files, await hashFiles({ files }));
};

/**
 * Whether a stored snapshot can be written to a workspace.
 *
 * An empty file map is not: written, it is the workspace emptied, exactly as
 * a malformed one would be. The server refuses any write that would leave
 * one, but a row written before it did can hold one: a full write before it
 * checked those, or a patch that removed every file before it checked that.
 *
 * Exported because reconcile checks it before the same destructive call, and
 * both halves have to agree on what "usable" means.
 */
export const isUsableSnapshot = (
  snapshot: Snapshot | null | undefined
): snapshot is Snapshot => {
  const files = (snapshot as Snapshot | undefined)?.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) return false;
  const contents = Object.values(files);
  return (
    contents.length > 0 &&
    contents.every((content) => typeof content === "string")
  );
};
