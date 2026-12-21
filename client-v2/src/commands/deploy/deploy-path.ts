import type { PublicKey } from "@solana/web3.js";

import { isDevnet } from "@/entities/cluster";
import type { DeployPath, ProgramState } from "@/features/deploy";
import {
  deployPathFor,
  deployPathPicks,
  DEVNET_ONLY_SENTENCE,
  fetchProgramStateWith,
  getBuildTransport,
  getKoraConfig,
} from "@/features/deploy";
import { createLogger, toError } from "@/shared/lib/logger";
import { TerminalLineError } from "@/utils/terminal/line-error";

import { PgSession } from "../../features/auth";
import { PgConnection, PgExplorer, PgProgramInfo, PgWallet } from "../../utils";

const log = createLogger("commands:deploy-path");

export const KORA_DISABLED_SENTENCE =
  "Kora deploys are not enabled in this build.";

export const BOTH_FLAGS_SENTENCE = "Pick one of --kora and --own-sol.";

/** What a deploy takes from its path: the path, and what devnet held for the program when it was chosen */
export interface ResolvedDeployPath {
  path: DeployPath;
  state: ProgramState;
}

/**
 * The path the command's flags force, from its tokens.
 *
 * @throws {TerminalLineError} for both flags together
 */
export const getFlaggedPath = (tokens: readonly string[] | undefined) => {
  // Callers that run a pre-check by hand (the tests) pass no tokens
  const isKora = tokens?.includes("--kora") === true;
  const isOwnSol = tokens?.includes("--own-sol") === true;
  if (isKora && isOwnSol) throw new TerminalLineError(BOTH_FLAGS_SENTENCE);
  if (isKora) return "kora";
  if (isOwnSol) return "own_sol";
  return undefined;
};

/** The paymaster's address, read once per session: it does not change */
let cachedPayer: PublicKey | undefined;

export const fetchPayer = async () => {
  cachedPayer ??= await getBuildTransport().getPayer();
  return cachedPayer;
};

/**
 * The deploy's path, by the one rule of `deployPathFor`, read from the
 * program info, the connection and the session, with the pick `pickOf`
 * answers when the command forces none. Nothing is read from the network when
 * the flag is off or the cluster is not devnet.
 *
 * @param command the path the command's flag forces, `undefined` for none
 * @throws {TerminalLineError} with the sentence of a refusal: the flag is
 * off, `--kora` off devnet, a flag contradicts the authority, the id holds a
 * closed program or another account
 */
const resolveDeployPathWith =
  (pickOf: () => DeployPath | undefined) =>
  async (command: DeployPath | undefined): Promise<ResolvedDeployPath> => {
    const absent: ProgramState = { kind: "absent" };
    const isFlagOn = getKoraConfig().isEnabled;
    if (!isFlagOn && command === "kora") {
      throw new TerminalLineError(KORA_DISABLED_SENTENCE);
    }

    const cluster = PgConnection.cluster ?? undefined;
    if (isFlagOn && command === "kora" && !isDevnet(cluster)) {
      throw new TerminalLineError(DEVNET_ONLY_SENTENCE);
    }
    if (!isFlagOn || !isDevnet(cluster)) {
      return { path: "own_sol", state: absent };
    }

    // A program with no keypair yet is not built, so devnet holds nothing of it
    const program = PgProgramInfo.pk;
    const state = program
      ? await fetchProgramStateWith(PgConnection.current)(program)
      : absent;

    // The payer is asked only for a program that exists. A deployer that is
    // down must not stop an upgrade the wallet is the authority of; a
    // read-only call before the checks is allowed (assignee, 2026-12-19).
    let payer: PublicKey | undefined;
    if (state.kind === "deployed") {
      try {
        payer = await fetchPayer();
      } catch (e) {
        const wallet = PgWallet.current?.publicKey;
        const isOwnAuthority =
          wallet !== undefined && state.authority?.equals(wallet) === true;
        if (!isOwnAuthority) throw e;
        log.info("the paymaster did not answer; the wallet is the authority", {
          context: { error: toError(e).message },
        });
      }
    }

    const answer = deployPathFor({
      isFlagOn,
      cluster,
      isSignedIn: Boolean(PgSession.get()),
      state,
      payer,
      pick: command ?? pickOf(),
    });
    if (answer.kind === "refused") throw new TerminalLineError(answer.sentence);
    return { path: answer.path, state };
  };

/** The path a deploy takes, with the stage's pick for the project when the command forces none */
export const resolveDeployPath = resolveDeployPathWith(() =>
  deployPathPicks.get(PgExplorer.currentWorkspaceName ?? "")
);

/** The path the stage would take with no pick: the assistant deploys this way */
export const resolveDefaultDeployPath = resolveDeployPathWith(() => undefined);

/** The `deploy` flag that forces `path` */
export const getPathFlag = (path: DeployPath) =>
  path === "kora" ? "--kora" : "--own-sol";

/**
 * Whether a deploy with no pick would take the Kora path, for a question put
 * to the user before it starts. A refusal answers `false`: the deploy ends
 * with its sentence, and a card promising Kora would be wrong.
 */
export const isDefaultPathKora = async () => {
  try {
    const { path } = await resolveDefaultDeployPath(undefined);
    return path === "kora";
  } catch (e) {
    if (e instanceof TerminalLineError) return false;
    throw e;
  }
};
