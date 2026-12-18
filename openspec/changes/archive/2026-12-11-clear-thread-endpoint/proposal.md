# Proposal

## Why

Clear Conversation was asked for by name, and a signed-in user's thread lives
on the account as well as in the browser. The account has no way to empty a
thread: `api/conversations.mjs` answers `GET` and `POST`, and the only removal
is deleting the whole project. Deleting rows alone would not hold either: every
device keeps its own copy and pushes it back, and a push upserts by id, so the
cleared messages would return on the next turn of any device that still has
them ([HOO-1742](https://linear.app/solana-fndn/issue/HOO-1742) Clear-thread endpoint).

## What Changes

- `DELETE /api/conversations?threadId=<uuid>` empties one of the caller's
  threads: its messages are deleted, the thread row stays with the same id, and
  the thread is stamped with a new `clearedAt`.
- A thread read (`GET ?threadId=`, `GET ?projectId=`) carries `clearedAt`.
- `POST /api/conversations` takes an optional `clearedAt`. A push that names a
  different one than the thread holds is refused 409 `cleared` and writes
  nothing, so a device that has not heard of the clear cannot put the
  messages back. A client that sends none is a client that has seen no clear.
- A migration adds `conversations.cleared_at`.
- User-visible consequence: none yet. The panel action that calls this is
  [HOO-1741](https://linear.app/solana-fndn/issue/HOO-1741) Clear a signed-in
  user's thread from the panel. Until it ships no thread is ever cleared, and
  today's clients never meet the new refusal.
- Telemetry: none added, renamed or removed. No slice under `features/` or
  `widgets/` gains UI.

## Capabilities

### New Capabilities

- `conversation-clear`: emptying a synced conversation on the account, and
  keeping it empty against pushes from devices that still hold its messages.

### Modified Capabilities

(none)

## Impact

- `client-v2/api/conversations.mjs`, `client-v2/src/features/persistence/model/conversations.mjs`,
  `client-v2/src/features/persistence/model/deleted.mjs` (the new reason),
  `client-v2/db/migrations/`, `client-v2/db/schema.sql`, `client-v2/api/conversations.test.mjs`.
- Out of scope: the panel action and its confirmation (HOO-1741), signed-out
  clear ([HOO-1739](https://linear.app/solana-fndn/issue/HOO-1739) Clear a local
  thread), and any change to the browser's push code. The account caps are
  unchanged; a clear only lowers the measures.
