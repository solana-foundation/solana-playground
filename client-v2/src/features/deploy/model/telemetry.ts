import type { DeployPath } from "@/entities/deploy-run";
import type { NoParams } from "@/shared/lib/telemetry";
import { createTracker } from "@/shared/lib/telemetry";

import type { RefusedTier } from "./tiers.mjs";

/** The network a deploy went to, as `PgConnection.cluster` names it */
export type DeployCluster = "mainnet" | "devnet" | "testnet" | "localnet";

/** The step a deploy stopped at; `checks` is before anything was sent, `quota` is the Kora quota refusing it */
export type DeployFailedStep =
  | "checks"
  | "quota"
  | "funding"
  | "buffer"
  | "write"
  | "deploy";

type DeployEvents = {
  /**
   * A deploy started from the Deploy stage; `redeploy` when the program is
   * already on the cluster, `path` says who pays for it.
   */
  deploy_started: {
    cluster: DeployCluster;
    redeploy: boolean;
    path: DeployPath;
  };
  /** A deploy started from the stage finished on `cluster`, paid by `path`. */
  deploy_succeeded: {
    cluster: DeployCluster;
    redeploy: boolean;
    path: DeployPath;
  };
  /**
   * A deploy started from the stage stopped with an error at `step`, paid by
   * `path`. A deploy refused before its path is known sends none, as it sends
   * no `deploy_started`.
   */
  deploy_failed: {
    cluster: DeployCluster;
    step: DeployFailedStep;
    path: DeployPath;
  };
  /**
   * The user picked a path in the stage's "Change" menu; `redeploy` when the
   * program is already on the cluster.
   */
  deploy_path_picked: { path: DeployPath; redeploy: boolean };
  /**
   * The quota route refused a Kora deploy before any request to the deployer:
   * `signed_out` when there was no session, `over_allowance` when the rent
   * is above the tier's allowance. `tier` is `unknown` when the route named
   * none (signed out). No amount or address is sent.
   */
  deploy_quota_refused: {
    reason: "signed_out" | "over_allowance";
    tier: RefusedTier;
  };
  /**
   * The stage's warning that a Kora program closes soon showed, once per
   * program and session.
   */
  deploy_closing_warned: NoParams;
  /**
   * The "Not enough SOL" card showed; `reason` says why the wallet could not
   * be funded. No balance or address is sent.
   */
  deploy_sol_needed_shown: {
    cluster: DeployCluster;
    reason: "signed_out" | "no_faucet" | "airdrop_off" | "airdrop_failed";
  };
  /** The keypair backup line showed under a deploy result. */
  deploy_backup_shown: NoParams;
  /** "Save keypair" on the backup line downloaded the wallet's keypair. */
  deploy_backup_saved: NoParams;
  /** "Not now" hid the backup line for this wallet. */
  deploy_backup_dismissed: NoParams;
};

export const deployTelemetry = createTracker<DeployEvents>();
