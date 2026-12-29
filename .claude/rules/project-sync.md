---
paths:
  - "client-v2/src/features/persistence/**"
  - "client-v2/src/effects/**"
  - "client-v2/src/views/sidebar/assistant/**"
  - "client-v2/src/utils/explorer/**"
  - "client-v2/src/components/Editor/Monaco/**"
  - "client-v2/src/utils/program-info.ts"
  - "client-v2/src/globals/program-info.ts"
  - "client-v2/src/utils/tutorial/tutorial.ts"
  - "client-v2/src/globals/tutorial.ts"
  - "client-v2/api/**"
  - "client-v2/db/**"
---

# Sync and persistence gotchas

Invariants of chat persistence and project sync. Claude Code loads this file
when a session reads a file matching the `paths` in the frontmatter.

- **Chat threads share the code's IndexedDB volume**, as files under
  `/.config/chats/<threadId>.json` via `PgFs`, not in `localStorage`, which is
  already near its origin budget with `settings`, `theme` and
  `flow.deploys`. A thread has an id of its own. `/.config/chats/index.json`
  (`PgThreadIndex`) maps the stable workspace id to the thread open on that
  workspace, so a rename keeps the conversation. Anything that acts on a
  workspace's chat (a delete, "keep as new") goes through the index, never by
  workspace id against storage.
- **Chat messages are versioned, not immutable.** Every change to an existing
  item stamps `updatedAt` (`stamp` in `assistant/store.ts`); an item's version
  is `updatedAt ?? createdAt`. `appendMessages` upserts only a newer copy, and
  `mergeThreads` (`model/chat-codec.ts`) keeps the newer copy, or the local
  copy on a tie. `mergeThreads` explains why two devices' clocks never need to
  agree. The open thread takes the server's copy through `PgAssistant.foldIn`,
  never a reload.
- **A thread goes up in batches, measured in bytes.** `batchPush`
  (`model/chat-batch.mjs`) splits a push into bodies under the caps
  `api/conversations.mjs` enforces, from the same constants. The caps on an
  item count characters while the body cap counts bytes, and a thread sent
  whole outgrew it and got a 413 on every push. An item too large for any body
  stays local, is reported once, and keeps the push `failed`, so a sign-out
  never drops it.
- **Project sync depends on a persisted "sync mark"**, one file per project
  per account at `/.config/sync/<userId>/<projectId>.json`
  (`model/sync-mark.ts`): a SHA-256 per file of what the server last accepted,
  the **name** the project was stored under, its `updated_at`, and a `dirty`
  hint. Without the sync mark, a fresh load cannot tell a local copy that is
  behind the account from one holding work that never uploaded. The old code
  resolved that case by always taking the server's copy, which deleted the
  work. `reconcile` (`model/project-restore.ts`) is a 2x2 over those two
  questions; when both copies hold work, `reconcile` merges them and asks the
  user only about lines both changed. The mark is per account because a
  tutorial's id is derived from its name and so is identical across accounts.
- **In-browser migration covers the pre-sync layout, plus one read of the
  first sync client's mark.** `PgWorkspace.migrate` (workspace ids) and
  `PgThreadIndex._migrate` (thread files to `<threadId>.json` + index). A
  sync mark `read` cannot parse is `null` ("never agreed", merged against an
  empty base), yet still keeps its project out of `pushNeverSynced`
  (`PgSyncMark.exists`). One older shape is still read on purpose: the
  whole-snapshot mark the first sync client wrote, which production browsers
  hold. Where the row still stands at its `updatedAt`, reconcile rebuilds it
  per file from the server's copy (`rebaseWholeSnapshotMark` in
  `project-restore.ts`), so unpushed edits push and unpushed deletes stay
  deleted instead of merging against nothing. A future format change that
  ships to users adds its own step; that step does not chain through dropped
  formats.
- **The sync mark holds a hash per file, and those hashes are the merge
  base.** `mark.files` is `path -> sha256` of what the server last accepted
  from this device. `isClean` compares `mark.files` on _user_ files only (the
  three generated workspace files are rewritten on every open); the push
  compares all files to decide what to send. A reconcile that finds both sides
  moved runs a three-way merge (`model/merge.ts`) against `mark.files` and asks
  only about files whose changed lines overlap or touch.
- **Line merges need the base content, kept copy-on-write.**
  `model/sync-base.ts` stores, under `/.config/sync-base/<userId>/`, the agreed
  content of files edited locally since the last accepted push. That content
  is taken from an in-memory shadow of the open workspace at push time, before
  the outstanding-conflict check. The sync-base store is almost always empty.
  A file whose base was never captured (tab crashed before any push) is asked
  about as a whole, never merged on a guess. The sync-base store sits outside
  `/.config/sync/` because `PgSyncMark.projectIds()` treats every file there as
  a mark.
- **Another account's leftover project is never uploaded.** Workspaces
  outlive a sign-out, so `PgSyncMark.belongsToAnotherAccount` (no mark of
  this account's, no claim, another account's mark present) gates `_push`,
  `pushNeverSynced` and `settleDivergence`. A tutorial's id is shared across
  accounts, so a workspace created while signed in is _claimed_
  (`model/sync-claim.ts`, `/.config/sync-claims/<userId>/`, outside
  `/.config/sync/` for the same reason as the bases); without the claim, a
  tutorial started after another account's copy was released never uploads.
  Each goes through `PgProjectSync.disown`, which raises `other-account` for a
  tutorial: the banner says the work is not saved, with no answer to give until
  each account has workspaces of its own (HOO-3294). `settleOtherAccount` takes
  it down once a workspace is made under the id, a push or a reconcile finds
  it this account's, or the signed-in user changes.
  `PgSyncMark.write`/`remove` drop the claim, and `settleLocalDeletes` drops
  a deleted workspace's for every account, signed in or not, so no claim
  outlives its workspace.
- **Projects are stored one row per file** (`project_files`). A `jsonb`
  snapshot was rewritten whole on every save: ~55x the WAL of a row per file
  for a one-file edit. `PUT /api/projects` takes either `files` (whole set;
  create-only without a token) or `changed` + `removed` (patch; token required).
- **The push gate is counted.** `holdPushes`/`releasePushes` nest, so every
  hold must be released exactly once; a single-slot gate let one holder
  release another's and pushes ran mid-merge.
- **`mergeWithServer` and `adopt` run one at a time per project.** A
  per-project queue serialises them: a second concurrent merge read stale
  memory against the first one's new mark and reverted the other device's
  lines.
- **A push whose snapshot predates a merge or adopt is dropped.** A
  per-project generation is bumped by every local rewrite, and `pushCurrent`
  reads its snapshot only after the gate, so an old snapshot cannot overwrite
  merged content.
- **A merge or adopt refreshes open editor buffers before releasing pushes.**
  The refresh goes through the explorer's editor-buffer seam
  (`registerEditorBuffers`), because Monaco reuses an existing model on
  re-open and Monaco's autosave would otherwise write the pre-merge text back.
  Keystrokes typed during the merge are folded in with `merge3`. `_catchUp`
  does it twice, before the re-open and after it: the editor registers its
  buffers only once its lazy chunk and `initLanguages` are done, so under load
  it can mount mid-sync, build its model from memory not yet re-read, and have
  the re-open reuse it -- the pane kept the replaced file (HOO-2119). The
  second pass also sets memory, which the re-open has already read.
  `_catchUp` reads the store before skipping a file it thinks is level, never
  assumes it: a merge awaits its upload, and an adopt its mark, between
  writing the store and catching the buffer up, and a pending autosave fires
  in that window with the old text. Assumed, the store kept that text
  under a mark saying "merged", and the next reconcile uploaded it, reverting
  the other device's lines on the account (HOO-2821). A file sync removed
  is removed again, without a read first: discarding its model flushes the
  pending autosave, and memory still lists the file, so the save writes it
  back, and a failed read cannot tell that copy from no file.
- **`dirty` is a hint, never a decision.** The `dirty` hint only lets
  reconcile skip re-hashing a project; `mark.files` + `name` decide whether
  anything is owed. Code decided on `dirty` twice, and was wrong both times: a
  workspace switch sets `dirty` on every page load (so nothing was ever
  "clean" and every difference became a prompt), and `PgProgramInfo` rewrites
  `program-info.json` with identical content on every load (so every reload
  bumped the row, which the _other_ browser reads as "changed elsewhere"). The
  name is in the mark so a rename, which changes no bytes, still pushes.
- **The three files in `SYNCED_WORKSPACE_FILES` fire no explorer event.**
  `.tutorial.json`, `.workspace/tutorial-storage.json` and
  `.workspace/program-info.json` are written straight to the store by
  `PgTutorial`/`PgProgramInfo`, bypassing `saveFileToState`. As a result, the
  only files the snapshot deliberately carries were the only ones nothing ever
  scheduled an upload for. `PgFs.onDidWriteFile` exists for these three files;
  the sync effect filters `PgFs.onDidWriteFile` with `isSyncedWorkspaceFile`.
- **A file under `/.config` is written with `writeConfigFile`**
  (`utils/explorer/config-file.ts`), never a bare `PgFs.writeFile`.
  lightning-fs saves its folder tree 500 ms after the last write, so a reload
  inside that window loses a file just created: the chat thread, the thread
  index, a sync mark, base or claim, the assistant's tool config, a deploy's
  open-buffer record (HOO-2726).
  `writeConfigFile` flushes the tree when its write creates the file, and only
  then; a rename there goes through `renameConfigFile`, which flushes after it,
  since a rename changes only the tree. A removal goes through
  `removeConfigFile` or `removeConfigDir`, which flush after it: lightning-fs
  deletes the content at once, so a reload before the save leaves a ghost
  that exists, is listed and reads as `undefined`, and a ghost sync mark keeps
  its project out of `pushNeverSynced`. The mock's `__reloadBeforeTreeSave`
  drops what a flush has not saved, puts renamed files back and turns removed
  ones into ghosts. One exception:
  `PgExplorer._saveWorkspaces` writes `/.config/workspaces.json` itself and
  flushes after every write.
- **A thread file is renamed only under an index entry already written.**
  A file under a name no entry points at is adopted by the next load's
  `PgThreadIndex._migrate` as a workspace named after the thread.
  `PgThreadIndex.carry` writes the new workspace's entry, renames, then drops
  the old entry, so a page that dies in between leaves the file with one
  workspace or the other. `_migrate` writes every planned entry, then renames;
  a file whose rename never happened stays under its workspace's name and is
  adopted again under a new id. `_migrate` takes the sync lock when it has
  something to adopt, since two tabs on the first load after the update would
  otherwise plan the same file.
- **A save on unload never lands in Chromium, so the save at creation
  stays.** `effects/fs-flush` saves the tree when the page is hidden, for a
  page then frozen or discarded. A reload or a close is not covered: Chromium
  aborts an IndexedDB transaction still open when the document unloads, so a
  flush started in `pagehide` (or the `hidden` change an unload brings) is
  lost (HOO-2738, measured with a write and an immediate `page.reload()`).
  Other engines are unmeasured. Never drop a flush at creation in favour of
  it.
- **Never do filesystem work per filesystem write.** The dirty flag is written
  at most once per debounce window. Writing the flag per write put a read on
  the same lightning-fs queue as the writes that triggered it and made
  creating a workspace ~5x slower.
- **`reconcile()` runs one pass at a time and coalesces.** The session, the
  explorer's first switch, a refocus and an adoption's re-open all ask for a
  pass; two overlapping passes saw a workspace `importFresh` had made but not
  marked, and renamed the account's row to "X (imported)". A caller arriving
  mid-pass waits, then shares one fresh pass with everyone else who arrived
  meanwhile, never the running pass, whose result may predate the caller's
  question. Nothing inside a pass may await `reconcile`. The effect's
  `refreshing` flag stays as well: the flag drops a switch caused by the
  effect's own pass's re-open, so adopt -> re-open -> reconcile cannot repeat
  in a loop.
- **`push` refuses an empty snapshot, whoever calls it.**
  `replaceWorkspaceFiles` removes the directory before writing the taken copy
  back, another tab can rename or delete it away, and an interrupted import
  or replace can leave a registered workspace with no files in the
  store; a push from that state (the editor's, reconcile's, or a banner's
  `retry`) would upload nothing over whatever the server holds.
- **`replaceWorkspaceFiles` preserves `.workspace/metadata.json`.** Which tabs
  are open is local state the snapshot deliberately excludes, so sync must not
  be what deletes `.workspace/metadata.json`. With no tabs there is no current
  file, so the editor has nothing to re-read and keeps showing the version the
  user just replaced. `_initCurrentWorkspace` also falls back to the default
  open file when the metadata names none, so re-reading a workspace always
  opens a file.
- **Typing folded in by sync has its base kept at fold time.** A merge or an
  adoption folds typing into the files it rewrote (`_catchUp`), before the
  re-open or, for an editor that mounted meanwhile, after it. The sync effect
  then re-takes the shadow from memory, which holds the folded copy and no
  longer hashes to the mark. So `_adopt` and `_mergeWithServer`
  call `PgSyncBase.capture(..., from)` with what they wrote; without that
  capture the folded file had no base and the next exchange asked about the
  whole file. Tests that stub `switchWorkspace` (`captureWrites`) never fire
  the switch event and cannot see the missing base;
  `explorerReopensFromTheStore` in `two-devices.test.ts` does. A base is kept
  by every path that can reach a merge: `push` before sending, the fold by
  `_adopt` and `_mergeWithServer`, and `_mergeWithServer`'s first attempt (for
  an edit a reconcile reaches before any push). Each path captures only
  content that hashes to the mark.
- **A 409 is merged, not retried.** A divergent 409 runs
  `PgProjectSync.mergeWithServer`, which re-reads the server and retries its
  own upload at most three times. What `mergeWithServer` cannot merge is raised
  to `SyncBanner` with the files named, and pushes for that project stop until
  the user answers. A row that reads as 404 is raised as `deleted-elsewhere`
  (`PgProjectSync.read` returns `"gone"`), since both version answers would
  merge against nothing.
- **No write may leave a project with no files.** A row with none reads back
  as `snapshot: null`, which no device can merge with or take, so the server
  refuses an empty `files` up front and a patch that empties the row inside
  the transaction (`saveProject`, rolled back). The patch refusal is a 400
  with `reason: "no-files"` (`NO_FILES_REASON`), never a 409; the browser
  only meets it against a row emptied before the server checked, and answers
  with its whole file set once (`_push`, `whole`).
- **The account cap is the server's alone.** An account syncs at most
  `ACCOUNT_LIMITS` projects and tutorials, counted apart: live rows of the
  kind holding a synced file. `writeProject` counts only for a write that
  makes a project count (a create, or a swap whose `had_files` is false),
  after its writes, under a per-account `pg_advisory_xact_lock` taken in a
  statement of its own so the count's snapshot starts after the wait. Over
  the cap it is a 413 `too-many-projects`, which the client raises as a
  `too-large` `Conflict` with the limit: no mark is written, so the project
  stays local through reconcile and sign-out, and the outstanding question
  stops its pushes until "Try again". The client never counts and the
  explorer never refuses a project for the cap.
- **Conversations have account caps too, and never create a project.**
  `appendMessages` measures the account's live threads, messages and
  `messages.bytes` (a stored generated column) before and after each push,
  under a per-account `pg_advisory_xact_lock` taken first, and rolls back a
  push that grows a measure past `CHAT_LIMITS` (`model/chat-limits.mjs`): a
  413 naming the cap, which `PgChatSync.limit()` holds for the panel's row
  until a push is taken again. A push for a project id with no row of the
  account is a 409 `no-project` and creates nothing (HOO-2882): the sign-in
  dump uploads threads before their projects, so the thread stays owed and
  `PgProjectSync.onDidAccept` pushes it again (`effects/chat-thread`).
- **`/api/projects` still takes the pre-hoodieshq/solana-playground#40 client's body.** A tab open
  across that deploy sends `{snapshot: {files}, baseUpdatedAt, force: false}`
  and drops every status but 409 and 413 silently, so `describeWrite` reads
  `snapshot` as `files`, `force: false` as absent, and answers `force: true`
  with a 409. Both doors can go once no such tab can still be open.
- **Only a visible tab pushes.** Tabs share IndexedDB but hold the _current_
  workspace in memory separately, so a backgrounded tab's snapshot goes stale.
  A tab flushes on `visibilitychange` -> `hidden` (not `beforeunload`, which is
  too late, and not `keepalive`, which caps at ~64 KB against a 1 MiB body
  limit) and reconciles before it may push again.
- **Tabs agree through the store and one Web Lock.** Uploads are built from
  disk (`snapshotOf`), never from a tab's memory, which can be behind another
  tab's write. Reconcile passes, pushes, merges, adopts and banner answers all
  run under `withSyncLock` (`model/sync-lock.ts`), one lock per origin. The
  lock is held per tab, not per call, so a holder that reaches another locked
  path (a push that 409s and merges, a reconcile that adopts) never waits for
  itself. Take the lock before the per-project queue, never inside the queue.
  Each pass starts with `reloadCurrentFromDisk` (`model/tab-reload.ts`), and
  `effects/tab-sync` announces writes to the other tabs over
  `BroadcastChannel`.
- **Sync never drops a program keypair the account lacks.** Wherever the
  account's `program-info.json` replaces the local one (adopt, and `planMerge`'s
  generated-file rule), `keepLocalKeypair` (`model/merge.ts`) carries a local
  `kp` into an account copy whose `kp` is null or absent. The mark keeps the
  _server's_ hash, so the keypair reads as a local change and the next push
  uploads it. If both sides have a `kp`, the account's still wins.
- **A session that ended keeps its marks, and nothing else.** A session read that
  finds nobody, with no accepted sign-out, sets `PgSession.expiredUser`. `PgSyncMark`
  falls back to that id, so `markDirty` still flags an edit made meanwhile: without
  the flag, reconcile's cheap path skips the project on the next sign-in and the edit
  waits for the next edit. `get()` stays `undefined`, so `_ready` keeps pushes and
  reconcile off; `PgSyncBase` and `PgSyncClaim` read the signed-in id only, and
  `settleLocalDeletes` stands down: a delete made meanwhile cannot reach the account,
  so the project comes back on the next sign-in with its mark and chat. The chat effect leaves the thread open: closing it would cut a running turn.
- **Chat threads have an owner on the device, and another account's are
  fenced.** `/.config/chats-owner.json` (`model/thread-fence.ts`) names the
  account whose threads `/.config/chats` holds. A sign-in by anyone else first
  stops the turn and closes the open thread, then `PgThreadFence.settle` moves
  every thread and its workspace into `/.config/chats-fenced/<userId>/` and
  empties the index, before the dump (HOO-2757: an ended session's threads
  uploaded into the next account). Out of the folder, because `threadIds`,
  `pushAll` and the index migration all read it. `push` refuses a thread a
  fence names, since a lagging tab can write it back; the next `settle` fences
  it again. `PgThreadIndex._adoptable` skips such a file too (`readFencedIds`), and
  adopts nothing while the records cannot be read: adopted under a fresh id, no
  fence would know it and the next sign-in would upload it. The fenced account's next sign-in puts its threads back, merged
  into a thread that took the workspace meanwhile. The owner is cleared by a whole hand-over
  (`forget`'s wholesale branch), and by a `settle` that emptied the folder but
  could not write the new owner, so no name stays over nobody's threads. `push` uploads only when
  the owner is the signed-in account (`claimUnowned` records it over a folder
  nobody owns, which retries a failed owner write), and holds the sync lock
  from that check to its last POST, so another tab's `settle` cannot fence
  the thread in between. A sign-in whose `settle` fails or throws skips the
  chat adoption and dump. Adoption asks for the account's threads in one
  request, and the dump is skipped when that list could not be read: uploaded
  first, a thread minted here becomes a second conversation on its project. The chat effect opens no thread for a signed-in
  account until this tab's `settle` for it has succeeded (`isSettledFor`):
  from the sign-in or the page load until the settle finishes, and after one
  that failed or threw, retrying on the next switch, since a thread opened or
  minted meanwhile would be fenced as the old owner's. A tab runs one
  `settle` at a time. Every doubt about the owner, a record or the index
  fails closed: the fence reads the index with `reloadOrFail`, never `all`,
  which reads a failure as an empty map. A record whose bytes do not parse
  is rebuilt from the thread files in its folder, without their workspaces.
  Never drop the owner gate from `push` as redundant with `settle`: it is
  what holds when `settle` could not write.
- **Persistence failures are reported, not swallowed.** `chat-storage`,
  `chat-sync`, `project-sync` and `project-restore` all catch, because a lost
  write must not take the panel down. Every failure still goes through
  `model/diagnostics.ts`, which logs each one under `persistence:diagnostics`
  with `report: true`, so the failure reaches Sentry once a DSN is configured.
  Four exceptions are recorded and warned of, never reported: another
  account's leftover left alone (`reportExpected`); a sync
  route's 401 (`reportRefused`), since `PgSession.fetchAuthed` has the session
  read again outside a sign-out or a deletion, and either the account row says it ended or, when a route goes on
  refusing a user the read still finds, that is reported once -- except the thread
  reads an account deletion waits on (`_syncedThread`), which report a 401
  because it keeps a conversation on the device; a request that
  did not come back (`transportCause`: a dropped connection, Safari's "Load
  failed" or Chrome's "Failed to fetch", or our own time limit, a
  `TimeoutError`, or an `AbortError` once that limit has fired, which
  `timeoutErrorOf` turns back into one), which is also counted (`sync_request_dropped`, by `cause`)
  and asked again by the next push, pull or reconcile -- the editor's own
  upload is retried on a timer too (`effects/project-sync`); and an IndexedDB open that did not
  answer in time (`isOpenTimeout`), which the store keeps and its next request
  takes. Where the browser blocks site data (`isSiteDataBlocked`, HOO-3243)
  no IndexedDB open or Web Lock is attempted: the open is refused at once
  (`isOpenRefused`), the files are kept in memory for the page, the wallet
  reads as unavailable, and each is only warned of, neither recorded nor
  reported, since it is a browser setting. The Home start's watchdog (`useStartView`) warns the same way of a
  start held by a files-database open the browser has not answered
  (`isFilesOpenPending`), unless the files lock may be held by another tab.
  A timeout's warning is named by what timed out: the bare DOMException
  says only "signal timed out" (SOLANA-PLAYGROUND-3K). In the browser
  console, `__pgSyncDiagnostics.failures()` lists them. A
  missing file is not a failure and is deliberately silent.
- **On a full disk or quota the files move to memory** (`isStorageFull`,
  HOO-3109), until a reload. The files backend names the failure
  `DatabaseFullError`, shows the storage-lost notice and reports one warning
  per page; the logger reports no other copy, and the wallet store only warns:
  it is the visitor's machine. Memory starts from a whole copy of the database
  when it can still be read, empty when no request on it had succeeded. Never
  read through to the disk from there: another tab goes on changing it, and a
  mark from one tab beside files from the other reads as a file deleted here,
  which the next push would delete from the account.
