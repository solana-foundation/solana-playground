/**
 * Why a Playground build cannot deploy as it is: the build server no longer
 * holds it, or the cluster refuses its sBPF version (SIMD-0500)
 */
export type StaleBuildReason = "not-built" | "refused";

/**
 * A deploy stopped because the program has to be built again first. Its own
 * class, as `NetworkRefusedError` is, so the Flow can tell it from a failed
 * deploy and send the person to Build, where the build is.
 */
export class StaleBuildError extends Error {
  override name = "StaleBuildError";

  constructor(readonly reason: StaleBuildReason, message: string) {
    super(message);
  }
}
