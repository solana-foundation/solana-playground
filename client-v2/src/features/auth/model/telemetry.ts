import type { NoParams } from "@/shared/lib/telemetry";
import { createTracker } from "@/shared/lib/telemetry";

import type { PopupChannelFailure } from "../lib/popup-channel";

/** Why a sign-in ended without a session */
export type SignInFailure =
  | "request-failed"
  | "popup-blocked"
  | PopupChannelFailure;

type AuthEvents = {
  /** The user asked to sign in with GitHub, before the popup opens. */
  auth_sign_in_started: NoParams;
  /** The popup reported success and the session was re-read. */
  auth_signed_in: NoParams;
  /** The sign-in ended without a session; `reason` says at which step. */
  auth_sign_in_failed: { reason: SignInFailure };
  /** The server accepted the user's sign-out; a failed one tracks nothing. */
  auth_signed_out: NoParams;
  /**
   * A session read found that a session ended without a sign-out; once per tab
   * when that state starts.
   */
  auth_session_expired: NoParams;
  /**
   * A session read got no answer within its time limit. Counted, not reported
   * to Sentry: one is a stalled connection, a rise is a route of ours hanging.
   */
  auth_session_read_timed_out: NoParams;
  /**
   * Sent instead of `auth_signed_out` when the server accepted the deletion;
   * a failed deletion sends nothing.
   */
  auth_account_deleted: NoParams;
};

export const authTelemetry = createTracker<AuthEvents>();
