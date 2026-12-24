import { Button } from "@solana/ui/button";

import type { AiOffReason } from "../model/ai-off";
import { Notice } from "./Notice";

/**
 * What each reason says, and the action it leads with: the designers' Spec 08
 * (AI-01) and Spec 04 ("Model unavailable") give the no-key and unreachable
 * titles; the signed-out title is ours, as no spec gives one. The key button follows on every reason; a
 * reason whose first action is the key offers Try again after it.
 */
const REASONS: Record<
  AiOffReason,
  { title: string; text: string; action?: "sign-in" | "retry" }
> = {
  "no-key": {
    title: "The assistant has no model",
    text: "The hosted model is not available. Add your own key to use the assistant.",
  },
  "signed-out": {
    title: "Sign in to use the assistant",
    text: "Sign in with GitHub to use the hosted model, or add a key of your own.",
    action: "sign-in",
  },
  unreachable: {
    title: "Model not answering",
    text: "The assistant can't reach its model. Try again in a minute.",
    action: "retry",
  },
};

/**
 * The line an ask box away from the panel shows before a send, by reason:
 * Home's says what a send will need, so the panel's off row is no surprise.
 * None while the model is only out of reach: the question then waits in the
 * panel's composer, whose off row says so
 */
export const AI_OFF_SEND_HINT: Record<AiOffReason, string | undefined> = {
  "no-key": "Add an API key to ask an AI model",
  "signed-out": "Sign in or add a key to send",
  unreachable: undefined,
};

/** Send's tooltip while the row stands, by reason */
export const AI_OFF_SEND_BLOCKED: Record<AiOffReason, string> = {
  "no-key": "Connect a model to send",
  "signed-out": "Sign in to send",
  unreachable: "Can't reach the model",
};

export interface BaseAiOffRowProps {
  reason: AiOffReason;
  /** A requested prompt waits in the composer */
  promptWaiting: boolean;
  /** Why the last sign-in from the row failed, if it did */
  signInError?: string;
  /** A sign-in is under way, so a second press would only join it */
  signingIn: boolean;
  /** A Try again is under way, so a second press would only join it */
  retrying: boolean;
  onAddKey(): void;
  onSignIn(): void;
  onRetry(): void;
}

/**
 * The composer's top row while no model can answer this user: a title, why,
 * and the ways in. The designers' first-run spec keeps the composer on screen and
 * puts the reason in its top row, so this sits above the composer, never in
 * its place.
 */
export function BaseAiOffRow({
  reason,
  promptWaiting,
  signInError,
  signingIn,
  retrying,
  onAddKey,
  onSignIn,
  onRetry,
}: BaseAiOffRowProps) {
  const { title, text, action } = REASONS[reason];
  // The first action is the one the row leads with (`raised`), the rest
  // follow it (`ghost`)
  const retryButton = (lead: boolean) => (
    <Button
      variant={lead ? "raised" : "ghost"}
      size="sm"
      onClick={onRetry}
      disabled={retrying}
    >
      Try again
    </Button>
  );
  return (
    <Notice
      id="assistant-ai-off"
      tone="info"
      role="status"
      title={title}
      actions={
        <>
          {action === "sign-in" && (
            <Button
              variant="raised"
              size="sm"
              onClick={onSignIn}
              disabled={signingIn}
            >
              Sign in with GitHub
            </Button>
          )}
          {action === "retry" && retryButton(true)}
          <Button
            variant={action === undefined ? "raised" : "ghost"}
            size="sm"
            onClick={onAddKey}
          >
            Add an API key
          </Button>
          {action === undefined && retryButton(false)}
        </>
      }
    >
      {text}
      {promptWaiting && " Your prompt is waiting in the composer."}
      {action === "sign-in" && signInError && (
        <span className="block">{signInError}</span>
      )}
    </Notice>
  );
}
