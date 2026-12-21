import type { Connection, TransactionInstruction } from "@solana/web3.js";
import { Keypair, Transaction } from "@solana/web3.js";

import type { DeployResult } from "@/commands/deploy/run";
import { PgDeployRun } from "@/commands/deploy/run";
import { deployStoppedLine } from "@/commands/deploy/stopped";
import {
  DEVNET,
  fetchClusterByGenesisHash,
  getKnownCluster,
  isDevnet,
  UnknownClusterError,
} from "@/entities/cluster";
import { createLogger, toError } from "@/shared/lib/logger";
import type { Wallet } from "@/utils";
import { StoppedError, throwIfStopped } from "@/utils/stopped";

import {
  CLOSED_PROGRAM_SENTENCE,
  fetchProgramStateWith,
  FOREIGN_ACCOUNT_SENTENCE,
  OWN_AUTHORITY_SENTENCE,
} from "../path";
import {
  BUFFER_METADATA_LEN,
  getCloseBufferInstruction,
  getCreateBufferInstructions,
  getDeployInstructions,
  getRegisterInstruction,
  getUpgradeInstruction,
  getWriteInstruction,
  PROGRAM_ACCOUNT_LEN,
} from "./instructions";
import { fetchRegistryOwnerWith } from "./registry";
import type { KoraTransport } from "./transport";
import { writeBufferWith } from "./writer";

const log = createLogger("deploy:kora-flow");

export const DEVNET_ONLY_SENTENCE = "Kora deploys run on devnet only.";

export const NOT_OWNER_SENTENCE =
  "Only the wallet that first deployed this program can upgrade it.";

export const CLOSED_BUFFER_LINE = "Closed the unfinished buffer.";

/** The sentence for a custom RPC whose network could not be read */
export const getNetworkUnreadSentence = (endpoint: string) =>
  `Could not tell which network ${endpoint} serves, so nothing was sent to the Kora paymaster. Check the RPC, or deploy with your own SOL.`;

export const EXPIRED_SENTENCE =
  "Devnet did not take the transaction before its blockhash expired, several times in a row. Try again, or deploy with your own SOL.";

/** The sentence for a final transaction whose outcome devnet did not tell */
export const getUnconfirmedSentence = (signature: string) =>
  `The Kora paymaster sent the deploy, but devnet has not confirmed it yet: ${signature}. Look it up in the explorer before deploying again.`;

/** A final transaction that was sent and may still land: the buffer is kept, and the outcome is not known */
export class KoraUnconfirmedError extends Error {
  override name = "KoraUnconfirmedError";

  constructor(readonly signature: string) {
    super(getUnconfirmedSentence(signature));
  }
}

/** How long a custom RPC's genesis read may take before the deploy is refused */
const CLUSTER_READ_MS = 15_000;

/** A blockhash is reused for this long: the writes are many, and a blockhash lives about a minute */
const BLOCKHASH_REUSE_MS = 20_000;

/** A signature is polled this often until it lands or its blockhash expires */
const CONFIRM_INTERVAL_MS = 500;

/** The longest a confirmation waits without learning whether the blockhash expired: an RPC that stops answering */
const CONFIRM_LIMIT_MS = 120_000;

/** Sends of one transaction, each with a fresh blockhash, before the run gives up on an expiring one */
const MAX_SEND_ATTEMPTS = 3;

/** What the flow reads and sends through: a connection with these calls */
export type KoraConnection = Pick<
  Connection,
  | "rpcEndpoint"
  | "getAccountInfo"
  | "getLatestBlockhash"
  | "getMinimumBalanceForRentExemption"
  | "getSignatureStatuses"
  | "getBlockHeight"
>;

/** What the flow asks of a wallet: its address, and a partial signature on a legacy transaction it does not pay for */
export type KoraWallet = Pick<Wallet, "publicKey" | "signTransaction">;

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
}

/** One deploy */
export interface KoraDeployInput {
  /** The grant's `user_id`, carried by every request */
  userId: string;
  /** The program id: a new one deploys it, one deployed through Kora upgrades it */
  programKeypair: Keypair;
  bytes: Uint8Array;
  /** Aborts the run: it closes its buffer and ends with a `StoppedError` */
  signal: AbortSignal;
}

/** `read`, or a rejection once `ms` pass */
const withinFor =
  (ms: number) =>
  <T>(read: Promise<T>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`no answer in ${ms / 1000} s`)),
        ms
      );
    });
    return Promise.race([read, timedOut]).finally(() => clearTimeout(timer));
  };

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

/** Sleeps `ms`, ending early once `signal` aborts */
const waitFor = (signal: AbortSignal) => (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });

/** A transaction handed to the deployer, with the last block height its blockhash is good for */
interface Sent {
  signature: string;
  lastValidBlockHeight: number;
}

/**
 * Wait until the cluster confirms a sent transaction, as `kora-deploy` does
 * after each send: the deployer answers once it sent, not once it landed.
 * Answers `expired` once the block height passes the blockhash's last valid
 * one with no status, so the transaction can no longer land; `undefined` once
 * `signal` aborts.
 *
 * @throws {Error} when the transaction failed
 * @throws {KoraUnconfirmedError} after {@link CONFIRM_LIMIT_MS} with neither
 * a status nor a block height past the expiry: the outcome is not known
 */
const confirmWith =
  (
    connection: Pick<KoraConnection, "getSignatureStatuses" | "getBlockHeight">
  ) =>
  (signal: AbortSignal) =>
  async (sent: Sent): Promise<"confirmed" | "expired" | undefined> => {
    const wait = waitFor(signal);
    const deadline = Date.now() + CONFIRM_LIMIT_MS;
    while (Date.now() < deadline) {
      if (signal.aborted) return undefined;
      let failure: string | undefined;
      try {
        const { value } = await connection.getSignatureStatuses([
          sent.signature,
        ]);
        const status = value[0];
        if (status?.err) failure = JSON.stringify(status.err);
        const level = status?.confirmationStatus;
        if (!failure && (level === "confirmed" || level === "finalized")) {
          return "confirmed";
        }
        if (!failure && !status) {
          const height = await connection.getBlockHeight();
          if (height > sent.lastValidBlockHeight) return "expired";
        }
      } catch (e) {
        log.debug("could not read a signature's status; reading it again", {
          context: { error: toError(e).message },
        });
      }
      if (failure) {
        throw new Error(`Transaction ${sent.signature} failed: ${failure}`);
      }
      await wait(CONFIRM_INTERVAL_MS);
    }
    if (signal.aborted) return undefined;
    throw new KoraUnconfirmedError(sent.signature);
  };

/** A transaction of the flow: what it runs, who signs it besides the payer and the wallet, and whether the wallet signs */
interface Step {
  instructions: TransactionInstruction[];
  /** Keypairs of the run: the buffer, the program */
  keypairs: Keypair[];
  /** The wallet is an owner signer of an instruction (Register, Upgrade) */
  isOwnerSigned: boolean;
}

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
 * It reports through `PgDeployRun.update`; the caller begins and resets the
 * run. Fixed dependencies come first so a caller binds them once.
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
    const { transport, connection, bufferConnection, wallet, onLine } = deps;
    const { userId, programKeypair, bytes, signal } = input;
    const stopLine = deployStoppedLine({ state: "none" });
    const checkStop = () => throwIfStopped(signal, stopLine);

    // Before any request to the deployer
    const network = await readEndpointNetwork(connection.rpcEndpoint);
    if (network === "unread") {
      throw new Error(getNetworkUnreadSentence(connection.rpcEndpoint));
    }
    if (network === "other") throw new Error(DEVNET_ONLY_SENTENCE);
    checkStop();

    const payer = await transport.getPayer();
    const program = programKeypair.publicKey;
    const state = await fetchProgramStateWith(connection)(program);
    if (state.kind === "closed") throw new Error(CLOSED_PROGRAM_SENTENCE);
    if (state.kind === "foreign") throw new Error(FOREIGN_ACCOUNT_SENTENCE);

    const isUpgrade = state.kind === "deployed";
    if (state.kind === "deployed") {
      if (!state.authority?.equals(payer)) {
        throw new Error(OWN_AUTHORITY_SENTENCE);
      }
      const owner = await fetchRegistryOwnerWith(connection)(program);
      if (!owner?.equals(wallet.publicKey)) throw new Error(NOT_OWNER_SENTENCE);
    }
    checkStop();

    /** The writes share a blockhash for {@link BLOCKHASH_REUSE_MS}; a transaction sent again takes a fresh one */
    let shared:
      | { blockhash: string; lastValidBlockHeight: number; at: number }
      | undefined;
    const fetchBlockhash = async (isFresh: boolean) => {
      const now = Date.now();
      if (!isFresh && shared && now - shared.at < BLOCKHASH_REUSE_MS) {
        return shared;
      }
      const latest = await connection.getLatestBlockhash();
      shared = { ...latest, at: now };
      return shared;
    };

    /** Build, sign with the keypairs and, when it owns an instruction, the wallet, and hand it to the deployer */
    const send = async (step: Step, isFresh: boolean): Promise<Sent> => {
      const { blockhash, lastValidBlockHeight } = await fetchBlockhash(isFresh);
      const transaction = new Transaction({
        feePayer: payer,
        recentBlockhash: blockhash,
      }).add(...step.instructions);
      if (step.keypairs.length > 0) transaction.partialSign(...step.keypairs);
      let signed = transaction;
      if (step.isOwnerSigned) {
        signed = await wallet.signTransaction(transaction);
        // A wallet may hand back a transaction of its own: the run's keypairs sign it again, with the same signatures
        if (step.keypairs.length > 0) signed.partialSign(...step.keypairs);
      }
      // The payer's signature slot stays empty: the deployer fills it
      const base64 = signed
        .serialize({ requireAllSignatures: false, verifySignatures: false })
        .toString("base64");
      const signature = await transport.signAndSend(base64, userId);
      return { signature, lastValidBlockHeight };
    };

    /**
     * Send `step` and wait until it lands, sending it again with a fresh
     * blockhash when the last one expired, up to {@link MAX_SEND_ATTEMPTS}
     * times. `onSent` runs before each send's answer, since a send whose
     * answer is lost may still land.
     */
    const sendConfirmedWith =
      (confirmSignal: AbortSignal) =>
      async (step: Step, onSent: () => void) => {
        const confirmStep = confirmWith(connection)(confirmSignal);
        for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt++) {
          onSent();
          const sent = await send(step, true);
          const outcome = await confirmStep(sent);
          if (outcome !== "expired") return sent.signature;
          log.info("a transaction's blockhash expired before it landed", {
            context: { signature: sent.signature, attempt },
          });
          throwIfStopped(confirmSignal, stopLine);
        }
        throw new Error(EXPIRED_SENTENCE);
      };

    const buffer = Keypair.generate();
    /** Set before the create is sent: a create whose answer is lost may still land */
    let bufferMayExist = false;
    let isConsumed = false;

    const closeBuffer = async () => {
      try {
        // A create that never landed leaves nothing to close
        const held = await connection.getAccountInfo(buffer.publicKey);
        if (!held) return;
        // The run's stop must not cut the close short
        await sendConfirmedWith(new AbortController().signal)(
          {
            instructions: [
              getCloseBufferInstruction({ buffer: buffer.publicKey, payer }),
            ],
            keypairs: [buffer],
            isOwnerSigned: false,
          },
          () => undefined
        );
        onLine(CLOSED_BUFFER_LINE);
      } catch (e) {
        // The paymaster's SOL stays in the buffer: the team must hear of it
        log.error("could not close the unfinished buffer", {
          report: true,
          context: {
            buffer: buffer.publicKey.toBase58(),
            error: toError(e).message,
          },
        });
      }
    };

    try {
      PgDeployRun.update({ step: "buffer", percent: 0, upgrade: isUpgrade });

      const bufferLamports = await connection.getMinimumBalanceForRentExemption(
        BUFFER_METADATA_LEN + bytes.length
      );
      await sendConfirmedWith(signal)(
        {
          instructions: getCreateBufferInstructions({
            payer,
            buffer: buffer.publicKey,
            lamports: bufferLamports,
            programLen: bytes.length,
          }),
          keypairs: [buffer],
          isOwnerSigned: false,
        },
        () => {
          bufferMayExist = true;
        }
      );
      checkStop();

      PgDeployRun.update({ step: "write", percent: 0 });
      /** The last valid block height of each write's blockhash, for the writer's confirmation */
      const writes = new Map<string, number>();
      const confirmWrite = confirmWith(connection)(signal);
      await writeBufferWith({
        send: async (chunk) => {
          const sent = await send(
            {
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
            },
            false
          );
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
            await bufferConnection.getAccountInfo(buffer.publicKey)
          )?.data,
        onProgress: (written, total) =>
          PgDeployRun.update({
            step: "write",
            percent: Math.floor((100 * written) / total),
          }),
        signal,
      })(bytes);
      checkStop();

      PgDeployRun.update({ step: "deploy", percent: 100 });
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
                programLamports:
                  await connection.getMinimumBalanceForRentExemption(
                    PROGRAM_ACCOUNT_LEN
                  ),
                maxDataLen: bytes.length,
              }),
              getRegisterInstruction({
                payer,
                program,
                owner: wallet.publicKey,
              }),
            ],
            keypairs: [programKeypair, buffer],
            isOwnerSigned: true,
          };
      // A stop now cannot undo what the deployer sent: wait for what it did
      const signature = await sendConfirmedWith(new AbortController().signal)(
        finalStep,
        () => undefined
      );
      isConsumed = true;

      return {
        signature,
        // The paymaster paid: the wallet spent nothing
        cost: 0,
        upgraded: isUpgrade,
        path: "kora",
        cluster: DEVNET,
      };
    } catch (e) {
      // An unconfirmed final transaction may still take the buffer: keep it
      const mayBeConsumed = e instanceof KoraUnconfirmedError;
      if (bufferMayExist && !isConsumed && !mayBeConsumed) await closeBuffer();
      if (signal.aborted && !(e instanceof StoppedError) && !mayBeConsumed) {
        throw new StoppedError(stopLine, { cause: e });
      }
      throw e;
    }
  };
