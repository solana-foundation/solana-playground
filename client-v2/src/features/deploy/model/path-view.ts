// @vitest-environment node -- web3's public keys reject jsdom's Uint8Array
import { PublicKey } from "@solana/web3.js";

import { isDevnet } from "@/entities/cluster";

import type { DeployPath, DeployPathInput } from "./path";
import { deployPathFor, deployPathPicks } from "./path";
import { deployTelemetry } from "./telemetry";

/**
 * What the Deploy stage draws of the path while the Kora path is offered
 * (flag on, devnet): the path now, whether the program exists, which way its
 * upgrade authority rules out, and whether the user is signed in.
 */
export interface DeployPathView {
  path: DeployPath;
  /** The program is on the cluster, so the menu says "Upgrade" */
  redeploy: boolean;
  /** The path an existing program's upgrade authority rules out */
  locked: DeployPath | undefined;
  isSignedIn: boolean;
}

/**
 * The stage's view of the path, from the same inputs as `deployPathFor`, and
 * `undefined` where the Kora path is not offered: flag off, another network,
 * or a closed program (the deploy refuses that with its own sentence).
 * A pick the authority contradicts is ignored here; the deploy refuses it.
 */
export const getDeployPathView = (
  input: DeployPathInput
): DeployPathView | undefined => {
  if (!input.isFlagOn || !isDevnet(input.cluster)) return undefined;
  if (input.state.kind === "closed") return undefined;

  const redeploy = input.state.kind === "deployed";
  const isKora =
    input.state.kind === "deployed" &&
    input.state.authority?.equals(input.payer) === true;
  let locked: DeployPath | undefined;
  if (redeploy) locked = isKora ? "own_sol" : "kora";

  let answer = deployPathFor(input);
  if (answer.kind === "refused") {
    answer = deployPathFor({
      isFlagOn: input.isFlagOn,
      cluster: input.cluster,
      isSignedIn: input.isSignedIn,
      state: input.state,
      payer: input.payer,
      pick: undefined,
    });
  }
  if (answer.kind === "refused") return undefined;
  return {
    path: answer.path,
    redeploy,
    locked,
    isSignedIn: input.isSignedIn,
  };
};

/**
 * The user picked `path` under "Change": keep it for the project's next
 * deploy and send `deploy_path_picked`. Nothing deploys.
 */
export const pickDeployPathFor =
  (workspace: string) => (path: DeployPath, redeploy: boolean) => {
    deployPathPicks.set(workspace, path);
    deployTelemetry.track("deploy_path_picked", { path, redeploy });
  };

if (import.meta.vitest) {
  const { describe, it, expect } = import.meta.vitest;

  const PAYER = new PublicKey("4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi");
  const WALLET = new PublicKey("GgBaCs3NCBuZN12kCJgAW63ydqohFkHEdfdEXBPzLHq");

  const inputFor = (
    state: DeployPathInput["state"],
    pick: DeployPath | undefined
  ): DeployPathInput => ({
    isFlagOn: true,
    cluster: "devnet",
    isSignedIn: true,
    state,
    payer: PAYER,
    pick,
  });
  const absent = { kind: "absent" } as const;
  const authoredBy = (authority: PublicKey): DeployPathInput["state"] => ({
    kind: "deployed",
    authority,
    programDataLen: 10,
  });

  describe("features/deploy/model/path-view", () => {
    it("offers nothing with the flag off or off devnet", () => {
      const off = inputFor(absent, undefined);
      expect(
        getDeployPathView({
          isFlagOn: false,
          cluster: off.cluster,
          isSignedIn: true,
          state: off.state,
          payer: PAYER,
          pick: undefined,
        })
      ).toBeUndefined();
      expect(
        getDeployPathView({
          isFlagOn: true,
          cluster: "testnet",
          isSignedIn: true,
          state: off.state,
          payer: PAYER,
          pick: undefined,
        })
      ).toBeUndefined();
    });

    it("offers nothing for a closed program", () => {
      expect(
        getDeployPathView(inputFor({ kind: "closed" }, undefined))
      ).toBeUndefined();
    });

    it("follows the pick for a new program and locks nothing", () => {
      expect(getDeployPathView(inputFor(absent, "own_sol"))).toEqual({
        path: "own_sol",
        redeploy: false,
        locked: undefined,
        isSignedIn: true,
      });
    });

    it("locks own SOL for a Kora program and keeps Kora, whatever the pick", () => {
      expect(getDeployPathView(inputFor(authoredBy(PAYER), "own_sol"))).toEqual(
        {
          path: "kora",
          redeploy: true,
          locked: "own_sol",
          isSignedIn: true,
        }
      );
    });

    it("locks Kora for a program the wallet holds", () => {
      expect(
        getDeployPathView(inputFor(authoredBy(WALLET), undefined))
      ).toEqual({
        path: "own_sol",
        redeploy: true,
        locked: "kora",
        isSignedIn: true,
      });
    });
  });
}
