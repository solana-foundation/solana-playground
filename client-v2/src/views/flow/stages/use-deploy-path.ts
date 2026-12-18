import { PublicKey } from "@solana/web3.js";
import { useEffect, useReducer, useState } from "react";

import { fetchPayer } from "@/commands/deploy/deploy-path";
import { isDevnet } from "@/entities/cluster";
import { useSignedIn } from "@/features/auth";
import type { DeployPathView, ProgramState } from "@/features/deploy";
import {
  deployPathPicks,
  getDeployPathView,
  getKoraConfig,
} from "@/features/deploy";
import { createLogger } from "@/shared/lib/logger";

import { useProgramInfo } from "../../../hooks";
import { PgConnection, PgExplorer } from "../../../utils";

const log = createLogger("flow:deploy-path");

type OnChain = ReturnType<typeof useProgramInfo>["onChain"];

/** What devnet holds for the program, from the stage's own on-chain read */
const stateOf = (onChain: OnChain): ProgramState => {
  if (onChain?.deployed !== true) return { kind: "absent" };
  const authority = onChain.upgradable ? onChain.authority : undefined;
  return {
    kind: "deployed",
    authority,
    programDataLen: onChain.upgradable ? onChain.programDataLen : undefined,
  };
};

/**
 * The path the stage shows, by the one rule of `deployPathFor`, from the
 * program info the stage already reads, the session, the stage's pick and the
 * paymaster's address (asked once, and only for a program that exists). It
 * reads nothing else from the network, and answers again when any of them
 * changes. `undefined` where the Kora path is not offered.
 */
export const useDeployPath = (): DeployPathView | undefined => {
  const programInfo = useProgramInfo();
  const isSignedIn = useSignedIn() === true;
  const [, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => deployPathPicks.onDidChange(render).dispose, []);

  const isFlagOn = getKoraConfig().isEnabled;
  const cluster = PgConnection.cluster ?? undefined;
  const state = stateOf(programInfo.onChain);
  const isOffered = isFlagOn && isDevnet(cluster);

  const [payer, setPayer] = useState<PublicKey>();
  const isDeployed = state.kind === "deployed";
  useEffect(() => {
    if (!isOffered || !isDeployed) return;
    let live = true;
    fetchPayer()
      .then((key) => live && setPayer(key))
      .catch((e: unknown) =>
        log.warn("the paymaster did not answer", {
          context: { error: String(e) },
        })
      );
    return () => {
      live = false;
    };
  }, [isOffered, isDeployed]);

  return getDeployPathView({
    isFlagOn,
    cluster,
    isSignedIn,
    state,
    payer: payer ?? PublicKey.default,
    pick: deployPathPicks.get(PgExplorer.currentWorkspaceName ?? ""),
  });
};
