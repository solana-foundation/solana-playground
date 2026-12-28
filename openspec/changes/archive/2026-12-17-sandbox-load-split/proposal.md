# Proposal

## Why

A run gives the sandbox 15 seconds to report ready, then fails and reports the
failure as an error. Production shows the limit is too short on a slow line and
the report too loud: three events from Edge on Windows in South Africa
([SOLANA-PLAYGROUND-4V](https://solana-fndn.sentry.io/issues/7902470881/),
HOO-3174), while RPC calls in the same seconds returned 200. Each run loads the
sandbox in a new frame, and the first run of a page loads its scripts beside the
app's own lazy chunks: from a fresh page the frame took 15.8 seconds to report
ready, and 1.3 seconds once the page had settled.

The failure also cannot be told apart. A frame still loading and a frame that
loaded and never started both end in the same 15-second error, so a real fault
and a slow network look the same in the terminal and in error tracking.

## What Changes

- A run whose sandbox is still loading after 15 seconds prints a notice that
  the runtime is still loading and keeps waiting, up to 60 seconds. Past that,
  the run fails, says to check the network, and logs the failure as a warning.
- A sandbox script that does not download fails the run at once with the
  script's path, as a network failure.
- A sandbox that loaded and did not report ready, or whose code threw before
  it did, fails the run at once and logs the failure as an error, with the
  sandbox's own error text when it has one.

## Impact

- `client-v2/src/utils/js-runtime/`: `sandbox-frame.ts`, `js-runtime.ts`,
  `protocol.ts`, `sandbox/runtime.html`.
- No new dependency, no change to the sandbox's isolation.
