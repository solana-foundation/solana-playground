# assistant-thread-replacement Specification

## Purpose
**Area:** the assistant panel's conversation, when sync replaces it (client-v2 UI)

Says what the user is told when the account has deleted the conversation a
project's panel holds on this device and the panel moves to the account's.

## Requirements

### Requirement: A replaced conversation is named on the device that held it

When an upload of a project's conversation is refused because the account
deleted that conversation while the project lives on, the panel SHALL show,
above the conversation that replaces it, a status callout (`role="status"`)
reading "This conversation was started again on another device, so this one
now shows that conversation." with a button named "Dismiss". The notice SHALL
show on this device only: it SHALL NOT be a chat item, SHALL NOT be written to
this device's storage and SHALL NOT be uploaded, so the account's conversation
never holds it. The device that deleted the conversation SHALL NOT show it.
`assistant_thread_replaced_shown` (no parameters) SHALL be sent each time the
panel draws the notice: once when it appears, and again if the panel is
mounted anew while it stands.

#### Scenario: Two browsers

- **WHEN** browser A restarts a tutorial while browser B has that tutorial's
  conversation open, and B then uploads its conversation
- **THEN** B shows the notice above the account's conversation, A does not,
  and the account's conversation holds no item with the notice's text

#### Scenario: Dismiss

- **WHEN** the notice shows and the user presses "Dismiss"
- **THEN** the notice goes, and `assistant_thread_replaced_shown` was sent once
  while it stood

### Requirement: The notice shows once per replacement

The notice SHALL go when the user dismisses it, when the panel leaves that
project's conversation (another project opens, or sign-out), or when the
conversation is cleared. A replacement found while another project's
conversation is open SHALL be shown when that project's conversation is next
opened in the same tab, and then follows the same rule. A reload SHALL NOT
bring it back.

#### Scenario: Found while away

- **WHEN** the replacement is found as the user switches from project X to
  project Y, and the user later opens X again
- **THEN** Y shows no notice and X shows it once

#### Scenario: Leaving the project

- **WHEN** the notice shows on X over the account's conversation and the user opens Y and then X again
- **THEN** X shows no notice
