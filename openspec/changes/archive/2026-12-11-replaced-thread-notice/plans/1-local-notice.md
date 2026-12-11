# Plan: local notice for a replaced conversation (tasks 1.1-1.4)

Goal: the device whose conversation the account deleted names the replacement
once, from memory only. Design: `../design.md`.

1. **Store flag (1.1).** Red: in `store.ts`'s in-source tests, `replaced` is
   false by default; `markReplaced()` sets it and notifies listeners;
   `dismissReplaced()`, `closeThread()` (with or without a thread open) and
   `clear()`
   reset it; `repointThread` keeps it; nothing about it reaches storage.
   Green: `_replaced` field, getter, two methods, two resets.
2. **Pending set (1.2).** Red, in `chat-thread.test.ts`: a `thread-deleted`
   push of the open thread marks the notice between the close and the
   reopen; one found while another project is open (asked again after
   `forget`, which waits on the sync lock) leaves the workspace pending, and
   opening it later raises the notice once; a user back on the dead thread
   by then gets it at once; nothing when the panel is on another thread of
   the project or the thread could not be forgotten; an account change drops
   what is pending. Green: module-level `Set` with `takeReplaced` and
   `forgetReplacements` in `push-thread.ts`; `open` in `chat-thread.tsx`
   takes it once the thread is open and still current.
3. **Panel (1.3).** Red, in `BaseThread.test.tsx`: a `replaced` prop
   (`{ onDismiss }`) renders a status callout with the text and a "Dismiss"
   button; in `Thread.test.tsx`, the event is sent when the notice appears and
   Dismiss clears the flag. Green: `BaseThread` prop, `Thread` wiring, the
   event in `widgets/assistant/model/telemetry.ts`.
4. **e2e (1.4).** Two browser contexts on one account; A restarts the
   tutorial, B flushes (hide), B shows the notice, A does not, and the
   account's thread (`GET /api/conversations`) holds no item with its text.

Gate: `yarn run check` plus the new e2e spec (CI runs the rest).
