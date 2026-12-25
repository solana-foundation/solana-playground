import { isStorageLost } from "@/shared/lib/indexeddb-retry";
import { isChunkLoadError } from "@/shared/lib/stale-release";

import { createLogger } from "./logger";
import { recoverFromStaleChunk } from "./stale-chunk";

const log = createLogger("logger:global");

const expected = new WeakSet<object>();

/**
 * The built-in errors a fault in the code throws, never an outcome a command
 * means: a failure of one of these is reported even when it is marked
 */
const FAULTS = [
  TypeError,
  ReferenceError,
  RangeError,
  SyntaxError,
  EvalError,
  URIError,
  WebAssembly.RuntimeError,
  WebAssembly.CompileError,
  WebAssembly.LinkError,
];

const isFault = (error: object) => FAULTS.some((type) => error instanceof type);

/**
 * Marks a failure as an expected outcome, not a bug: the terminal's "Process
 * error" line for an unknown command, a bad option or a declined wallet
 * question, or a stop. If nothing catches it, the global handler leaves a
 * breadcrumb instead of a report. A fault (`TypeError`, a wasm
 * `RuntimeError` and the like) is never marked, so a regression that throws
 * one in a command is still reported; nor is a thrown primitive.
 *
 * Not `markFailureShown` (`shared/lib/report-button-failure`): that one says
 * whether the user saw the failure, for the button toast, and depends on the
 * console being open; this one says whether the failure is a bug.
 */
export const markExpected = (error: unknown) => {
  if (typeof error === "object" && error !== null && !isFault(error)) {
    expected.add(error);
  }
};

/** Only the name: the message can quote the user's program output */
const nameOf = (reason: object) =>
  reason instanceof Error ? reason.name : "a non-Error object";

/**
 * `check(reason)`, or `false` where reading the reason throws (a revoked
 * proxy, a getter that throws): such a reason is neither a lost database nor
 * a chunk failure, and `panic` names it as an object that could not be read.
 * A check that threw here would lose the report.
 */
const checkSafelyWith =
  (check: (reason: unknown) => boolean) => (reason: unknown) => {
    try {
      return check(reason);
    } catch {
      return false;
    }
  };

// Read at the call, not at import: a test that mocks a module may leave one out
const isLostStorage = checkSafelyWith((reason) => isStorageLost(reason));
const isChunkFailure = checkSafelyWith((reason) => isChunkLoadError(reason));

/** The current wording, and the one older Chromium builds still send */
const RESIZE_OBSERVER_LOOP_NOTICES = [
  "ResizeObserver loop completed with undelivered notifications.",
  "ResizeObserver loop limit exceeded",
];

/**
 * The browser's report that a resize was delivered a frame late. Our own code
 * raises none on a load of Home or a project
 * (`e2e/resize-observer-loop.e2e.spec.ts`, which counts it apart from this
 * filter); this stays as a backstop for a dependency, an extension or a later
 * interaction that does. It is harmless, and each one would otherwise reach
 * Sentry, once a DSN is set, as an unhandled panic. Each wording is matched
 * exactly, and a thrown `Error` with the same text carries an `error` and is
 * not matched.
 */
const isResizeObserverLoopNotice = (event: ErrorEvent) =>
  (event.error === null || event.error === undefined) &&
  RESIZE_OBSERVER_LOOP_NOTICES.includes(event.message);

/**
 * Reports a failure that nothing above handles, as the global handler does
 * an unhandled rejection: a chunk failure goes to `recoverFromStaleChunk`,
 * which with a network reloads the page or asks the user to, and offline
 * leaves a breadcrumb; it wins over `markExpected`, as the terminal marks
 * every failed command. A files database gone under the page, or out of room
 * (`isStorageLost`), is dropped: the files backend told the user and reported
 * it where it failed. One marked with `markExpected` is a warning;
 * anything else a panic. For a
 * promise with nowhere to go (the terminal's Enter), which
 * would otherwise reach the browser's console as "Uncaught (in promise)".
 *
 * @param reason what the promise rejected with
 */
export const reportUnhandled = (reason: unknown) => {
  // The files backend told the user and reported the page's one copy when it
  // first refused the database (`shared/lib/storage-lost`)
  if (isLostStorage(reason)) return;
  if (isChunkFailure(reason)) {
    recoverFromStaleChunk(log, { error: reason });
  } else if (
    typeof reason === "object" &&
    reason !== null &&
    expected.has(reason)
  ) {
    log.warn(`Expected failure: ${nameOf(reason)}`);
  } else {
    log.panic(reason, { unhandled: true });
  }
};

/**
 * Sends uncaught errors and unhandled rejections to `panic`, except the
 * ResizeObserver loop notice and a files database gone under the page or out
 * of room (`isStorageLost`, told and reported where it failed), which are
 * dropped, a rejection marked with
 * `markExpected`, which is logged at `warn`, and a chunk failure, which goes
 * to `recoverFromStaleChunk` (with a network a reload or the notice, offline
 * a breadcrumb); returns the uninstaller
 */
export const installGlobalHandlers = () => {
  const onError = (event: ErrorEvent) => {
    if (isResizeObserverLoopNotice(event)) return;
    // A cross-origin script error carries only a message, no `error`
    const error = event.error ?? event.message;
    if (isLostStorage(error)) return;
    if (isChunkFailure(error)) recoverFromStaleChunk(log, { error });
    else log.panic(error, { unhandled: true });
  };
  const onRejection = (event: PromiseRejectionEvent) =>
    reportUnhandled(event.reason);

  globalThis.addEventListener("error", onError);
  globalThis.addEventListener("unhandledrejection", onRejection);
  return () => {
    globalThis.removeEventListener("error", onError);
    globalThis.removeEventListener("unhandledrejection", onRejection);
  };
};
