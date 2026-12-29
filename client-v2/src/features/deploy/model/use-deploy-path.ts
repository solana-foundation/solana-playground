import type { PublicKey } from "@solana/web3.js";
import { useEffect, useReducer, useState } from "react";

import { isDevnet } from "@/entities/cluster";
import { useProgramInfo, useWallet } from "@/hooks";
import { createLogger, toError } from "@/shared/lib/logger";
import { PgConnection, PgExplorer } from "@/utils";

import { withinFor } from "./bounded";
import { getKoraConfig } from "./kora/config";
import { fetchPayer } from "./kora/transport";
import { deployPathPicks } from "./path";
import type { DeployPathReading } from "./path-view";
import { getDeployPathView } from "./path-view";
import type { ProgramState } from "./program-state";
import { fetchProgramStateWith } from "./program-state";

const log = createLogger("deploy:path-view");

/** The longest each read may hold the stage's Deploy button */
const SHOWN_READ_MS = 10_000;

const within = withinFor(SHOWN_READ_MS);

/**
 * The path the stage shows, by the one rule of `deployPathFor`, from what
 * devnet holds for the program (read again whenever the stage's own program
 * info changes, so after each deploy), the session, the stage's pick and the
 * paymaster's address (asked once, and only for a program that exists).
 * While the program's state or the payer of an existing program is not known,
 * the answer is `reading` or `unknown`: the stage then claims no path rather
 * than a wrong one.
 *
 * @param isSignedIn the caller's session: `features/deploy` may not read
 * `features/auth`
 */
export const useDeployPath = (isSignedIn: boolean): DeployPathReading => {
  const programInfo = useProgramInfo();
  const wallet = useWallet();
  const [, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => deployPathPicks.onDidChange(render).dispose, []);

  const isFlagOn = getKoraConfig().isEnabled;
  const cluster = PgConnection.cluster ?? undefined;
  const isOffered = isFlagOn && isDevnet(cluster);
  const program = programInfo.pk?.toBase58();

  const [state, setState] = useState<ProgramState | "unread">();
  useEffect(() => {
    setState(undefined);
    if (!isOffered) return;
    if (!programInfo.pk) {
      setState({ kind: "absent" });
      return;
    }
    let isLive = true;
    within(fetchProgramStateWith(PgConnection.current)(programInfo.pk))
      .then((read) => isLive && setState(read))
      .catch((e: unknown) => {
        log.warn("could not read the program's state", {
          context: { program, error: toError(e).message },
        });
        if (isLive) setState("unread");
      });
    return () => {
      isLive = false;
    };
    // The stage's program info changes after each deploy: read again then
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `programInfo.pk` is keyed by `program`
  }, [isOffered, program, programInfo.onChain]);

  const [payer, setPayer] = useState<PublicKey | "unread">();
  const isDeployed = typeof state === "object" && state.kind === "deployed";
  useEffect(() => {
    if (!isOffered || !isDeployed) return;
    let isLive = true;
    setPayer((last) => (last === "unread" ? undefined : last));
    within(fetchPayer())
      .then((key) => isLive && setPayer(key))
      .catch((e: unknown) => {
        log.warn("the paymaster did not answer", {
          context: { error: toError(e).message },
        });
        if (isLive) setPayer("unread");
      });
    return () => {
      isLive = false;
    };
  }, [isOffered, isDeployed]);

  if (!isOffered) return undefined;
  if (state === "unread") return "unknown";
  if (!state || (isDeployed && !payer)) return "reading";
  const view = getDeployPathView({
    isFlagOn,
    cluster,
    isSignedIn,
    state,
    payer: payer === "unread" ? undefined : payer,
    wallet: wallet?.publicKey,
    pick: deployPathPicks.get(PgExplorer.currentWorkspaceName ?? ""),
  });
  return view ?? "unknown";
};
