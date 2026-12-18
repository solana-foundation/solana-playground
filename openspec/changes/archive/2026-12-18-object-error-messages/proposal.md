# Proposal

## Why

Sentry received "Error: [object Object]" with no message that names the code
behind it (HOO-3012: SOLANA-PLAYGROUND-Z, -2Q; 8 events, 7 users). A promise
rejected with a plain object reached the logger, which made an `Error` from
the object's string conversion, `[object Object]`, and kept the object only as
`cause`, which Sentry drops for a value that is not an `Error`.

## What Changes

- The logger describes an object logged or rejected instead of an `Error`: by
  its `code` and `message`, own or inherited, where it has them (a wallet's or an RPC's error
  object), else by its keys, never their values; a built-in by its
  `[object X]` tag; an array by its length; a typed array by its type and
  size, never its bytes.
- A `code`, a `message` and each key are kept to one line, masked by the
  reporter's scrub, then cut to whole words (200 characters, 40 for a key),
  so no part of a secret key that the scrub would have masked survives a cut.
- An object that throws while it is read is named as unreadable; the logger
  never throws while it describes a value.
- No telemetry event is added, renamed or removed.

User-visible consequence: none in the UI. Sentry titles such events by what
the object says instead of "[object Object]".
