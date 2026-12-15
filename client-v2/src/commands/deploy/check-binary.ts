import {
  fetchIsOldSbpfRefused,
  isOldSbpf,
  isProgramElf,
  sbpfVersionOf,
} from "@/entities/program-binary";
import { createLogger } from "@/shared/lib/logger";

import {
  PgCommand,
  PgConnection,
  PgExplorer,
  PgProgramInfo,
  PgServer,
  PgTerminal,
} from "../../utils";
import { isNotBuiltError } from "../../utils/server-error";

const log = createLogger("deploy:check-binary");

/**
 * What the build server holds for a build: its binary, or nothing, when the
 * build's folder is gone (a new server version, the sweep of old builds) or
 * no build of it has compiled
 */
type ServerBuild = { kind: "bytes"; bytes: Uint8Array } | { kind: "not-built" };

/**
 * Whether the selected cluster deploys a binary. A refusal is read from the
 * cluster's feature account, or assumed when that read failed.
 */
type Verdict =
  | { kind: "deployable" }
  | { kind: "refused"; version: number; isAssumed: boolean };

/** Why a Playground build has to be built again before it can deploy */
type StaleBuild =
  | { kind: "not-built" }
  | { kind: "refused"; version: number; isAssumed: boolean };

const DEPLOYABLE: Verdict = { kind: "deployable" };

/** The warning line before the rebuild a stale build starts */
const staleBuildLine = (stale: StaleBuild) =>
  stale.kind === "not-built"
    ? "Warning: The build server holds no binary for this program's build. Building it again."
    : `Warning: This build is sBPF v${stale.version}, which the cluster ${
        stale.isAssumed ? "may refuse" : "refuses"
      }. Building it again.`;

/** How a refusal reads in an error: as fact, or as what could not be checked */
const refusalOf = ({
  version,
  isAssumed,
}: {
  version: number;
  isAssumed: boolean;
}) =>
  isAssumed
    ? `sBPF v${version}, which this cluster may not deploy (SIMD-0500; its feature could not be read)`
    : `sBPF v${version}, which this cluster no longer deploys (SIMD-0500)`;

const fetchServerBuild = async (uuid: string): Promise<ServerBuild> => {
  try {
    return { kind: "bytes", bytes: await PgServer.deploy(uuid) };
  } catch (e) {
    if (isNotBuiltError(e)) return { kind: "not-built" };
    throw e;
  }
};

/**
 * Whether the selected cluster deploys the binary. The feature is read only
 * for sBPF v0 to v2, so a v3 deploy makes no extra call; a binary whose
 * version cannot be read goes on, and the cluster judges it. When the
 * feature cannot be read, an old version counts as refused, as every public
 * cluster refuses it, and the terminal says the refusal was not checked.
 */
const fetchVerdict = async (bytes: Uint8Array): Promise<Verdict> => {
  const version = sbpfVersionOf(bytes);
  if (version === undefined || !isOldSbpf(version)) return DEPLOYABLE;
  try {
    return (await fetchIsOldSbpfRefused(PgConnection.current))
      ? { kind: "refused", version, isAssumed: false }
      : DEPLOYABLE;
  } catch (e) {
    log.warn("could not read whether the cluster refuses old sBPF", {
      context: { error: e, version },
    });
    PgTerminal.println(
      PgTerminal.warning(
        `Warning: Could not read whether this cluster deploys sBPF v${version}; treating it as refused.`
      ),
      { noColor: true }
    );
    return { kind: "refused", version, isAssumed: true };
  }
};

/**
 * The binary the build server holds, checked: an answer that is not a
 * program ELF stops the deploy, since uploading it would pay for a buffer the
 * loader refuses
 */
const fetchServerVerdict = async (
  uuid: string,
  bytes: Uint8Array
): Promise<Verdict> => {
  if (!isProgramElf(bytes)) {
    log.error("the build server answered with no program binary", {
      report: true,
      context: { uuid, length: bytes.length },
    });
    throw new Error(
      "The build server answered with something that is not a program binary. Build again, then deploy."
    );
  }
  return fetchVerdict(bytes);
};

const fetchStaleBuild = async (
  uuid: string
): Promise<StaleBuild | undefined> => {
  const build = await fetchServerBuild(uuid);
  if (build.kind === "not-built") return { kind: "not-built" };
  const verdict = await fetchServerVerdict(uuid, build.bytes);
  return verdict.kind === "refused" ? verdict : undefined;
};

/** The project and network a check starts on */
const startOf = () => ({
  workspace: PgExplorer.currentWorkspaceId,
  endpoint: PgConnection.current.rpcEndpoint,
});

/**
 * Stops a deploy whose project or network changed during its check: the
 * verdict, or a rebuild, would then belong to another program or cluster
 * than the one the deploy goes on with
 */
const throwIfMoved = (start: ReturnType<typeof startOf>) => {
  if (PgExplorer.currentWorkspaceId !== start.workspace) {
    throw new Error(
      "The project changed while the deploy checked its binary. Open the project to deploy, then deploy again."
    );
  }
  // A commitment change makes a new connection to the same endpoint
  if (PgConnection.current.rpcEndpoint !== start.endpoint) {
    throw new Error(
      "The network changed while the deploy checked its binary. Deploy again."
    );
  }
};

/**
 * Checks the binary a deploy would upload, before any SOL moves. Since
 * SIMD-0500 a cluster refuses sBPF v0 to v2 programs at the deploy
 * instruction, after the buffer is paid for and written. A Playground build
 * the server does not hold, or one the cluster refuses, is built again; an
 * imported binary, or a build server that still builds an old version, stops
 * the deploy with what to do. The project and the network stay as they were
 * when the check began, or the deploy stops.
 */
export async function checkBinary() {
  const start = startOf();
  try {
    await checkCurrentBinary();
  } finally {
    // A move explains whatever the check ended with, so it is thrown instead
    throwIfMoved(start);
  }
}

async function checkCurrentBinary() {
  // The same source `processDeploy` uploads: imported bytes, even empty ones
  const imported = PgProgramInfo.importedProgram?.bytes;
  if (imported !== undefined) {
    const verdict = await fetchVerdict(imported);
    if (verdict.kind === "refused") {
      throw new Error(
        `The imported program is ${refusalOf(
          verdict
        )}. Build it with \`cargo build-sbf --arch v3\` and import it again.`
      );
    }
    return;
  }

  // `checkProgram` builds first when there is no build
  if (!PgProgramInfo.uuid) return;
  const stale = await fetchStaleBuild(PgProgramInfo.uuid);
  if (stale === undefined) return;

  PgTerminal.println(PgTerminal.warning(staleBuildLine(stale)), {
    noColor: true,
  });
  await PgCommand.build.execute();

  const { uuid } = PgProgramInfo;
  if (PgProgramInfo.lastBuildFailed || !uuid) {
    throw new Error(
      "The program did not build. Fix the build errors, then deploy again."
    );
  }
  const rebuilt = await fetchServerBuild(uuid);
  if (rebuilt.kind === "not-built") {
    throw new Error(
      "The build server holds no binary for the build it just made. Build again, then deploy."
    );
  }
  const verdict = await fetchServerVerdict(uuid, rebuilt.bytes);
  if (verdict.kind === "refused") {
    throw new Error(
      `The build server built the program as ${refusalOf(
        verdict
      )}. Choose a build server that builds sBPF v3, such as the Solana Foundation's, then deploy again.`
    );
  }
}
