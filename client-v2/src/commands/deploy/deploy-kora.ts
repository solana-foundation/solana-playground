import {
  getBuildTransport,
  runKoraDeployWithQuotaWith,
} from "@/features/deploy";

import { PgConnection, PgProgramInfo, PgTerminal, PgWallet } from "../../utils";
import { fetchDeployableBytesFor } from "./deployable-bytes";
import type { DeployResult } from "./run";

/**
 * Deploy the current program through Kora: the paymaster pays, so nothing is
 * funded and no airdrop is asked. The binary and the program keypair come
 * from where `processDeploy` takes them.
 *
 * @param signal a stop closes the buffer and ends the run
 */
export const processKoraDeploy = async (
  signal: AbortSignal
): Promise<DeployResult> => {
  const imported = PgProgramInfo.importedProgram?.bytes;
  const { uuid } = PgProgramInfo;
  const source = imported ? { imported } : uuid ? { uuid } : undefined;
  if (!source) throw new Error("The program is not built.");
  // The run keeps the connection it starts with, as `processDeploy` does, and
  // the binary is checked on it: a refused binary stops here, before the
  // paymaster pays for a buffer
  const connection = PgConnection.current;
  const bytes = await fetchDeployableBytesFor(connection, source);
  const programKeypair = PgProgramInfo.kp;
  if (!programKeypair) {
    throw new Error(
      "A Kora deploy needs the program's keypair but you've only provided a public key."
    );
  }
  const wallet = PgWallet.current;
  if (!wallet) throw new Error("Connect a wallet to deploy.");

  return runKoraDeployWithQuotaWith({
    transport: getBuildTransport(),
    connection,
    bufferConnection: PgConnection.getReadBufferConnection(connection),
    wallet,
    onLine: (line) => {
      PgTerminal.println(line);
    },
  })({ programKeypair, bytes, signal });
};
