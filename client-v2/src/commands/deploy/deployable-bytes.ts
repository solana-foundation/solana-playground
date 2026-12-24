import { createLogger } from "@/shared/lib/logger";

import type { PgConnection } from "../../utils";
import { PgServer } from "../../utils";
import { TerminalLineError } from "../../utils/terminal/line-error";
import {
  isNotBuiltError,
  isProgramElf,
  refusedSbpfVersionFor,
} from "./check-binary";
import { RebuildNeededError } from "./rebuild-needed";

const log = createLogger("commands:deploy");

/**
 * The binary to deploy, stopped before anything is sent when the build
 * server no longer holds the build, the bytes are no program, or the
 * connection's cluster refuses its sBPF version (SIMD-0500). The terminal
 * deploy on both paths (which the Flow Deploy stage runs) and a tutorial's
 * deploy card read the binary they send here: on the Kora path a refused
 * binary would otherwise spend the paymaster's fees on a buffer the loader
 * refuses.
 *
 * @param source an imported binary, else the build server's build of `uuid`
 * @throws RebuildNeededError when a new build may fix it; any other throw is
 * final
 */
export const fetchDeployableBytesFor = async (
  connection: Pick<typeof PgConnection.current, "getAccountInfo">,
  source: { imported: Uint8Array } | { uuid: string }
) => {
  const imported = "imported" in source;
  const fetchBuilt = (built: string) =>
    PgServer.deploy(built).catch((e: unknown) => {
      if (!isNotBuiltError(e)) throw e;
      throw new RebuildNeededError(
        "The build server no longer holds this program's build. Build it again, then deploy."
      );
    });
  const bytes = imported ? source.imported : await fetchBuilt(source.uuid);
  if (!isProgramElf(bytes)) {
    if (imported) {
      throw new TerminalLineError(
        "The imported file is not a program binary. Import the `.so` that `cargo build-sbf` writes, then deploy."
      );
    }
    log.error("the build server answered with no program binary", {
      report: true,
      context: { uuid: source.uuid, length: bytes.length },
    });
    throw new Error(
      "The build server answered with something that is not a program binary. Build again, then deploy; if it repeats, check the build server in Settings."
    );
  }
  const refusedVersion = await refusedSbpfVersionFor(connection)(bytes);
  if (refusedVersion === undefined) return bytes;
  const refusal = `sBPF v${refusedVersion}, which this network no longer deploys`;
  if (imported) {
    throw new TerminalLineError(
      `The imported program is ${refusal}. Build it with \`cargo build-sbf --arch v3\` and import it again.`
    );
  }
  throw new RebuildNeededError(
    `This build is ${refusal}. Build it again, then deploy.`
  );
};
