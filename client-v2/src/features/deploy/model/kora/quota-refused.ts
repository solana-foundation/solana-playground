import { TerminalLineError } from "@/utils/terminal/line-error";

export const SIGNED_OUT_SENTENCE =
  "Sign in with GitHub to deploy free with Kora.";

export const OVER_ALLOWANCE_SENTENCE =
  "This deploy is larger than your free allowance. Deploy with your own SOL instead.";

/** The tier the route names, or `unknown` for a refusal that names none */
type QuotaTier = "newcomer" | "established" | "unknown";

/**
 * The quota route refused a Kora deploy, before any request reached the
 * deployer. `message` is the sentence the deploy ends with, printed as a line
 * of its own. A module of its own: the stage tells this refusal apart without
 * loading the flow.
 */
export class KoraQuotaRefusedError extends TerminalLineError {
  override name = "KoraQuotaRefusedError";

  constructor(
    readonly reason: "signed_out" | "over_allowance",
    readonly tier: QuotaTier
  ) {
    super(
      reason === "signed_out" ? SIGNED_OUT_SENTENCE : OVER_ALLOWANCE_SENTENCE
    );
  }
}
