import type { Connection, PublicKey } from "@solana/web3.js";
import { Keypair } from "@solana/web3.js";

import {
  BUFFER_METADATA_LEN,
  PROGRAM_ACCOUNT_LEN,
} from "@/entities/bpf-loader";
import {
  DEVNET,
  fetchClusterByGenesisHash,
  getKnownCluster,
  isDevnet,
  UnknownClusterError,
} from "@/entities/cluster";
import type { DeployResult, DeployRunState } from "@/entities/deploy-run";
import { deployStoppedLine } from "@/entities/deploy-stop";
import { createLogger, toError } from "@/shared/lib/logger";
import { StoppedError, throwIfStopped } from "@/utils/stopped";

import { READ_LIMIT_MS, withinFor, withinOrStopFor } from "../bounded";
import {
  CLOSED_PROGRAM_SENTENCE,
  FOREIGN_ACCOUNT_SENTENCE,
  getAuthorityHolderFor,
  NOT_KORA_SENTENCES,
} from "../path";
import { fetchProgramStateWith } from "../program-state";
import type { BufferState } from "./buffer";
import { closeBufferWith, mayBeConsumedBy, shouldCloseAfter } from "./buffer";
import {
  confirmWith,
  findLostFinalWith,
  KoraUnconfirmedError,
} from "./confirm";
import {
  getCreateBufferInstructions,
  getDeployInstructions,
  getRegisterInstruction,
  getUpgradeInstruction,
  getWriteInstruction,
} from "./instructions";
import { fetchRegistryOwnerWith } from "./registry";
import type { KoraWallet, Step } from "./send";
import { senderWith } from "./send";
import type { KoraTransport } from "./transport";
import { KoraRefusedError } from "./transport";
import { writeBufferWith } from "./writer";

const log = createLogger("deploy:kora-flow");

export const DEVNET_ONLY_SENTENCE = "Kora deploys run on devnet only.";

export const NOT_OWNER_SENTENCE =
  "Only the wallet that first deployed this program can upgrade it.";

/** The sentence for a custom RPC whose network could not be read */
export const getNetworkUnreadSentence = (endpoint: string) =>
  `Could not tell which network ${endpoint} serves, so nothing was sent to the Kora paymaster. Check the RPC, or deploy with your own SOL.`;

/**
 * The sentence for a create whose outcome devnet did not tell: nothing was
 * deployed. A write never ends so: the writer reads the buffer back and sends
 * what is missing.
 */
export const UNCONFIRMED_STEP_SENTENCE =
  "Devnet did not confirm a transaction of the deploy in time, so nothing was deployed. Try again, or deploy with your own SOL.";

/** The sentence for a first deploy whose program id has no keypair here to sign with */
export const getKeypairNeededSentence = (programId: string) =>
  `A first deploy through Kora needs the keypair of program ${programId}, and only its address is set. Import its keypair, or pick a new program id.`;

/** How long a custom RPC's genesis read may take before the deploy is refused */
const CLUSTER_READ_MS = 15_000;

/** How long the run waits for the browser to record or forget its buffer: a stalled storage must not hold the deploy */
const RECORD_LIMIT_MS = 5000;

/** Wait for a change of the buffer's record; one that fails, takes too long or outlasts `signal` holds nothing up */
const waitForRecordWith =
  (signal: AbortSignal) => async (change: Promise<void>) => {
    try {
      await withinOrStopFor(signal)(RECORD_LIMIT_MS)(change);
    } catch (e) {
      if (signal.aborted) return;
      log.error("the browser did not update the open buffer's record", {
        report: true,
        context: { error: toError(e).message },
      });
    }
  };

/** What the flow reads and sends through: a connection with these calls */
export type KoraConnection = Pick<
  Connection,
  | "rpcEndpoint"
  | "getAccountInfo"
  | "getLatestBlockhash"
  | "getMinimumBalanceForRentExemption"
  | "getSignatureStatuses"
  | "getBlockHeight"
  | "getSignaturesForAddress"
>;

/** What stays the same across Kora deploys of one session */
export interface KoraDeployDeps {
  transport: KoraTransport;
  /** Sends are confirmed, rent and the program read, on this connection; its cluster is the one checked */
  connection: KoraConnection;
  /** The connection the buffer is read back through (`PgConnection.getReadBufferConnection(connection)`) */
  bufferConnection: Pick<Connection, "getAccountInfo">;
  /** The current wallet: it owns what is deployed, signs the registration and the upgrade, and pays nothing */
  wallet: KoraWallet;
  /** A line for the terminal, such as {@link CLOSED_BUFFER_LINE} */
  onLine(line: string): void;
  /** The run's step and percent as they move; the caller begins and resets the run */
  onProgress(
    progress: Partial<Pick<DeployRunState, "step" | "percent" | "upgrade">>
  ): void;
  openBuffers: OpenBufferRecords;
}

/**
 * The browser's record of buffers that may hold rent, so one a closed tab
 * left behind can be found. The run waits {@link RECORD_LIMIT_MS} for either
 * call, and goes on without it: a lost record is no reason to fail a deploy.
 */
export interface OpenBufferRecords {
  /** Called before the create leaves; `authority` is who can close the buffer */
  record(buffer: { address: PublicKey; authority: PublicKey }): Promise<void>;
  /** No buffer is left at `address`: closed, taken by the deploy or never created */
  forget(address: PublicKey): Promise<void>;
}

/** One deploy */
export interface KoraDeployInput {
  /** The grant's `user_id`, carried by every request */
  userId: string;
  /** The program id: a new one deploys it, one deployed through Kora upgrades it */
  programId: PublicKey;
  /** The program id's keypair, which a first deploy signs with; an upgrade needs none */
  programKeypair: Keypair | undefined;
  bytes: Uint8Array;
  /** Aborts the run: it closes its buffer and ends with a `StoppedError` */
  signal: AbortSignal;
  /**
   * Called as the final transaction is handed to the deployer: a stop from
   * then on cannot undo it. Its release is called once that transaction
   * expired, which a stop can still end the run after.
   */
  lockStop(): () => void;
}

/**
 * Whether the connection's endpoint serves devnet (`served`): known by its URL,
 * else read from its genesis hash. A network of its own is `other`; an
 * endpoint that does not answer is `unread`. Nothing is sent to the deployer for either.
 */
const readEndpointNetwork = async (
  endpoint: string
): Promise<"served" | "other" | "unread"> => {
  const known = getKnownCluster(endpoint);
  if (known) return isDevnet(known) ? "served" : "other";
  try {
    const cluster = await withinFor(CLUSTER_READ_MS)(
      fetchClusterByGenesisHash(endpoint)
    );
    return isDevnet(cluster) ? "served" : "other";
  } catch (e) {
    if (e instanceof UnknownClusterError) return "other";
    log.warn("could not read the endpoint's network; Kora deploy refused", {
      context: { error: toError(e).message },
    });
    return "unread";
  }
};

/**
 * The deployer's payer, and whether the run upgrades, once the deploy is one
 * the deployer can take: on devnet, at an id that is free or holds a program
 * the payer is the authority of and the wallet the registered owner of, and,
 * for a first deploy, with the program's keypair. Nothing is sent to the
 * deployer before the network is read.
 *
 * @throws {StoppedError} when `signal` aborts
 * @throws {Error} with a sentence of the spec when any of these fails
 */
const fetchTargetWith =
  (deps: Pick<KoraDeployDeps, "transport" | "connection" | "wallet">) =>
  async (
    input: Pick<KoraDeployInput, "programId" | "programKeypair" | "signal">
  ) => {
    const { transport, connection, wallet } = deps;
    const { programId: program, programKeypair, signal } = input;
    const checkStop = () =>
      throwIfStopped(signal, deployStoppedLine({ state: "none" }));

    const network = await readEndpointNetwork(connection.rpcEndpoint);
    if (network === "unread") {
      throw new Error(getNetworkUnreadSentence(connection.rpcEndpoint));
    }
    if (network === "other") throw new Error(DEVNET_ONLY_SENTENCE);
    checkStop();

    const payer = await transport.getPayer();
    // The reads below are bounded in time and end on a stop
    const read = async <T>(answer: Promise<T>) => {
      try {
        return await withinOrStopFor(signal)(READ_LIMIT_MS)(answer);
      } catch (e) {
        checkStop();
        throw e;
      }
    };
    const state = await read(fetchProgramStateWith(connection)(program));
    if (state.kind === "closed") throw new Error(CLOSED_PROGRAM_SENTENCE);
    if (state.kind === "foreign") throw new Error(FOREIGN_ACCOUNT_SENTENCE);

    const isUpgrade = state.kind === "deployed";
    if (state.kind === "deployed") {
      const holder = getAuthorityHolderFor({
        payer,
        wallet: wallet.publicKey,
      })(state.authority);
      if (holder !== "paymaster") throw new Error(NOT_KORA_SENTENCES[holder]);
      const owner = await read(fetchRegistryOwnerWith(connection)(program));
      if (!owner?.equals(wallet.publicKey)) throw new Error(NOT_OWNER_SENTENCE);
    }
    // A first deploy creates the program account, which signs; an upgrade
    // signs with the wallet only
    if (!isUpgrade && !programKeypair?.publicKey.equals(program)) {
      throw new Error(getKeypairNeededSentence(program.toBase58()));
    }
    checkStop();
    return { payer, isUpgrade };
  };

/**
 * Run a Kora deploy: a first deploy of a program no account holds on devnet, or
 * an upgrade of one the paymaster is the authority of.
 *
 * A first deploy creates a buffer with the payer as rent payer and authority,
 * writes the binary into it, and deploys it with the wallet registered as the
 * program's owner, in one transaction. An upgrade writes a buffer and sends
 * `Upgrade`, signed by the wallet: the loader resizes the program data to the
 * new binary from the buffer's rent (SIMD-0433), so no extend comes first, and
 * the deployer has none it accepts (`ExtendProgramChecked` was removed from
 * the loader, and its plugin refuses plain `ExtendProgram`). A run that fails
 * or is stopped after its buffer may exist closes the buffer through the
 * paymaster, unless its final transaction was sent and may still land.
 *
 * It reports its steps through `deps.onProgress`. Fixed dependencies come first
 * so a caller binds them once.
 *
 * @returns the deploy or upgrade signature; `cost` is 0, since the paymaster pays
 * @throws {StoppedError} when `signal` aborts
 * @throws {KoraRefusedError} when the deployer refuses or does not answer
 * @throws {KoraUnconfirmedError} when the final transaction was sent and
 * devnet told nothing of it in time
 * @throws {Error} with a sentence of the spec when the network is not devnet
 * or not read, the id holds a closed program or another account, the wallet
 * may not upgrade it, or a transaction kept expiring
 */
export const runKoraDeployWith =
  (deps: KoraDeployDeps) =>
  async (input: KoraDeployInput): Promise<DeployResult> => {
    const { connection, bufferConnection, wallet, onLine, onProgress } = deps;
    const { openBuffers } = deps;
    const { userId, programId: program, programKeypair, bytes } = input;
    const { signal, lockStop } = input;
    const stopLine = deployStoppedLine({ state: "none" });
    const checkStop = () => throwIfStopped(signal, stopLine);

    const { payer, isUpgrade } = await fetchTargetWith(deps)(input);

    const { sendOnSharedWith, sendConfirmedWith } = senderWith(deps)({
      payer,
      userId,
      signal,
    });
    // The close of the buffer goes on after a stop, so no signal ends its sends
    const closeSender = senderWith(deps)({
      payer,
      userId,
      signal: new AbortController().signal,
    });
    const buffer = Keypair.generate();
    let bufferState: BufferState = { kind: "none" };

    const closeBuffer = closeBufferWith({
      connection,
      bufferConnection,
      payer,
      onLine,
      sendConfirmedWith: closeSender.sendConfirmedWith,
    });
    const fetchRent = (size: number) =>
      withinOrStopFor(signal)(READ_LIMIT_MS)(
        connection.getMinimumBalanceForRentExemption(size)
      );

    let recorded: Promise<void> | undefined;
    /** Forget the buffer after its record landed, however late, so none outlives it */
    const forgetBuffer = async () => {
      if (!recorded) return;
      await waitForRecordWith(new AbortController().signal)(
        recorded.then(() => openBuffers.forget(buffer.publicKey))
      );
    };

    try {
      onProgress({ step: "buffer", percent: 0, upgrade: isUpgrade });

      const bufferLamports = await fetchRent(
        BUFFER_METADATA_LEN + bytes.length
      );
      // Before the create: a tab closed mid-run leaves this as the only trace
      recorded = openBuffers.record({
        address: buffer.publicKey,
        authority: payer,
      });
      await waitForRecordWith(signal)(recorded);
      checkStop();
      await sendConfirmedWith(signal)({
        onHandOff: (lastValidBlockHeight) => {
          // Stopped while the blockhash was read: no buffer to pay for and close
          checkStop();
          bufferState = { kind: "mayExist", lastValidBlockHeight };
        },
        onExpired: () => undefined,
      })({
        instructions: getCreateBufferInstructions({
          payer,
          buffer: buffer.publicKey,
          lamports: bufferLamports,
          programLen: bytes.length,
        }),
        keypairs: [buffer],
        isOwnerSigned: false,
      });
      // A stop ends the wait for the create before it is known to have landed
      checkStop();
      bufferState = { kind: "exists" };

      onProgress({ step: "write", percent: 0 });
      /** The last valid block height of each write's blockhash, for the writer's confirmation */
      const writes = new Map<string, number>();
      const confirmWrite = confirmWith(connection)(signal);
      await writeBufferWith({
        send: async (chunk) => {
          const sent = await sendOnSharedWith(checkStop)({
            instructions: [
              getWriteInstruction({
                buffer: buffer.publicKey,
                payer,
                offset: chunk.offset,
                bytes: chunk.bytes,
              }),
            ],
            keypairs: [buffer],
            isOwnerSigned: false,
          });
          // Only a wallet's approval outlives a blockhash, and no wallet signs a write
          if (!sent) throw new Error("A write's blockhash expired unsent");
          writes.set(sent.signature, sent.lastValidBlockHeight);
          return sent.signature;
        },
        confirm: async (signature) => {
          const outcome = await confirmWrite({
            signature,
            lastValidBlockHeight: writes.get(signature) ?? 0,
          });
          // The writer reads the buffer back and sends what is missing
          if (outcome === "expired") {
            throw new Error(`Write ${signature} expired before it landed`);
          }
        },
        fetchBufferData: async () =>
          (
            await withinOrStopFor(signal)(READ_LIMIT_MS)(
              bufferConnection.getAccountInfo(buffer.publicKey)
            )
          )?.data,
        onProgress: (written, total) =>
          onProgress({
            step: "write",
            percent: Math.floor((100 * written) / total),
          }),
        signal,
      })(bytes);
      checkStop();

      onProgress({ step: "deploy", percent: 100 });
      const finalStep: Step = isUpgrade
        ? {
            instructions: [
              getUpgradeInstruction({
                payer,
                program,
                buffer: buffer.publicKey,
                owner: wallet.publicKey,
              }),
            ],
            keypairs: [buffer],
            isOwnerSigned: true,
          }
        : {
            instructions: [
              ...getDeployInstructions({
                payer,
                program,
                buffer: buffer.publicKey,
                programLamports: await fetchRent(PROGRAM_ACCOUNT_LEN),
                maxDataLen: bytes.length,
              }),
              getRegisterInstruction({
                payer,
                program,
                owner: wallet.publicKey,
              }),
            ],
            // Checked above: a first deploy has the program's keypair
            keypairs: programKeypair ? [programKeypair, buffer] : [buffer],
            isOwnerSigned: true,
          };
      let signature: string;
      let releaseStop: (() => void) | undefined;
      try {
        // A stop now cannot undo what the deployer sent: wait for what it did
        signature = await sendConfirmedWith(new AbortController().signal)({
          onHandOff: (lastValidBlockHeight) => {
            // A stop during the wallet's approval still ends the run here
            checkStop();
            releaseStop = lockStop();
            bufferState = { kind: "handedOff", lastValidBlockHeight };
          },
          // It can take the buffer no more, so a stop ends the run again
          onExpired: () => {
            bufferState = { kind: "exists" };
            releaseStop?.();
          },
        })(finalStep);
      } catch (e) {
        const isAnswerLost =
          e instanceof KoraRefusedError && e.kind === "unreachable";
        const left = bufferState as BufferState;
        if (!isAnswerLost || left.kind !== "handedOff") throw e;
        signature = await findLostFinalWith({ connection, bufferConnection })({
          program,
          buffer: buffer.publicKey,
          lastValidBlockHeight: left.lastValidBlockHeight,
          lost: e,
        });
      }
      bufferState = { kind: "consumed" };
      await forgetBuffer();

      return {
        signature,
        // The paymaster paid: the wallet spent nothing
        cost: 0,
        upgraded: isUpgrade,
        path: "kora",
        cluster: DEVNET,
      };
    } catch (e) {
      const left = bufferState as BufferState;
      // An unconfirmed final transaction may still take the buffer: keep it
      const mayBeConsumed = mayBeConsumedBy(e)(left);
      const isSettled = shouldCloseAfter(e)(left)
        ? await closeBuffer(buffer, left)
        : !mayBeConsumed;
      if (isSettled) await forgetBuffer();
      // An unconfirmed create deployed nothing: the grant is released
      if (e instanceof KoraUnconfirmedError && !mayBeConsumed) {
        throw new Error(UNCONFIRMED_STEP_SENTENCE, { cause: e });
      }
      if (signal.aborted && !(e instanceof StoppedError) && !mayBeConsumed) {
        throw new StoppedError(stopLine, { cause: e });
      }
      throw e;
    }
  };
