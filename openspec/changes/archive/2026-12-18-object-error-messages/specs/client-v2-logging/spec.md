# Spec Delta

## MODIFIED Requirements

### Requirement: A thrown value that is not an Error keeps its value

When an entry is logged with a value that is not an `Error`, the logger SHALL
create an `Error` whose `cause` is the original value. Its message SHALL be the
value converted to a string, except for these values, which SHALL be described
instead, as `<namespace> logged <description> instead of an Error`, the
namespace being the entry's, or, for an unhandled entry, `a promise rejected
with <description> and nothing caught it`:

- `null` and `undefined`: the description is the value's name.
- An array: `an array of <n> items` (`an array of 1 item` for one).
- A typed array or a `DataView`: its type and size, `a Uint8Array of <n>
  bytes`, never its bytes.
- Any other object whose string conversion is only its `[object X]` tag: `an
  object`, or `a`/`an` and the tag's type for a built-in (`an Event`), then in
  parentheses its `code` and `message`, own or inherited, where it has a
  message that is not blank (`code 4001: User rejected the request.`), else
  its `code` and its keys, at most eight, never their values (`keys:
  isTrusted`), or `no keys`.
  Each `code`, `message`, key and tag type is put on one line and never cut,
  so the reporter's scrub sees a secret key whole and masks it.
- An object that throws while it is read: `an object that could not be read`.

An object whose string conversion says more than its tag keeps that
conversion as its message. The logger SHALL NOT throw while it describes a
value.

#### Scenario: A string is thrown

- **WHEN** `Logger.error("timeout")` is called with a string as the error
- **THEN** the recorded entry's error is an `Error` with message `timeout`
  and `cause` `"timeout"`

#### Scenario: A null error is logged

- **WHEN** a logger bound to `editor:editor` logs `null` as an error
- **THEN** the recorded entry's error is an `Error` with message
  `editor:editor logged null instead of an Error` and `cause` `null`

#### Scenario: A promise rejects with null and nothing catches it

- **WHEN** the global handler logs an unhandled rejection whose reason is
  `null`
- **THEN** the recorded entry's error is an `Error` with message `a promise
  rejected with null and nothing caught it`

#### Scenario: A promise rejects with a wallet's error object

- **WHEN** the global handler logs an unhandled rejection whose reason is
  `{ code: 4001, message: "User rejected the request." }`
- **THEN** the recorded entry's error is an `Error` with message `a promise
  rejected with an object (code 4001: User rejected the request.) and nothing
  caught it` and that object as its `cause`

#### Scenario: An object with no message is logged

- **WHEN** a logger bound to `wallet:connect` logs `{ isTrusted: true,
  secret: "s3cr3t" }` as an error
- **THEN** the message is `wallet:connect logged an object (keys: isTrusted,
  secret) instead of an Error`, and it does not contain `s3cr3t`

#### Scenario: A key is logged as bytes

- **WHEN** a logger bound to `wallet:connect` logs `new Uint8Array([7, 8, 9])`
  as an error
- **THEN** the message is `wallet:connect logged a Uint8Array of 3 bytes
  instead of an Error`

#### Scenario: A long message is kept whole for the scrub

- **WHEN** an object's `message` holds words on two lines and then an
  88-character hex key, past 200 characters in all
- **THEN** the description holds the whole message on one line, the key
  included, for the reporter's scrub to mask

#### Scenario: An object throws while it is read

- **WHEN** the global handler logs an unhandled rejection whose reason is a
  revoked proxy
- **THEN** the recorded entry's error is an `Error` with message `a promise
  rejected with an object that could not be read and nothing caught it`
