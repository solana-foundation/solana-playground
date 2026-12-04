import { markFailureShown } from "@/shared/lib/report-button-failure";
import { isBusyRefusalError } from "@/utils/busy-refusal";
import { isSignInRefusalError } from "@/utils/sign-in-refusal";

import { isBuildRefusal } from "../state/sign-in-refusal";
import { PgFlow } from "../state/stage";

/**
 * The catch of a Build or Deploy stage's own run. When the run left its stage
 * failed, the stage says so in place (Build's failed surface, Deploy's
 * Callout), so the failure is marked shown and the button's
 * `reportButtonFailure` only logs it: Spec 08's "one cause shows one
 * message". Every run that starts settles its stage (`PgCommandManager`
 * finishes even a pre-check that throws); one that never started, such as a
 * command with no terminal mounted to run it, left nothing on screen, so its
 * toast stays. Either way the failure is rethrown for the button to log.
 *
 * @param stage the stage whose run this is
 * @returns the handler for the run's rejection
 */
export const toldByStage =
  (stage: "build" | "deploy") =>
  (error: unknown): never => {
    markIfToldByStage(stage, error);
    throw error;
  };

/**
 * Mark a failure as shown when its stage already says it failed in place;
 * `toldByStage` without the rethrow, for a run that reports on its own
 *
 * @param stage the stage whose run this is
 * @param error the run's failure
 */
export const markIfToldByStage = (
  stage: "build" | "deploy",
  error: unknown
) => {
  if (PgFlow.state[stage] === "failed") markFailureShown(error);
  // A refusal for sign-in or a busy service leaves Build as it was, and its
  // surface says so. A deploy refused the same way puts its prompt on Build
  // too; any other deploy failure under that prompt is still the deploy's
  // own to tell.
  if (
    isBuildRefusal(PgFlow.state.buildFailure) &&
    (stage === "build" ||
      isSignInRefusalError(error) ||
      isBusyRefusalError(error))
  ) {
    markFailureShown(error);
  }
};
