# conversation-clear Specification

## Purpose
**Area:** conversation sync to the account (client-v2 API)

How a signed-in account empties one of its conversations, and how the account
keeps it empty while other devices still hold the cleared messages.

## Requirements

### Requirement: An account empties one of its conversations

`DELETE /api/conversations?threadId=<uuid>` SHALL delete every message of the
caller's conversation with that id and SHALL keep the conversation itself: the
same id, project and title, still listed for its project. It SHALL stamp the
conversation with a new `clearedAt`, an ISO time set by the server, move its
`updatedAt` so a device listing threads sees it changed, and answer 200 with
`{thread}`, the conversation as a read returns it, `clearedAt` included.

It SHALL answer 400 when `threadId` is not a uuid, 401 when no one is signed
in, 403 when the request comes from another origin, 404 when the id names no
conversation of the caller (whether it names another account's or none), 410
with `reason: "deleted"` and the `scope` of the tombstone when the
conversation or its project was deleted, and 503 when sync is disabled. A
refused request SHALL change nothing.

#### Scenario: A cleared conversation reads back empty
- **WHEN** an account clears a conversation that holds messages
- **THEN** the answer is 200 with the conversation's id unchanged and `clearedAt` set
- **AND** a read of that conversation returns no messages and the same `clearedAt`
- **AND** a read of its project, and of the whole account, still lists that one conversation with the same `clearedAt`

#### Scenario: Another account's conversation is not found
- **WHEN** an account clears a conversation id that belongs to another account
- **THEN** the answer is 404 and the other account's messages are untouched

#### Scenario: A deleted conversation is gone
- **WHEN** an account clears a conversation whose project was deleted
- **THEN** the answer is 410 with `reason: "deleted"` and `scope: "project"`

### Requirement: A push cannot bring cleared messages back

A conversation read (`GET ?threadId=`, and each conversation of `GET
?projectId=` and of the account-wide `GET` with neither) SHALL carry `clearedAt`: null for a conversation never cleared,
else the value the last clear set.

`POST /api/conversations` SHALL accept an optional `clearedAt`, null or absent
meaning "this device has seen no clear". When it differs from the
conversation's `clearedAt`, the push SHALL be refused with 409, a body carrying
`reason: "cleared"` and the conversation's current `clearedAt`, and SHALL write
nothing. The comparison SHALL be equality of the server's own value: the
server SHALL NOT compare message times against it, so no device's clock decides
what survives.

A push to a conversation that does not exist yet, or was never cleared, without
`clearedAt` SHALL behave as before. A `clearedAt` SHALL be spelled as the
server answers it, `YYYY-MM-DDTHH:mm:ss.sssZ` (UTC, milliseconds); any other
value, another spelling of a valid time included, SHALL be refused with 400.

Each clear SHALL set a `clearedAt` later than the conversation's previous one,
so two clears never share a value.

#### Scenario: A stale device's push is refused
- **WHEN** a conversation has been cleared
- **AND** a device pushes its old messages with no `clearedAt`, or an earlier one
- **THEN** the answer is 409 `cleared` with the current `clearedAt`
- **AND** a read of the conversation still returns no messages

#### Scenario: A clearedAt in another spelling is refused
- **WHEN** a push carries `clearedAt: "2026-12-11T12:00:00Z"`
- **THEN** the answer is 400 and nothing is written

#### Scenario: A device that saw the clear goes on
- **WHEN** a device pushes new messages with the `clearedAt` the clear returned
- **THEN** the push is written and a read returns only those messages

#### Scenario: A clear and a push do not interleave
- **WHEN** a clear and a push of the same conversation run at once
- **THEN** either the push lands first and the clear empties it, or the clear lands first and the push is refused 409 `cleared`
