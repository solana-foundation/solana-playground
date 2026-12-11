# Design

## Context

`pushThread` (`effects/chat-thread/push-thread.ts`) learns of a deleted
conversation from the upload's `thread-deleted` outcome and calls
`replaceDeleted`, which forgets the workspace's thread and, when the panel
still shows it, reopens the workspace on a fresh thread that adopts the
account's (`openThread` -> `repointThread`). Uploads happen at the end of a
turn and on a flush: the tab hiding, or a workspace switch flushing the
outgoing thread. In that last case the panel is already on another project,
so the replacement is found while the user is away from it.

`PgAssistant` (`views/sidebar/assistant/store.ts`) already holds panel state
that is never stored with the thread (`unsaved`, `limitReached`), and
`BaseThread` draws `unsaved` as a `Callout` above the items.

## Goals / Non-Goals

**Goals:** a notice that exists only in this tab's memory; survives the
adoption that follows (`repointThread` keeps panel state); is shown once.

**Non-Goals:** persistence across reloads; a notice on other tabs of the same
browser (only the tab that uploaded sees the refusal).

## Decisions

- **Two pieces of state.** `PgAssistant` holds one flag for the open
  conversation (`replaced`), cleared by `closeThread`, `clear` and
  `dismissReplaced`; it knows nothing of workspaces. The pending set of
  workspace ids lives in `push-thread.ts`, beside `replaceDeleted`, which
  knows the workspace; the chat effect's `open` takes from it when it opens a
  workspace's thread and raises the flag. Alternative: a workspace-keyed map
  on `PgAssistant` -- rejected, the store would have to learn which workspace
  is open, which the effect owns.
- **Raised before the reopen.** `replaceDeleted` raises the flag after its
  `closeThread` and before `openThread`, so the notice is on screen while the
  account's copy loads; `loadThread` and `repointThread` do not clear it.
- **Not a chat item.** An item would be versioned, written by `_persist` and
  uploaded by the next push: the false notice on device A the ticket warns
  about.
- **Telemetry in the panel.** `Thread` sends `assistant_thread_replaced_shown`
  when the flag turns on while it is mounted, or mounts with it on; the effect
  layer has no tracker of its own.
- **Wording** does not say "tutorial": the same tombstone can come from any
  delete of a live project's conversation.

## Risks / Trade-offs

- [The tab closes between the refusal and the user looking] -> nothing shows
  after reload; acceptable, the conversation on screen is already the
  account's and reads as current.
- [HOO-1739 adds a clear that bypasses `clear`] -> its session was told to
  clear the flag too (`dismissReplaced`).
