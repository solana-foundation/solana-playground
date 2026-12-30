# client-v2-account Specification

## Purpose

What the account row, the account menu's sign-in group and the sign-out
question say in each sign-in state, and where each project in the
navigation says its work lives, as Spec 02 sets them.

## Requirements

### Requirement: The account row says who and where

The account row at the foot of the navigation (`aria-label` "Account,
signed out" or "Account: <login>") SHALL show an avatar or a blank disc, a
name or "Sign in", and one second line:

- signed out: "Saved in this browser";
- while a sign-in runs: the name reads "Signing in…" and the line "Waiting
  for GitHub…", with the row's Cancel;
- after a failed sign-in the person did not cancel: "Couldn't sign in", as
  the prototype draws it, with the reason in full in its `title` and in the
  account menu;
- signed in: the GitHub display name over the @login;
- signed in while the browser reports no network: "Offline · saving here";
- a session that ended without a sign-out: the last account's avatar and name
  stay, over the line "Your session ended", in warning tone (`text-warning-ink`), online or
  offline, until the next sign-in. A sign-in under way, or a failure the
  person did not cancel, says its own line meanwhile.

The wallet is not on the account row; it stays in the menu's wallet group.

#### Scenario: Signed out on a clean browser (manual)

- **WHEN** a person opens Playground signed out
- **THEN** the account row reads "Sign in" over "Saved in this browser", with or without a wallet connected

#### Scenario: A sign-in under way (manual)

- **WHEN** the person presses Sign in with GitHub and the popup is open
- **THEN** the account row reads "Signing in…" over "Waiting for GitHub…" with a Cancel action, and the account menu reads "Waiting for GitHub…" with "Cancel sign-in"

#### Scenario: The row after sign-in (manual)

- **WHEN** account A's sign-in completes
- **THEN** the row shows A's avatar, display name and @login

#### Scenario: A session ended
- **WHEN** a signed-in person's session expires on the server and an upload answers 401
- **THEN** the account row reads the account's name over "Your session ended", with no reload, and the `aria-label` is "Account: <login>, session ended"

#### Scenario: A session ended, offline (manual)
- **WHEN** the browser is offline and the session has ended
- **THEN** the account row still reads "Your session ended"

#### Scenario: Signed in and offline (manual)

- **WHEN** a signed-in person's browser goes offline
- **THEN** the account row's line reads "Offline · saving here", and goes back to the @login when the network returns

### Requirement: Sign-in failures say why

A sign-in that fails SHALL leave the person signed out, and the account
menu SHALL say why with one of: "Allow popups for this site to sign in."
(the popup was blocked), "Sign-in did not finish." (no answer in time, or
the session could not be read after GitHub answered), "Sign-in isn't
available. Your work is saved in this browser." (the server could not start
a sign-in, or the sign-in failed at no known step); the menu's sign-in item then reads "Try again". A cancelled
sign-in ("Sign-in cancelled.") leaves the menu as it was. Offline and signed
out, the menu's sign-in item SHALL be disabled and read "You're offline".
No raw string, such as "Could not start sign-in", reaches the person.

#### Scenario: The server cannot start a sign-in (manual)

- **WHEN** the person presses Sign in with GitHub on a build whose sign-in endpoint fails
- **THEN** the account menu says "Sign-in isn't available. Your work is saved in this browser." over "Try again", and the person stays signed out

#### Scenario: Offline, signed out (manual)

- **WHEN** the network is off and the person opens the account menu signed out
- **THEN** the sign-in item is disabled and reads "You're offline"

### Requirement: Sign-out asks in the menu and says what stayed

Sign out SHALL ask in place, inside the account menu: "Sign out of
Playground?" with the line "Projects saved to your account leave this
browser. Anything not saved stays here.", a destructive Sign out and a
Cancel that holds focus. Cancel SHALL return the menu to its items. On
confirm, the menu stays open while sign-out runs; when projects stay in the
browser afterwards, the menu SHALL say "{n} projects stayed in this browser
because they weren't saved to your account.", for one "1 project stayed in
this browser because it wasn't saved to your account." A
sign-out that fails SHALL leave the person signed in and say so. No
"Sign out of GitHub?" remains.

#### Scenario: Sign-out confirmation (manual)

- **WHEN** the person opens the menu and presses Sign out, then Cancel
- **THEN** "Sign out of Playground?" shows with the consequence line and focus on Cancel, then the menu's items return

#### Scenario: Sign-out with leftovers (manual)

- **WHEN** the person edits a synced project offline and signs out offline
- **THEN** sign-out completes, the menu says 1 project stayed, and the project keeps its edit

### Requirement: The account menu counts how sign-out ended

The session-footer slice SHALL emit `session_sign_out_ended` when the
sign-out question closes, with `outcome` (`ok`, `cancelled`) and, for `ok`,
`items_kept` (a whole number: the projects left in the browser). A question
closed by closing the menu counts as `cancelled`. A failed sign-out emits
nothing; the question stays open. A menu closed while its sign-out runs
emits nothing for the close: the sign-out is counted when it succeeds, and
one that then fails ends the question with no event.

#### Scenario: Cancelling counts once (manual)

- **WHEN** the person presses Sign out, then Cancel
- **THEN** one `session_sign_out_ended` with `outcome: "cancelled"` is sent

### Requirement: Project rows say when a project is not in the account

Signed in, or after a session that ended without a sign-out, with sync available, each project row in the navigation SHALL
show one marker, or none:

- "This browser": this account has no record of syncing the project here,
  so the project is only here;
- "Not synced": the account has the project, but it waits on a conflict
  the person has not answered, or holds work the account has not accepted:
  an upload pending or stopped. Online, a project the editor has just
  flagged is not read again until its upload has had time to land (10 s,
  past the editor's 3 s delay), so a pause in typing does not flash the
  marker; offline it is read at once;
- no marker: the account holds exactly what this browser holds.

Signed out, or where sync is not available, no row shows a marker. The
marker is text, so a screen reader reads it with the row. It gives way to
the row's actions while the row is hovered or focused, as the pin does.

#### Scenario: Markers stay after a session ended (manual)
- **WHEN** a session ends and the person edits a project the account holds
- **THEN** other projects keep their markers, and the edited one shows "Not synced"

#### Scenario: Signed out shows no markers (manual)

- **WHEN** a signed-out person has projects in the browser
- **THEN** no project row shows "This browser" or "Not synced"

#### Scenario: Another account's project on a shared browser (manual)

- **WHEN** account B signs in on a browser holding a project account A synced
- **THEN** that project's row shows "This browser" and it is never uploaded to B

#### Scenario: ACC-26 Signed in, offline (manual)

- **WHEN** signed in, the person goes offline and edits a synced project
- **THEN** the account row reads "Offline · saving here", the project shows "Not synced", and back online the marker clears with no question once the next upload or reconcile lands (an edit, a switch, a refocus, the connection coming back, or the editor's retry)

#### Scenario: A conflict on another project (manual)

- **WHEN** a project has an unanswered sync conflict and the person opens another project
- **THEN** the first project's row shows "Not synced"

### Requirement: A tutorial another account started here is said not to be saved

A tutorial has the same id in every account. Where the browser holds another account's copy of one, the client SHALL NOT upload it to the account signed in, and SHALL say over the workspace, for as long as it holds that copy, that the work is not saved to this account. It SHALL NOT move, change or delete that copy, and SHALL NOT report the refusal to error tracking as an error.

#### Scenario: The second account opens the tutorial

- **WHEN** account B opens a tutorial account A started in this browser
- **THEN** a banner says "Not saved to your account", and nothing of the workspace uploads to B

#### Scenario: The first account comes back

- **WHEN** account A signs in again on the browser
- **THEN** the banner is gone and A's work uploads to A

### Requirement: An upload that did not get through is tried again

The editor SHALL try again an upload of the open project that did not get through (`unsent`): one whose request timed out or lost its connection, one the server answered with a 5xx or 429, or the upload of a merge a 409 started. It SHALL wait 5, 15 and 45 seconds, then every 120 seconds, and SHALL try at once when the connection comes back (`online`) or the tab returns to the front. It SHALL stop when the upload lands, is declined for another reason or fails before any request is sent, when the person opens another project (whose dirty mark reconcile then reads), when the tab goes to the background, and when the effect is disposed. Until the upload lands the project SHALL read "Not synced". A 5xx or 429 SHALL be reported once per project until an upload of it is accepted, not on every try.

#### Scenario: A timed-out upload lands on its own

- **WHEN** the upload after an edit times out
- **THEN** the editor sends it again 5 seconds later (at once if the connection comes back) with no keystroke, and "Not synced" clears once it lands

#### Scenario: An outage is reported once

- **WHEN** the server answers every upload of a project with 503 for ten minutes
- **THEN** the editor keeps trying, and one failure is reported for that project until an upload is accepted

#### Scenario: Leaving the project drops the retry

- **WHEN** an upload is owed and the person opens another project
- **THEN** no retry runs for either project; the one left is uploaded by reconcile through its dirty mark

### Requirement: A session is expired only if nobody signed out

The client SHALL treat a session read that finds nobody (a 401, or JSON with no user) as a session that ended when this browser's last session was not ended by an accepted sign-out, in any tab. An HTML page, a 404 or a not-configured answer SHALL NOT read as an ended session. A 401 from `/api/projects` or `/api/conversations` SHALL prompt a session read and SHALL NOT end the session by itself.

#### Scenario: A sign-out in another tab
- **WHEN** a person signs out in one tab, and another tab then reads the session, which a tab whose session ended does as soon as the remembered user changes
- **THEN** that other tab reads "Sign in" over "Saved in this browser"

#### Scenario: A tab opened after the session ended (manual)
- **WHEN** a person reopens Playground after the session cookie expired, not having signed out
- **THEN** the account row reads the account's name over "Your session ended"

### Requirement: Signing in again keeps the work and the place

After a session ended, the account menu's first sign-in item SHALL read "Sign in again" and start the same sign-in as "Sign in with GitHub"; offline it reads "You're offline" and is disabled, and after a failure it reads "Try again". The session's end SHALL delete, reload and upload nothing. When the same account signs in again, in this tab or another, the open project SHALL stay open, and edits made meanwhile SHALL upload with no question unless another device changed the same project. The session's end SHALL NOT close the assistant's open thread. When another account signs in, the client SHALL stop the assistant's running turn, close its thread, and keep every chat thread of the account whose session ended on the device but out of the new account's upload and out of its assistant panel; that account's threads SHALL upload to it only, the next time it signs in. Otherwise another account's sign-in is an ordinary sign-in.

#### Scenario: Signing in again
- **WHEN** a person edits a project after the session ended and presses "Sign in again"
- **THEN** the row shows the @login, the same project stays open, the edit uploads, and no question is asked

#### Scenario: Another account after a session ended
- **WHEN** account A chats in a project, A's session ends without a sign-out, and account B signs in on the same browser
- **THEN** no request to `/api/conversations` carries A's thread, and the assistant panel no longer shows A's messages

#### Scenario: The first account returns after another signed out (manual)
- **WHEN** account B, having signed in after A's session ended, signs out, and A signs in again
- **THEN** A's conversation is back in the assistant panel on its project and uploads to A

### Requirement: The account menu links the privacy policy

The account menu SHALL hold a "Privacy policy" item, signed in and signed out,
that opens `https://solana.com/privacy-policy` in a new tab. Picking it SHALL
emit `session_account_item_picked` with `item: "privacy-policy"`.

#### Scenario: Opening the privacy policy signed out (manual)
Pinned by `client-v2/src/widgets/session-footer/ui/BaseAccountMenu.test.tsx` and `SessionFooter.test.tsx`, under `yarn test-unit`.
- **WHEN** a signed-out person opens the account menu and picks Privacy policy
- **THEN** `https://solana.com/privacy-policy` opens in a new tab and `session_account_item_picked` with `item: "privacy-policy"` is sent

#### Scenario: The link beside sign-in (manual)
Pinned by `client-v2/src/widgets/session-footer/ui/BaseAccountMenu.test.tsx` and `SessionFooter.test.tsx`, under `yarn test-unit`.
- **WHEN** a signed-out person opens the account menu
- **THEN** Privacy policy is listed in the same menu as Sign in with GitHub
