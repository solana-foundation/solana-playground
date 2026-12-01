// The only browser module that imports `@sentry/react`: everything else in the app reports through it
import * as Sentry from "@sentry/react";

import type { Level } from "../logger/severity";
import type { LogEntry } from "../logger/types";
import {
  scrubBreadcrumb,
  scrubEvent,
  scrubSamplingContext,
  scrubSpan,
  scrubTransactionWith,
} from "./scrub";
import type { Feedback, Reporter, ReporterConfig } from "./types";

const SEVERITY: Record<Level, Sentry.SeverityLevel> = {
  panic: "fatal",
  error: "error",
  warn: "warning",
  info: "info",
  debug: "debug",
};

/**
 * Sentry's integrations this app leaves out: the logger installs its own
 * global handlers, so every error takes one path; and the console carries the
 * user's own test output, so the logger's trail comes from `trail` instead
 */
const LEFT_OUT = new Set(["GlobalHandlers", "Console"]);

/** Redacts the span name each sampling context carries into an envelope header */
const scrubSamplingContextIntegration = () => ({
  name: "ScrubSamplingContext",
  setup: (client: Sentry.BrowserClient) => {
    client.on("createDsc", scrubSamplingContext);
  },
});

/** Whether this session has reported a withheld transaction: one message says the scrub fails, more only cost quota */
let hasReportedWithheld = false;

/** Sends one message per session when a transaction is dropped because scrubbing it threw; `beforeSend` scrubs it */
const reportWithheldTransaction = (failure: string | undefined) => {
  if (hasReportedWithheld) return;
  hasReportedWithheld = true;
  const scope = new Sentry.Scope();
  scope.setTag("scrub_error", failure ?? "unknown");
  // Fresh scopes: the value the scrub threw on usually sits in the app's, and would withhold this message too
  Sentry.withIsolationScope(new Sentry.Scope(), () =>
    Sentry.getClient()?.captureMessage(
      "Transaction withheld: scrubbing it failed",
      "warning",
      undefined,
      scope
    )
  );
};

const scrubTransaction = scrubTransactionWith(reportWithheldTransaction);

/** What `init` passes `Sentry.init`, and the integration test passes it too */
export const sentryOptions = ({
  dsn,
  release,
  environment,
  tracesSampleRate,
}: ReporterConfig): Sentry.BrowserOptions => ({
  dsn,
  release,
  environment,
  tracesSampleRate,
  // No `sentry-trace` or `baggage` on any request, so the API functions sample at their own rate
  tracePropagationTargets: [],
  // Only a static transaction runs `beforeSendTransaction`, the one hook that can drop it
  traceLifecycle: "static",
  integrations: (defaults) => [
    ...defaults.filter((integration) => !LEFT_OUT.has(integration.name)),
    Sentry.browserTracingIntegration(),
    scrubSamplingContextIntegration(),
  ],
  // Neither the user's program output nor a secret key leaves the page
  beforeBreadcrumb: scrubBreadcrumb,
  beforeSend: scrubEvent,
  beforeSendTransaction: scrubTransaction,
  // Static mode sends INP as a standalone span; only a `withStaticSpan` callback runs on it
  beforeSendSpan: Sentry.withStaticSpan(scrubSpan),
});

const init = (config: ReporterConfig) => {
  Sentry.init(sentryOptions(config));
};

/**
 * Whether the error's stack holds no frame Sentry can parse. Chrome's
 * DOMExceptions (a fetch's TimeoutError, IndexedDB's UnknownError) come with
 * no `stack` or with only their header line; Sentry then attaches frames made
 * at the capture, which are the logger's and the same for every caller, so
 * every such report grouped into one issue titled "withScope"
 */
const lacksOwnFrames = (error: Error) =>
  Sentry.defaultStackParser(error.stack ?? "").length === 0;

/**
 * The same name, message and cause as a plain `Error` with an empty stack:
 * Sentry sends a plain error's name and message as the exception's type and
 * value, and attaches no capture-site frames to it, which would name the
 * reporter as the source
 */
const asFramelessError = (error: Error) => {
  const plain = new Error(error.message, { cause: error.cause });
  plain.name = error.name;
  plain.stack = "";
  return plain;
};

const capture = (entry: LogEntry) =>
  Sentry.withScope((scope) => {
    scope.setLevel(SEVERITY[entry.level]);
    // Sentry titles an exception by its own message, so the tag is what tells slices apart
    scope.setTag("ns", entry.ns);
    if (entry.context) scope.setExtras(entry.context);

    if (entry.error) {
      const { error } = entry;
      const frameless = lacksOwnFrames(error);
      // With no frames to group by, the namespace is what tells causes apart
      if (frameless)
        scope.setFingerprint([entry.ns, error.name, error.message]);
      Sentry.captureException(
        frameless ? asFramelessError(error) : error,
        entry.unhandled
          ? { mechanism: { handled: false, type: "auto.logger.global" } }
          : undefined
      );
    } else {
      const message = entry.message ?? "";
      // A message's frames are the capture's too; its text groups it, so a reported message keeps variable parts in `context`
      scope.setFingerprint([entry.ns, "message", message]);
      Sentry.captureMessage(`[${entry.ns}] ${message}`);
    }
  });

const trail = ({ ns, level, message, error, context }: LogEntry) =>
  Sentry.addBreadcrumb({
    category: ns,
    level: SEVERITY[level],
    message: message ?? (error && `${error.name}: ${error.message}`),
    data: context,
  });

const sendFeedback = async ({ message, name, source, tags }: Feedback) => {
  // `sendFeedback` sets its tags on the current scope, so it runs in a forked one; the promise
  // is boxed because `withScope` keeps a returned promise's scope on the stack until it settles
  const { delivery } = Sentry.withScope(() => ({
    delivery: Sentry.sendFeedback({ message, name, source, tags }),
  }));
  await delivery;
};

export const reporter: Reporter = {
  carried: true,
  init,
  capture,
  trail,
  sendFeedback,
};
