// Its own module, with a type import only: the console status and the Build
// surface read it, and their tests load them without the flow's runtime
import { busyWaitLeft } from "@/shared/lib/busy-wait";

import type { BuildFailure } from "./stage";

/**
 * Whether a build was refused because nobody is signed in (HOO-2422): not a
 * failed build, so the stage, the status bar and the surface each read it
 * through this one check.
 *
 * @param failure the last build's failure
 */
export const isSignInRefusal = (
  failure: BuildFailure | null | undefined
): failure is Extract<BuildFailure, { kind: "signed-out" }> =>
  failure?.kind === "signed-out";

/**
 * Whether a build was refused because the service is busy (HOO-2907): the
 * user is past a build limit, or the build server's queue is full. Not a
 * failed build either, and the failure holds the wait the server asked for.
 *
 * @param failure the last build's failure
 */
export const isBusyRefusal = (
  failure: BuildFailure | null | undefined
): failure is Extract<BuildFailure, { kind: "busy" }> =>
  failure?.kind === "busy";

/**
 * Whether a deploy found the build unusable (HOO-3097): the build server no
 * longer holds it, or the cluster refuses its sBPF version. Build asks for a
 * new build until one succeeds.
 *
 * @param failure the last build's failure
 */
export const isStaleBuild = (
  failure: BuildFailure | null | undefined
): failure is Extract<BuildFailure, { kind: "stale" }> =>
  failure?.kind === "stale";

/**
 * Whether a build was refused before it ran, for sign-in or because the
 * service is busy: the stage goes back to where it was and the surface says
 * what to do. The one check for what is not a failed build.
 *
 * @param failure the last build's failure
 */
export const isBuildRefusal = (
  failure: BuildFailure | null | undefined
): failure is Extract<BuildFailure, { kind: "signed-out" | "busy" }> =>
  isSignInRefusal(failure) || isBusyRefusal(failure);

/**
 * Whole seconds left of a busy refusal's wait, `elapsedMs` after it was
 * answered; 0 once a build may be tried again. The Build surface and the
 * console strip both count with it, from `refusedAt`, so neither restarts the
 * wait when it mounts again.
 *
 * @param failure the busy refusal
 * @param elapsedMs how long ago it was answered
 */
export const busySecondsLeft = (
  failure: Extract<BuildFailure, { kind: "busy" }>,
  elapsedMs: number
) => busyWaitLeft(failure.retryAfterSeconds, elapsedMs);
