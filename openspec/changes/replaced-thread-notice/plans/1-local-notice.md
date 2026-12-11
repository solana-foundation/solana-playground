# Plan: local notice for a replaced conversation (tasks 1.1-1.4)

Goal: the device whose conversation the account deleted names the replacement
once, from memory only. Design: `../design.md`.

1. **Store flag (1.1).** Red: in `store.ts`'s in-source tests, `replaced` is
   false by default; `markReplaced()` sets it and notifies listeners;
   `dismissReplaced()`, `closeThread()` (with a thread open) and `clear()`
   reset it; `repointThread` keeps it; nothing about it reaches storage.
   Green: `_replaced` field, getter, two methods, two resets.
2. **Pending set (1.2).** Red, in `chat-thread.test.ts`: a `thread-deleted`
   push of the open thread leaves `PgAssistant.replaced` true on the
   reopened thread; one for a workspace not open leaves it false, and opening
   that workspace later raises it once (a second open does not). Green:
   module-level `Set` plus `takeReplaced(workspaceId)` in `push-thread.ts`,
   `replaceDeleted` adds and, when showing, takes it and marks before
   `openThread`; `open` in `chat-thread.tsx` takes it after `closeThread`.
3. **Panel (1.3).** Red, in `BaseThread.test.tsx`: `replaced` renders a
   status callout with the text and a "Dismiss" button that calls
   `onDismissReplaced`; in `Thread.test.tsx`, the event is sent once when the
   flag turns on. Green: `BaseThread` props, `Thread` wiring, the event in
   `widgets/assistant/model/telemetry.ts`.
4. **e2e (1.4).** Two browser contexts on one account; A restarts the
   tutorial, B flushes (hide), B shows the notice, A does not, and the
   account's thread (`GET /api/conversations`) holds no item with its text.

Gate: `yarn run check` plus the new e2e spec (CI runs the rest).
