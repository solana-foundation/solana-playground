# Design

## Context

Messages are versioned and upserted by id (`appendMessages` in
`src/features/persistence/model/conversations.mjs`), and every device keeps its
own copy of a thread and pushes it again. A thread row is identity
(`ensureThread`: `on conflict (id) do nothing`); deletion is a tombstone
(`deleted_at`), set by `deleteProject` with the messages erased.

## Goals / Non-Goals

**Goals:** empty a thread on the account; keep it empty against pushes from
devices that have not heard of the clear; give the panel (HOO-1741) a small
contract to build on.

**Non-Goals:** the panel action, the browser's push code, signed-out clear,
an undo.

## Decisions

### A clear stamps a token; a push must carry it

`conversations.cleared_at` (`timestamp(3) with time zone`, null until the
first clear) is set to the server's `now()` by each clear. A push carries the
`clearedAt` it knows; the server refuses one that differs with 409 `cleared`.

Alternatives:
- *Drop pushed messages older than `cleared_at`.* Compares a device's
  `createdAt` with the server's clock. A device whose clock runs behind would
  lose messages typed after the clear, in silence. `mergeThreads` is built so
  no two clocks are ever compared; this keeps that.
- *Tombstone each cleared message id.* Grows a table per clear, and still
  lets through messages the clearing device had not pulled.
- *Give the thread a new id.* The ticket's contract is that the id stays, and
  `PgThreadIndex` maps the workspace to that id.

The token is a time rather than a counter so the panel can say when a thread
was cleared. It is compared for equality only, in SQL
(`cleared_at is not distinct from $n::timestamptz`), at millisecond precision,
which is what the column stores and what JSON carries.

### Refusal, not silent drop

A stale push is refused whole with 409 rather than accepted with its items
dropped. The client must learn of the clear to drop its own copy; a 200 would
tell it the messages are stored and let it keep showing them. Today's
`PgChatSync` reads a 409 without a known reason as `failed`, keeps the thread
and tries again next turn: nothing is lost and nothing returns, which is the
right behaviour for a client that predates the clear.

### Locking

The clear reads the thread row `for update`, then deletes its messages and
stamps it, in one transaction. `ensureThread` already re-reads the thread row
after its insert; that read becomes `for share` and also checks the token. So a
push and a clear of one thread serialise: whichever commits first, the other
sees it. The clear takes no project lock and no account advisory lock: it only
lowers the account's measures, and the lock order (`push`: advisory, project,
thread; `deleteProject`: project, threads; `clear`: thread) has no cycle.

### Answers

Same shapes as the existing ones: 404 for a stranger's or unknown id (no
oracle), 410 `deleted` with `scope` (`project` when the project row is
tombstoned, else `thread`), and the reason string `cleared` spelled once in
`model/deleted.mjs`, next to `deleted`, so the browser imports the same
constant.

### For the panel (HOO-1741)

- Clear: `DELETE /api/conversations?threadId=<id>` (same-origin, signed in).
  On 200, drop the thread's local items, keep the returned `thread.clearedAt`
  with the thread, and send it as `clearedAt` on every later push.
- On a pull, a thread whose `clearedAt` differs from the one kept locally was
  cleared elsewhere: drop the local items, keep the new `clearedAt`, then fold
  in the server's items.
- On a push answered 409 `{reason: "cleared", clearedAt}`: the same as above,
  then push again with that `clearedAt`.
- 404 and 410 mean what they mean for a push today.

## Risks / Trade-offs

- [A device clears, another types offline, then comes back] → its push is
  refused and, under HOO-1741, its local copy dropped: what it typed before
  learning of the clear goes with it. Clear means clear; the panel's
  confirmation says so.
- [Old clients after the first real clear] → their pushes for that thread fail
  until reload; they keep their copy, and `PgChatSync` reports each refused
  push as an unrecognised 409 (not once per reason). Only reachable once
  HOO-1741 ships, which ships the client that handles `cleared`.

## Migration Plan

One additive migration (`alter table conversations add column cleared_at`),
applied with `yarn db-migrate` before the deploy that reads it; the column is
nullable and nothing reads it before this code. Rollback: the old code ignores
the column.
