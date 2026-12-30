import { DEVNET } from "@/entities/cluster";
import type { DeployResult } from "@/entities/deploy-run";
import { PgDeployRun } from "@/entities/deploy-run";
import {
  getBuildTransport,
  runKoraDeployWithQuotaWith,
} from "@/features/deploy";

import { PgConnection, PgProgramInfo, PgTerminal, PgWallet } from "../../utils";
import { fetchDeployableBytesFor } from "./deployable-bytes";
import { forgetOpenBuffer, recordOpenBuffer } from "./open-buffers";

/** Where the binary comes from: an imported file, else the build server's build */
const getDeploySource = () => {
  const imported = PgProgramInfo.importedProgram?.bytes;
  if (imported) return { imported };
  const { uuid } = PgProgramInfo;
  if (uuid) return { uuid };
  throw new Error("The program is not built.");
};

/**
 * Deploy the current program through Kora: the paymaster pays, so nothing is
 * funded and no airdrop is asked. The binary and the program id come from
 * where `processDeploy` takes them; the program's keypair signs a first
 * deploy only.
 *
 * @param lockStop called as the final transaction leaves, after which a stop
 * cannot undo it; its release is called if that transaction expires
 * @param signal a stop closes the buffer and ends the run
 */
export const processKoraDeploy = async (
  lockStop: () => () => void,
  signal: AbortSignal
): Promise<DeployResult> => {
  // The run keeps the connection, the program and the wallet it starts with:
  // all are taken before the first wait, so a project opened meanwhile cannot
  // give this one's binary another program's id
  const connection = PgConnection.current;
  const source = getDeploySource();
  const programId = PgProgramInfo.pk;
  if (!programId) throw new Error("The program has no program id.");
  const wallet = PgWallet.current;
  if (!wallet) throw new Error("Connect a wallet to deploy.");
  const programKeypair = PgProgramInfo.kp ?? undefined;
  // A refused binary stops here, before the paymaster pays for a buffer
  const bytes = await fetchDeployableBytesFor(connection, source);

  return runKoraDeployWithQuotaWith({
    transport: getBuildTransport(),
    connection,
    bufferConnection: PgConnection.getReadBufferConnection(connection),
    wallet,
    onLine: (line) => {
      PgTerminal.println(line);
    },
    onProgress: (progress) => PgDeployRun.update(progress),
    openBuffers: {
      record: ({ address, authority }) =>
        recordOpenBuffer({
          address: address.toBase58(),
          authority: authority.toBase58(),
          endpoint: connection.rpcEndpoint,
          cluster: DEVNET,
          at: new Date().toISOString(),
        }),
      forget: (address) => forgetOpenBuffer(address.toBase58()),
    },
  })({
    programId,
    programKeypair,
    bytes,
    signal,
    lockStop,
  });
};
