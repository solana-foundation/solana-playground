import {
  fetchIsOldSbpfRefused,
  isOldSbpf,
  isProgramElf,
  sbpfVersionOf,
} from "@/entities/program-binary";
import { createLogger, toError } from "@/shared/lib/logger";

import {
  PgConnection,
  PgExplorer,
  PgGlobal,
  PgProgramInfo,
  PgServer,
  PgTerminal,
} from "../../utils";
import { isNotBuiltError } from "../../utils/server-error";
import { isStopped } from "../../utils/stopped";
import { StaleBuildError } from "./stale-build";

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

/** Why a Playground build cannot deploy as it is */
type StaleBuild =
  | { kind: "not-built" }
  | { kind: "refused"; version: number; isAssumed: boolean };

const DEPLOYABLE: Verdict = { kind: "deployable" };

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

/**
 * Why a Playground build stops the deploy. The user builds again from the
 * Build step, then deploys: the deploy never builds on its own. A server
 * that still builds an old version makes the same build again, so a refusal
 * also names a server that builds v3.
 */
const staleBuildMessage = (stale: StaleBuild) =>
  stale.kind === "not-built"
    ? "The build server no longer holds this program's build. Build it again, then deploy."
    : `This build is ${refusalOf(
        stale
      )}. Build it again, then deploy; if the new build is still sBPF v${
        stale.version
      }, choose a build server that builds sBPF v3, such as the Solana Foundation's.`;

const fetchServerBuild = async (uuid: string): Promise<ServerBuild> => {
  try {
    return { kind: "bytes", bytes: await PgServer.deploy(uuid) };
  } catch (e) {
    if (isNotBuiltError(e)) return { kind: "not-built" };
    throw e;
  }
};

/**
 * Whether the selected cluster deploys the binary, a program ELF. The feature
 * is read only for sBPF v0 to v2, so a v3 deploy makes no extra call; flags
 * no loader version knows go on, and the cluster judges them. When the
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
    log.warn(toError(e), {
      context: {
        during: "reading whether the cluster refuses old sBPF",
        version,
      },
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
      "The build server answered with something that is not a program binary. Build again, then deploy; if it repeats, check the build server in Settings."
    );
  }
  return fetchVerdict(bytes);
};

/**
 * The Playground build the last check passed, which the handler uploads
 * instead of downloading it again. Nothing builds between the check and the
 * handler, so the build under the same `uuid` is still this one.
 */
let checked: { uuid: string; bytes: Uint8Array } | undefined;

/**
 * The bytes the last check passed for this build, once: a later deploy
 * checks again before it uploads anything
 */
export const takeCheckedBinary = (uuid: string) => {
  const taken = checked;
  checked = undefined;
  return taken?.uuid === uuid ? taken.bytes : undefined;
};

/** The project and network a check starts on */
const startOf = () => ({
  workspace: PgExplorer.currentWorkspaceId,
  endpoint: PgConnection.current.rpcEndpoint,
});

/**
 * Why a deploy whose project or network changed during its check stops: the
 * verdict would then belong to another program or cluster than the one the
 * deploy goes on with. `undefined` when neither moved.
 */
const movedSince = (start: ReturnType<typeof startOf>) => {
  if (PgExplorer.currentWorkspaceId !== start.workspace) {
    return "The project changed while the deploy checked its binary. Open the project to deploy, then deploy again.";
  }
  // A commitment change makes a new connection to the same endpoint
  if (PgConnection.current.rpcEndpoint !== start.endpoint) {
    return "The network changed while the deploy checked its binary. Deploy again.";
  }
  return undefined;
};

/**
 * Checks the binary a deploy would upload, before any SOL moves. Since
 * SIMD-0500 a cluster refuses sBPF v0 to v2 programs at the deploy
 * instruction, after the buffer is paid for and written. A Playground build
 * the server does not hold, or one the cluster refuses, and an imported
 * binary the cluster refuses stop the deploy with what to do; the check
 * never builds, so the user builds again before deploying. The project and
 * the network stay as they were when the check began, or the deploy stops.
 * A deploy call that pauses or resumes a run under way checks nothing.
 */
export async function checkBinary() {
  if (PgGlobal.deployState !== "ready") return;
  checked = undefined;
  const start = startOf();
  let passed: { uuid: string; bytes: Uint8Array } | undefined;
  try {
    passed = await checkCurrentBinary();
  } catch (e) {
    // A stop explains itself, whatever moved meanwhile
    if (isStopped(e)) throw e;
    const moved = movedSince(start);
    if (moved === undefined) throw e;
    // A move explains whatever the check ended with; what it hides is logged
    log.warn("a project or network change replaced the check's failure", {
      context: { replaced: toError(e).message },
    });
    throw new Error(moved, { cause: e });
  }
  const moved = movedSince(start);
  if (moved !== undefined) throw new Error(moved);
  checked = passed;
}

/** Checks the binary; returns a Playground build it passed, for the upload */
async function checkCurrentBinary(): Promise<
  { uuid: string; bytes: Uint8Array } | undefined
> {
  // The same source `processDeploy` uploads: imported bytes, even empty ones
  const imported = PgProgramInfo.importedProgram?.bytes;
  if (imported !== undefined) {
    // A program is always an ELF; anything else pays for a buffer the loader refuses
    if (!isProgramElf(imported)) {
      throw new Error(
        "The imported file is not a program binary. Import the `.so` that `cargo build-sbf` writes, then deploy."
      );
    }
    const verdict = await fetchVerdict(imported);
    if (verdict.kind === "refused") {
      throw new Error(
        `The imported program is ${refusalOf(
          verdict
        )}. Build it with \`cargo build-sbf --arch v3\` and import it again.`
      );
    }
    return undefined;
  }

  // `checkProgram` builds first when there is no build
  const { uuid } = PgProgramInfo;
  if (!uuid) return undefined;
  const build = await fetchServerBuild(uuid);
  if (build.kind === "not-built") {
    throw new StaleBuildError(
      "not-built",
      staleBuildMessage({ kind: "not-built" })
    );
  }
  const verdict = await fetchServerVerdict(uuid, build.bytes);
  if (verdict.kind === "refused") {
    throw new StaleBuildError("refused", staleBuildMessage(verdict));
  }
  return { uuid, bytes: build.bytes };
}
