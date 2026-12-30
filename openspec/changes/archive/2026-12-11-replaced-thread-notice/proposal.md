# Proposal

## Why

When the account deletes a conversation (a tutorial restarted on another
device), the device still holding it finds out on its next upload, forgets it
and opens the account's conversation in its place. Nothing tells the user:
the conversation they were reading is simply gone (HOO-1921, from I2 of the
#39 review). A notice written as a chat item would be uploaded into the
account's thread and shown on the other device, where it is false, so it has
to live outside the synced thread.

## What Changes

- The panel shows a notice above the conversation, "This conversation was
  started again on another device, so this one now shows that conversation.",
  on the device whose conversation was replaced, with a Dismiss button.
- The notice is held in memory only: never a chat item, never written to
  storage, never uploaded.
- Shown once per replacement: it goes on Dismiss, when the user leaves that
  project's conversation, or when the conversation is cleared. A replacement
  found while another project is open waits and shows when the user opens
  that project again in the same tab.
- Telemetry (widgets/assistant): adds `assistant_thread_replaced_shown`
  (no parameters), sent once each time the notice appears. No other event
  changes; no funnel step is touched.

## Capabilities

### New Capabilities

- `assistant-thread-replacement`: what the user is told when sync replaces
  the conversation open, or last open, on a project.

### Modified Capabilities

None.

## Impact

- `client-v2/src/effects/chat-thread/` (`push-thread.ts`, `chat-thread.tsx`):
  records the replacement and raises the notice when the project's thread
  opens.
- `client-v2/src/views/sidebar/assistant/store.ts`: a local flag on
  `PgAssistant`, cleared by `closeThread`, `clear` and dismissal.
- `client-v2/src/widgets/assistant/ui/` (`BaseThread`, `Thread`): the
  notice, drawn with the assistant's `Notice` (the design system's `Alert`).
- Out of scope: the device that restarted the tutorial (it gets no notice,
  its new conversation is the true one); a replacement found by a tab closed
  before the user saw it (nothing on screen to explain); the project-deleted
  case, which `SyncBanner` already asks about; the server API (HOO-1742) and
  clearing a local thread (HOO-1739).
