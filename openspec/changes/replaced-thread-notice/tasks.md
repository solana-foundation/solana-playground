# Tasks

## 1. Local notice (HOO-1921)

- [x] 1.1 ([plan](plans/1-local-notice.md)) `PgAssistant.replaced` flag with `markReplaced` / `dismissReplaced`, cleared by `closeThread` and `clear`; unit tests in `store.ts` (HOO-1921)
- [x] 1.2 Pending replacements in `push-thread.ts`; `replaceDeleted` records the workspace and raises the flag when showing; the chat effect's `open` raises it for a pending workspace; unit tests (HOO-1921; after 1.1)
- [x] 1.3 `BaseThread` notice with Dismiss, `Thread` wiring and `assistant_thread_replaced_shown`; component tests (HOO-1921; after 1.1)
- [ ] 1.4 e2e: two browsers, B shows the notice, A does not, the account's thread holds no notice item (HOO-1921; after 1.2, 1.3)
