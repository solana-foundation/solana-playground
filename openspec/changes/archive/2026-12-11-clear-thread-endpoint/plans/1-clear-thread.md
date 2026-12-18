# Plan: clear a thread on the account (tasks 1.1–1.3, HOO-1742)

Mode: inline. TDD: each step's test is written first and seen failing (on CI's
Postgres when no local database is up).

1. **Migration (1.1).** `db/migrations/<ts>_conversations_cleared_at.sql`:
   `alter table conversations add column cleared_at timestamp(3) with time zone`
   (down: drop it). Add the column to `db/schema.sql` in `pg_dump` order, and
   the migration's version to its `schema_migrations` insert.
2. **Model tests (1.2), `model/conversations.test.mjs`, "a cleared thread":**
   empties and keeps the thread (same id, `items: []`, listed for its project,
   `clearedAt` set); a push without or with an older `clearedAt` is
   `ThreadCleared` and writes nothing; a push with the current one is written;
   a never-cleared thread refuses a push that names a `clearedAt`; a stranger's
   or unknown id is `NotYours`; a deleted project or thread is `ThreadDeleted`
   with its scope.
3. **Model (1.2).** `CLEARED_REASON` in `model/deleted.mjs`; `ThreadCleared`
   (carries `clearedAt`); `clearedAt` in `THREAD_COLUMNS`; `ensureThread` reads
   the row `for share` and compares `cleared_at is not distinct from
   $n::timestamptz`; `clearThread`: one transaction, row `for update`, scope of
   a tombstone from the project row, `delete from messages`, stamp
   `cleared_at = now(), updated_at = now()`, return the thread. Export through
   `persistence/server.mjs`.
4. **Route tests (1.3), `api/conversations.test.mjs`:** `describeFailure` maps
   `ThreadCleared` to 409 `cleared` with `clearedAt`; `isClearedAt` accepts
   null, absent and an ISO time, refuses anything else; the
   unsupported-method case moves to `PATCH`.
5. **Route (1.3).** `DELETE ?threadId=` → `clearThread`; `POST` validates and
   passes `clearedAt`.
6. **Verify:** `yarn run check` locally (DB cases skip without a database), the
   DB cases on CI's `test-api` job; `openspec validate --strict`.
