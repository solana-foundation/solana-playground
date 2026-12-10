# Tasks

## 1. Clear a thread on the account (HOO-1742)

- [ ] 1.1 ([plan](plans/1-clear-thread.md)) Migration adds `conversations.cleared_at`; `db/schema.sql` regenerated with `yarn db-dump` (or by hand to the same `pg_dump` shape when no local Docker); verified by `yarn db-migrate` on CI's Postgres in `yarn test-api`. HOO-1742.
- [ ] 1.2 Model: `clearThread(userId, threadId)`, `ThreadCleared`, the `CLEARED_REASON` constant, `clearedAt` in thread reads, and the token check in `ensureThread`; verified by DB-backed cases in `api/conversations.test.mjs`. Depends on 1.1. HOO-1742.
- [ ] 1.3 Route: `DELETE` branch, `clearedAt` validated on `POST`, `describeFailure` maps `ThreadCleared` to 409; verified by `yarn test-api` cases for every answer in the spec. Depends on 1.2. HOO-1742.
