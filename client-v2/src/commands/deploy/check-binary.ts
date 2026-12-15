import {
  fetchIsOldSbpfRefused,
  FIRST_DEPLOYABLE_SBPF_VERSION,
  sbpfVersionOf,
} from "@/entities/program-binary";
import { createLogger } from "@/shared/lib/logger";

import {
  PgCommand,
  PgConnection,
  PgProgramInfo,
  PgServer,
  PgTerminal,
} from "../../utils";
import { isNotBuiltError } from "../../utils/server-error";

const log = createLogger("deploy:check-binary");

/**
 * What the build server holds for a build: its binary, or nothing, once a new
 * server version or the sweep of old builds dropped it
 */
type ServerBuild = { kind: "bytes"; bytes: Uint8Array } | { kind: "not-built" };

/** Why a Playground build has to be built again before it can deploy */
type StaleBuild = "not-built" | "old-sbpf";

/** The warning line for each `StaleBuild`, before the rebuild it starts */
const STALE_BUILD_LINES: Record<StaleBuild, string> = {
  "not-built":
    "Warning: The build server no longer holds this program's build. Building it again.",
  "old-sbpf":
    "Warning: This build is from before the build server moved to sBPF v3, which the cluster requires. Building it again.",
};

const fetchServerBuild = async (uuid: string): Promise<ServerBuild> => {
  try {
    return { kind: "bytes", bytes: await PgServer.deploy(uuid) };
  } catch (e) {
    if (isNotBuiltError(e)) return { kind: "not-built" };
    throw e;
  }
};

/**
 * The binary's sBPF version when the selected cluster refuses to deploy it,
 * else `undefined`. A binary whose version cannot be read goes on: the
 * cluster judges it. When the cluster's feature cannot be read, an old
 * version counts as refused, as every public cluster refuses it.
 */
const refusedVersionOf = async (
  bytes: Uint8Array
): Promise<number | undefined> => {
  const version = sbpfVersionOf(bytes);
  if (version === undefined || version >= FIRST_DEPLOYABLE_SBPF_VERSION) {
    return undefined;
  }
  try {
    return (await fetchIsOldSbpfRefused(PgConnection.current))
      ? version
      : undefined;
  } catch (e) {
    log.warn("could not read whether the cluster refuses old sBPF", {
      context: { error: e instanceof Error ? e.message : String(e), version },
    });
    return version;
  }
};

const staleBuildOf = async (uuid: string): Promise<StaleBuild | undefined> => {
  const build = await fetchServerBuild(uuid);
  if (build.kind === "not-built") return "not-built";
  return (await refusedVersionOf(build.bytes)) === undefined
    ? undefined
    : "old-sbpf";
};

/**
 * Checks the binary a deploy would upload, before any SOL moves. Since
 * SIMD-0500 a cluster refuses sBPF v0 to v2 programs at the deploy
 * instruction, after the buffer is paid for and written. A Playground build
 * the server no longer holds, or one made before it built sBPF v3, is built
 * again; an imported binary, or a build server that still builds an old
 * version, stops the deploy with what to do.
 */
export async function checkBinary() {
  const imported = PgProgramInfo.importedProgram?.bytes;
  if (imported?.length) {
    const version = await refusedVersionOf(imported);
    if (version !== undefined) {
      throw new Error(
        `The imported program is sBPF v${version}, which this cluster no longer deploys (SIMD-0500). Build it with \`cargo build-sbf --arch v3\` and import it again.`
      );
    }
    return;
  }

  // `checkProgram` builds first when there is no build
  if (!PgProgramInfo.uuid) return;
  const stale = await staleBuildOf(PgProgramInfo.uuid);
  if (stale === undefined) return;

  PgTerminal.println(PgTerminal.warning(STALE_BUILD_LINES[stale]), {
    noColor: true,
  });
  await PgCommand.build.execute();

  if (PgProgramInfo.lastBuildFailed || !PgProgramInfo.uuid) {
    throw new Error(
      "The program did not build. Fix the build errors, then deploy again."
    );
  }
  const rebuilt = await fetchServerBuild(PgProgramInfo.uuid);
  if (rebuilt.kind === "not-built") {
    throw new Error(
      "The build server holds no binary for the build it just made. Build again, then deploy."
    );
  }
  const version = await refusedVersionOf(rebuilt.bytes);
  if (version !== undefined) {
    throw new Error(
      `The build server built the program as sBPF v${version}, which this cluster no longer deploys (SIMD-0500). Choose a build server that builds sBPF v3, such as the Solana Foundation's, then deploy again.`
    );
  }
}
