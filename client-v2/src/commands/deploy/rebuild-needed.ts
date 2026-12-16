import { TerminalLineError } from "../../utils/terminal/line-error";

/**
 * A deploy stopped before anything was sent, because the program has to be
 * built again: the build server no longer holds the build, or the cluster
 * refuses its sBPF version. The Deploy stage asks for a new build.
 */
export class RebuildNeededError extends TerminalLineError {
  override name = "RebuildNeededError";
}
