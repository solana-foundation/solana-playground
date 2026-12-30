import type {
  DeployPath,
  DeployResult,
  FundingFailure,
} from "@/entities/deploy-run";
import {
  DeployCancelledError,
  DeployFundingError,
  PgDeployRun,
} from "@/entities/deploy-run";
import type { StoppedBuffer } from "@/entities/deploy-stop";
import {
  bufferLeftLine,
  closeBuffersCommandFor,
  deployStoppedLine,
  readBufferUrlFor,
} from "@/entities/deploy-stop";
import { faucetClosedLineFor, isFaucetClosed } from "@/shared/lib/faucet";
import { createLogger, toError } from "@/shared/lib/logger";
import { networkHold } from "@/widgets/status";

import { PgSession } from "../../features/auth";
import type { SyncOrAsync, Wallet } from "../../utils";
import {
  PgCommand,
  PgCommon,
  PgConnection,
  PgExplorer,
  PgGlobal,
  PgProgramInfo,
  PgTerminal,
  PgTx,
  PgView,
  PgWallet,
  PgWeb3,
} from "../../utils";
import { StoppedError, throwIfStopped } from "../../utils/stopped";
import { TerminalLineError } from "../../utils/terminal/line-error";
import {
  getAirdropEndpoint,
  isFaucetKnownClosed,
} from "../airdrop/closed-faucet";
import { isAirdropSignInGated } from "../airdrop/sign-in-gate";
import { withAirdropVia } from "../airdrop/via";
import { isBuildRefused } from "../build/refused-build";
import { checkWallet } from "../checks";
import { createCmd } from "../create";
import { airdropTopUp } from "./airdrop-top-up";
import { BpfLoaderUpgradeable } from "./bpf-loader-upgradeable";
import { checkNotMainnet, refuseMainnet } from "./check-not-mainnet";
import { DeployUnknownError } from "./deploy-unknown";
import { fetchDeployableBytesFor } from "./deployable-bytes";
import { sendFinalFor } from "./landed";
import { NetworkRefusedError } from "./network-refused";
import { forgetOpenBuffer, recordOpenBuffer } from "./open-buffers";
import { refusedWriteLine } from "./refused-write";

const log = createLogger("commands:deploy");

/**
 * The airdrop confirms on the cluster's own RPC, which can run ahead of the
 * selected one. Waits until the selected RPC reads more than `before` for the
 * wallet, so the balance the run's cost is measured from includes the airdrop.
 * Gives up after a few seconds and goes on: the buffer's own retries cover a
 * longer lag, and a cost read before the funds show would only be understated.
 */
const FUNDS_WAIT_TRIES = 6;
const FUNDS_WAIT_MS = 1000;

const waitForFundsOn =
  (connection: PgWeb3.Connection) =>
  async (address: PgWeb3.PublicKey, before: number) => {
    for (let tries = 0; tries < FUNDS_WAIT_TRIES; tries++) {
      try {
        if ((await connection.getBalance(address)) > before) return;
      } catch (e) {
        log.warn("could not read the balance after the airdrop", {
          context: { error: e instanceof Error ? e.message : String(e) },
        });
        return;
      }
      await PgCommon.sleep(FUNDS_WAIT_MS);
    }
  };

const reclaimRejectedLineFor = (readBufferUrl: string | undefined) =>
  `${PgTerminal.error("Reclaim rejected.")} Run \`${closeBuffersCommandFor(
    readBufferUrl
  )}\` to close unused buffer accounts and reclaim SOL.`;

/**
 * Where the one deploy stands: none, in its last checks, checked and about to
 * start, or running, with the path it takes once that is known. A second
 * `deploy` reads it, so it never changes who pays for the first.
 */
type DeployTurn =
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "checked" | "running"; path: DeployPath };

let turn: DeployTurn = { kind: "none" };

const DEPLOY_STARTING_SENTENCE =
  "Another deploy is starting; nothing was deployed.";

const KORA_NO_PAUSE_LINE =
  "A Kora deploy can't be paused, so it goes on. Press Stop to end it.";

/**
 * Take the deploy's path, then check the program for it: a Kora program's
 * authority is the paymaster, not the wallet. A fresh start only, one at a
 * time; the same command pauses and resumes a run under way.
 */
async function checkPathAndProgram(tokens: readonly string[] | undefined) {
  if (PgGlobal.deployState !== "ready") return;
  if (turn.kind === "checking") {
    throw new TerminalLineError(DEPLOY_STARTING_SENTENCE);
  }
  turn = { kind: "checking" };
  try {
    const path = await fetchDeployPath(tokens);
    await checkProgramFor(path);
    turn = { kind: "checked", path };
  } catch (e) {
    turn = { kind: "none" };
    throw e;
  }
}

const fetchDeployPath = async (tokens: readonly string[] | undefined) => {
  // Loaded here, by every fresh start: the slice's whole entry comes with it,
  // and a page that never deploys should not load it
  const { getFlaggedPath, resolveDeployPath } = await import("./deploy-path");
  const { path } = await resolveDeployPath(getFlaggedPath(tokens));
  return path;
};

/** Pause the run under way. A Kora run has no pause: its transactions expire while it waits */
const pauseRun = () => {
  if (turn.kind === "running" && turn.path === "kora") {
    PgTerminal.println(PgTerminal.info(KORA_NO_PAUSE_LINE));
    return;
  }
  PgGlobal.update({ deployState: "paused" });
};

export const deploy = createCmd({
  name: "deploy",
  description: "Deploy your program",
  needsConnection: true,
  // Plain objects, not `createOptions`: no short form is wanted
  options: [
    {
      name: "kora",
      description: "Deploy free through the Kora paymaster (devnet)",
    },
    {
      name: "own-sol",
      description: "Deploy with your own SOL, not through Kora",
    },
  ],
  // Mainnet first: refused before the wallet question and before any send
  preChecks: [checkNotMainnet, checkNetwork, checkWallet, checkPathAndProgram],
  stoppable: true,
  handle: async ({ signal, lockStop }): Promise<DeployResult | undefined> => {
    switch (PgGlobal.deployState) {
      case "ready":
        PgGlobal.update({ deployState: "loading" });
        break;
      case "loading":
        pauseRun();
        return;
      case "paused":
        PgGlobal.update({ deployState: "loading" });
        return;
      case "cancelled":
        throw new Error("Deployment has been cancelled.");
    }

    const path = turn.kind === "checked" ? turn.path : "own_sol";
    turn = { kind: "running", path };

    PgView.setMainSecondaryProgress(0.1);
    PgTerminal.println(
      `${PgTerminal.info(
        "Deploying..."
      )} This could take a while depending on the program size and network conditions.`
    );

    PgDeployRun.begin();
    // The deploy signs with the account it started with: hold the wallet's
    // accounts, so the Wallet window and the chip cannot change them meanwhile
    const releaseAccount = PgWallet.holdSwitch();
    try {
      const startTime = performance.now();
      const result =
        path === "kora"
          ? await (
              await import("./deploy-kora")
            ).processKoraDeploy(lockStop, signal)
          : await processDeploy(lockStop, signal);
      const timePassed = (performance.now() - startTime) / 1000;
      PgTerminal.println(
        `${PgTerminal.success(
          "Deployment successful."
        )} Completed in ${PgCommon.formatSeconds(timePassed)}.`
      );
      return result;
    } finally {
      turn = { kind: "none" };
      releaseAccount();
      PgView.setMainSecondaryProgress(0);
      PgDeployRun.reset();
      PgGlobal.update({ deployState: "ready" });
    }
  },
});

/**
 * End a deploy before it asks the faucet, when the network changed since it
 * started: the airdrop funds the network selected now, while the run sends
 * on its own
 */
function throwIfNetworkChanged(connection: typeof PgConnection.current) {
  // A commitment change makes a new connection to the same endpoint
  if (PgConnection.current.rpcEndpoint !== connection.rpcEndpoint) {
    throw new Error(
      "The network changed during the deploy, so an airdrop would fund another network. Deploy again."
    );
  }
}

/**
 * Refuses a deploy the status says cannot reach the network, wherever it was
 * asked for: the stage's pill is held, but the assistant's tool, the file menu
 * and the terminal all come through here. Only a fresh start is refused: the
 * same command pauses and resumes a run under way.
 */
function checkNetwork() {
  if (PgGlobal.deployState !== "ready") return;
  const hold = networkHold(
    {
      name: PgConnection.cluster ?? "unknown",
      isConnected: PgConnection.isConnected,
      slotStalled: PgConnection.isClusterDown,
    },
    navigator.onLine
  );
  if (hold)
    throw new NetworkRefusedError(`${hold}. Deploy waits for the network.`);
}

/** Check whether the state is valid for a deployment on `path`. */
async function checkProgramFor(path: DeployPath) {
  if (!PgProgramInfo.uuid && !PgProgramInfo.importedProgram?.bytes.length) {
    PgTerminal.println(PgTerminal.warning("Warning: Program is not built."), {
      noColor: true,
    });
    await PgCommand.build.execute();
  } else if (
    isBuildRefused(PgExplorer.currentWorkspaceId) &&
    !PgProgramInfo.importedProgram?.bytes.length
  ) {
    // The saved verdict may be a pass for the code before an edit; deploying
    // now would upload that binary. A second refusal throws and stops here
    PgTerminal.println(
      PgTerminal.warning(
        "Warning: Your last build was refused before it ran. Building the current sources first."
      ),
      { noColor: true }
    );
    await PgCommand.build.execute();
  }

  // The server keeps the previous program binary after a failed compilation, so
  // /deploy would silently return the stale binary. Ask the user about whether
  // to proceed with the deployment using the server-cached binary.
  if (
    PgProgramInfo.lastBuildFailed &&
    !PgProgramInfo.importedProgram?.bytes.length
  ) {
    // A caller with its own answers (the Deploy stage) asks in its own UI
    const answers = PgDeployRun.answers;
    if (answers) {
      if (!(await answers.confirmStaleBuild())) {
        throw new DeployCancelledError();
      }
    } else {
      PgTerminal.println(
        PgTerminal.warning(
          "Warning: Your last build failed. Deploying now will upload the last successful build, not the current sources."
        ),
        { noColor: true }
      );
      const term = await PgTerminal.get();
      const proceed = await term.waitForInput(
        "Deploy the previously built binary anyway?",
        { confirm: true, default: "no" }
      );
      if (!proceed) throw new DeployCancelledError();
    }
  }

  if (!PgProgramInfo.pk) {
    throw new Error(
      "Program ID not found. Build the program first: the build creates its keypair."
    );
  }

  if (!PgProgramInfo.onChain) {
    throw new Error(
      "Could not fetch on-chain data. Try using a different RPC provider with 'solana config set -u <RPC_URL>' command."
    );
  }

  // The Kora deploy checks the keypair of a first deploy and the registry's
  // owner of an upgrade itself; the authority is the paymaster
  if (path === "kora") return;

  checkOwnSolProgram({
    pk: PgProgramInfo.pk,
    onChain: PgProgramInfo.onChain,
  });
}

/** Check that the wallet can deploy or upgrade the program with own SOL */
function checkOwnSolProgram(program: {
  pk: NonNullable<typeof PgProgramInfo.pk>;
  onChain: NonNullable<typeof PgProgramInfo.onChain>;
}) {
  const { pk, onChain } = program;
  if (!onChain.deployed) {
    if (!PgProgramInfo.kp) {
      throw new Error(
        "Initial deployment needs a keypair but you've only provided a public key."
      );
    }

    if (!PgProgramInfo.kp.publicKey.equals(pk)) {
      throw new Error(
        `Entered program ID doesn't match the program ID derived from program's keypair.
You can fix this in 3 different ways:

1. Remove the custom program ID from Program ID
2. Import the program keypair for the current program ID
3. Create a new program keypair`
      );
    }
  }

  if (!onChain.upgradable) {
    throw new Error("The program is not upgradable.");
  }

  const authority = onChain.authority;
  if (!authority) return;
  const address = PgWallet.current!.publicKey;
  if (!authority.equals(address)) {
    throw new Error(`You don't have the authority to upgrade this program.
Program ID: ${pk}
Program authority: ${authority}
Your address: ${address}`);
  }
}

/** What an upgrade's final transaction needs of the current program: its id */
const getUpgradeTarget = () => {
  const { pk } = PgProgramInfo;
  if (!pk) throw new Error("The program ID was not found");
  return { programExists: true as const, pk };
};

/** What a first deploy's final transaction needs of the current program: its keypair */
const getFirstDeployTarget = () => {
  const { kp } = PgProgramInfo;
  if (!kp) throw new Error("The program keypair was not found");
  return { programExists: false as const, kp };
};

/**
 * Deploy the current program.
 *
 * @param lockStop called once the final deploy or upgrade begins, which
 * cannot stop
 * @param signal a stop ends the deploy while it funds the wallet or writes
 * the buffer (Spec 03's Cancel): at the next transaction, or between chunks
 */
const processDeploy = async (
  lockStop: () => void,
  signal: AbortSignal
): Promise<DeployResult> => {
  // Decide whether it's an initial deployment or an upgrade and calculate
  // how much SOL user needs before creating the buffer. The run keeps this
  // connection and what the program info says about its network: a network
  // change from here on must not split it across two networks, so the binary
  // is checked on this connection too.
  // Taken together, before any network read: a network change during one
  // refreshes the program info for the other network, and a project opened
  // meanwhile replaces it, which must not give this binary another program's id.
  const connection = PgConnection.current;
  const onChain = PgProgramInfo.onChain;
  if (!onChain) throw new Error("Failed to get on-chain program info");
  const target = onChain.deployed ? getUpgradeTarget() : getFirstDeployTarget();
  const imported = PgProgramInfo.importedProgram?.bytes;
  const programBytes = await fetchDeployableBytesFor(
    connection,
    // With neither, `checkProgram` built the program first
    imported ? { imported } : { uuid: PgProgramInfo.uuid! }
  );
  const programLen = programBytes.length;

  // The signer the run starts with, kept to its end: a wallet that connects
  // meanwhile must not take over the remaining steps
  const wallet = PgWallet.current!;
  const [pgWallet, standardWallet] = wallet.isPg
    ? [wallet, null]
    : [PgWallet.create(PgWallet.accounts[0]), wallet];

  const { programExists } = target;
  // Again on the run's own connection, before any send: the network can move
  // to mainnet while the pre-checks' wallet question waits (HOO-2728). Read
  // from its endpoint, so the record files under the network it went to.
  const cluster = await refuseMainnet(connection.rpcEndpoint);
  // The platform RPC does not return fresh buffers
  const bufferConnection = PgConnection.getReadBufferConnection(connection);
  const readBufferUrl = readBufferUrlFor(connection)(bufferConnection);
  const sendAndConfirmTxWithRetries =
    sendAndConfirmTxWithRetriesFor(connection);
  // No extend comes first: `Upgrade` resizes the program data from the
  // buffer's rent (SIMD-0433), so the buffer's rent covers a larger binary
  const [userBalance, bufferBalance] = await Promise.all([
    connection.getBalance(wallet.publicKey),
    connection.getMinimumBalanceForRentExemption(
      PgWeb3.BpfLoaderUpgradeableProgram.getBufferAccountSize(programLen)
    ),
  ]);

  // Nothing is sent yet; a stop here leaves nothing behind
  throwIfStopped(signal, deployStoppedLine({ state: "none" }));

  PgDeployRun.update({ upgrade: programExists });
  if (userBalance < bufferBalance) {
    throwIfNetworkChanged(connection);
    const formatBalance = (lamports: number) => {
      return PgWeb3.lamportsToSol(lamports).toFixed(2);
    };

    const msg = `${
      programExists ? "Upgrading" : "Initial deployment"
    } requires ${formatBalance(bufferBalance)} SOL but you have ${formatBalance(
      userBalance
    )} SOL.\n${
      programExists
        ? "This is only a temporary cost; most of the funds will be returned when the upgrade completes."
        : "This is the cost to store the program on-chain. You can reclaim the funds by closing the program later."
    }`;
    const airdropAmount = PgConnection.getAirdropAmount();
    const answers = PgDeployRun.answers;
    const shortWith = (cause: string | null) => (reason: FundingFailure) =>
      new DeployFundingError({
        reason,
        balance: userBalance,
        needed: bufferBalance,
        address: wallet.publicKey.toBase58(),
        cause,
      });
    // eslint-disable-next-line unicorn/no-null -- `detail.cause` is `null` when the faucet said nothing, as the funding card reads it
    const short = shortWith(null);
    if (typeof airdropAmount !== "number") {
      if (answers) throw short("no_faucet");
      throw new Error(msg);
    }
    // The faucet answered closed this session: the top-up points to the web
    // faucet without asking it again (the `airdrop` command still asks)
    const closedFaucetLine =
      PgConnection.cluster && isFaucetKnownClosed(getAirdropEndpoint())
        ? faucetClosedLineFor(PgConnection.cluster)(wallet.publicKey.toBase58())
        : undefined;

    if (answers) {
      // The stage asks nothing. Only a public faucet needs a session
      // (`isAirdropSignInGated`, as the airdrop's own pre-check); the reason
      // is read here, not from that check's message. Signing in from the
      // card is the user's request for SOL, so it comes first.
      if (isAirdropSignInGated(PgConnection.cluster) && !PgSession.get()) {
        throw short("signed_out");
      }
      // Without automatic airdrop the stage stops at its funding card, and
      // only the card's "Request airdrop" press spends faucet quota
      if (!answers.airdrop) throw short("airdrop_off");
      if (closedFaucetLine) throw shortWith(closedFaucetLine)("airdrop_failed");
      PgTerminal.println(PgTerminal.warning(`Warning: ${msg}`), {
        noColor: true,
      });
      throwIfStopped(signal, deployStoppedLine({ state: "none" }));
    } else {
      const term = await PgTerminal.get();
      term.println(PgTerminal.warning(`Warning: ${msg}`), { noColor: true });
      throwIfStopped(signal, deployStoppedLine({ state: "none" }));
      if (closedFaucetLine) throw new TerminalLineError(closedFaucetLine);
      // A stop while the question is open answers it, as "no" would; the
      // check below then ends the deploy as stopped, before any SOL moves
      const answerNo = () => {
        term.executeFromStr("no").catch((e: unknown) => {
          log.error(e, { context: { action: "answer the airdrop on stop" } });
        });
      };
      signal.addEventListener("abort", answerNo, { once: true });
      let confirmed;
      try {
        confirmed = await term.waitForInput(
          "You don't have enough SOL to complete the deployment. Would you like to request an airdrop?",
          { confirm: true, default: "yes" }
        );
      } finally {
        signal.removeEventListener("abort", answerNo);
      }
      throwIfStopped(signal, deployStoppedLine({ state: "none" }));
      if (!confirmed) throw new Error("Insufficient balance");
    }

    // Request only what the deployment is missing, not the cluster's
    // full faucet default (100 SOL on localnet)
    const amount = airdropTopUp(
      PgWeb3.lamportsToSol(bufferBalance - userBalance),
      airdropAmount
    );
    // The questions above may have waited for an answer
    throwIfNetworkChanged(connection);
    PgDeployRun.update({ funds: true, step: "funding" });
    try {
      await withAirdropVia(
        () => PgCommand.airdrop.execute(amount.toString()),
        "deploy"
      );
    } catch (e) {
      if (!answers) throw e;
      // The stage shows the faucet's answer on its card; the error and its
      // stack go to the logs, where a faucet regression can be found. A
      // closed faucet is expected: a warning, never a report, and without
      // the line, which carries the wallet's address
      if (e instanceof TerminalLineError && isFaucetClosed(e.message)) {
        log.warn("The faucet is closed", {
          context: { what: "stage deploy airdrop" },
        });
      } else {
        log.error(e, {
          report: true,
          context: { what: "stage deploy airdrop" },
        });
      }
      throw shortWith(e instanceof Error ? e.message : String(e))(
        "airdrop_failed"
      );
    }
    await waitForFundsOn(connection)(wallet.publicKey, userBalance);
  }

  // What the run costs is measured from here on, so an airdrop above is not
  // counted as spent. A standard wallet hands SOL to the Playground wallet,
  // which then pays: the cost is what both spent together.
  const payers = standardWallet
    ? [standardWallet.publicKey, pgWallet.publicKey]
    : [wallet.publicKey];
  const spendable = async () => {
    const balances = await Promise.all(
      payers.map((pk) => connection.getBalance(pk))
    );
    return balances.reduce((sum, b) => sum + b, 0);
  };
  const balanceBefore = await spendable();
  PgDeployRun.update({ step: "buffer" });

  // What a standard wallet sends the Playground wallet; extra 0.1 SOL for fees
  // (doesn't have to get used)
  const funding = bufferBalance + PgWeb3.solToLamports(0.1);

  // What the Playground wallet holds before a standard wallet sends it SOL:
  // anything over it at the end goes back (`returnLeftover`)
  const returnLeftover = standardWallet
    ? leftoverReturnFor({
        from: pgWallet,
        to: standardWallet,
        before: await connection.getBalance(pgWallet.publicKey),
        funded: funding,
        connection,
        sendAndConfirmTxWithRetries,
      })
    : async () => {};

  try {
    // If deploying from a standard wallet, transfer the required lamports for
    // deployment to the first playground wallet, which allows to deploy without
    // asking for approval.
    if (standardWallet) {
      throwIfStopped(signal, deployStoppedLine({ state: "none" }));
      const requiredBalance = funding;
      const transferIx = PgWeb3.SystemProgram.transfer({
        fromPubkey: standardWallet.publicKey,
        toPubkey: pgWallet.publicKey,
        lamports: requiredBalance,
      });
      PgDeployRun.update({ approval: { wallet: standardWallet.name, n: 1 } });
      try {
        await sendAndConfirmTxWithRetries(
          () => PgTx.send(transferIx, { wallet: standardWallet, connection }),
          async () =>
            (await connection.getBalance(standardWallet.publicKey)) <
            userBalance - requiredBalance
        );
      } finally {
        // eslint-disable-next-line unicorn/no-null -- no approval is asked any more
        PgDeployRun.update({ approval: null });
      }
    }

    // Funding is done; a stop here leaves no buffer
    throwIfStopped(signal, deployStoppedLine({ state: "none" }));
  } catch (e) {
    // No buffer exists yet: what the standard wallet sent goes back now
    await returnLeftover();
    throw e;
  }

  const bufferKp = PgWeb3.Keypair.generate();
  const bufferAddress = bufferKp.publicKey.toBase58();
  // The loader takes a buffer's close from its authority: the Playground
  // wallet, until `setBufferAuthority` below hands it to the standard wallet
  let bufferAuthority: Wallet = pgWallet;
  const recordBuffer = () =>
    recordOpenBuffer({
      address: bufferAddress,
      authority: bufferAuthority.publicKey.toBase58(),
      endpoint: connection.rpcEndpoint,
      cluster,
      at: new Date().toISOString(),
    });
  // Recorded before it exists, so the rent a closed tab or a failed close
  // leaves behind stays on record for a reclaim (none reads it yet)
  await recordBuffer();
  // Whether the buffer surely exists, and whether its end is already decided:
  // by a stop, a cancel, a failed load or an unknown outcome
  let isBufferCreated = false;
  let isBufferSettled = false;
  // Set once the final transaction is tried: the program to check when the
  // buffer then reads as missing
  let triedProgram: string | undefined;

  /**
   * Who may close the buffer now, read from the buffer itself: a
   * `setBufferAuthority` can land while its confirmation fails, and then the
   * standard wallet holds the close although the deploy never learned it. A
   * change is recorded, so a later reclaim signs with the right wallet.
   */
  const closeSigner = async (): Promise<Wallet> => {
    if (!standardWallet) return pgWallet;
    try {
      const account = await bufferConnection.getAccountInfo(bufferKp.publicKey);
      const named = account?.data.slice(5, 37);
      const holder = [standardWallet, pgWallet].find((w) =>
        named?.equals(w.publicKey.toBuffer())
      );
      if (holder && holder !== bufferAuthority) {
        bufferAuthority = holder;
        await recordBuffer();
      }
    } catch (e) {
      log.warn("could not read the buffer's authority", {
        context: { error: String(e) },
      });
    }
    return bufferAuthority;
  };

  /**
   * Close the buffer, or name what it still holds when the close fails. Only
   * a confirmed close is forgotten: a buffer that reads as missing after a
   * failed one may still hold its SOL, so it stays on record like a kept one.
   */
  const closeOrKeep = async (action: string): Promise<StoppedBuffer> => {
    const unseen: StoppedBuffer = {
      state: "unseen",
      address: bufferAddress,
      program: triedProgram,
      readBufferUrl,
    };
    let left: StoppedBuffer;
    try {
      const signer = await closeSigner();
      // The standard wallet holds the buffer once it was handed over, so the
      // close asks it once more, named like its two deploy approvals
      if (signer === standardWallet) {
        PgDeployRun.update({
          approval: { wallet: standardWallet.name, n: "close" },
        });
      }
      let isMissing = false;
      try {
        await sendAndConfirmTxWithRetries(
          () =>
            BpfLoaderUpgradeable.closeBuffer(bufferKp.publicKey, {
              wallet: signer,
              connection,
            }),
          // Ends the retries, as closing it again cannot tell more
          async () => {
            isMissing = !(await bufferConnection.getAccountInfo(
              bufferKp.publicKey
            ));
            return isMissing;
          }
        );
      } finally {
        // eslint-disable-next-line unicorn/no-null -- no approval is asked any more
        PgDeployRun.update({ approval: null });
      }
      left = isMissing ? unseen : { state: "closed" };
    } catch (e) {
      // The line names the buffer, the SOL it holds and how to reclaim it
      // by hand
      log.error(e, {
        report: true,
        context: { action, buffer: bufferAddress },
      });
      const lamports = await keptLamportsOn(bufferConnection)(
        bufferKp.publicKey
      );
      // A live buffer is rent-exempt, so 0 is an account the RPC does not
      // show: closed with its confirmation lost, or one it is behind on
      if (lamports === 0) {
        left = unseen;
      } else {
        const sol =
          lamports === undefined ? undefined : PgWeb3.lamportsToSol(lamports);
        left = {
          state: "kept",
          address: bufferAddress,
          sol,
          readBufferUrl,
        };
      }
    }
    if (left.state === "closed") await forgetOpenBuffer(bufferAddress);
    return left;
  };

  /** End a stopped deploy, closing its buffer so its SOL comes back */
  const stopWithBuffer = async () => {
    isBufferSettled = true;
    const left = await closeOrKeep("close the buffer on stop");
    return new StoppedError(deployStoppedLine(left));
  };

  /**
   * Ask whether to close the buffer and reclaim its SOL, after `heading`. The
   * answer settles the buffer: a rejected reclaim keeps it on record, and a
   * question that never got its answer falls to the failure close.
   */
  const offerReclaim = async (heading: string, action: string) => {
    const term = await PgTerminal.get();
    // A stop while the question is open answers it, as "no" would
    const answerNo = () => {
      term.executeFromStr("no").catch((e: unknown) => {
        log.error(e, { context: { action: "answer the reclaim on stop" } });
      });
    };
    signal.addEventListener("abort", answerNo, { once: true });
    let shouldCloseBufferAccount;
    try {
      shouldCloseBufferAccount = await term.waitForInput(
        `${heading} Would you like to close the buffer account and reclaim SOL?`,
        { confirm: true, default: "yes" }
      );
    } finally {
      signal.removeEventListener("abort", answerNo);
    }
    isBufferSettled = true;
    let msg;
    if (shouldCloseBufferAccount) {
      const left = await closeOrKeep(action);
      msg =
        left.state === "closed"
          ? PgTerminal.success("Reclaim successful.")
          : bufferLeftLine(left);
    } else {
      msg = reclaimRejectedLineFor(readBufferUrl);
    }

    term.println(msg);
  };

  /**
   * After a failed load: a caller with its own answers (the Deploy stage)
   * shows no terminal question, so its buffer is closed unasked, and a buffer
   * it could not close is named in the error the stage shows
   * @returns the error the load fails with
   */
  const reclaimAfterFailedLoad = async (loadError: unknown) => {
    const heading = PgTerminal.error("Writing the program failed.");
    if (!PgDeployRun.answers) {
      await offerReclaim(heading, "close the buffer after a failed load");
      return loadError;
    }
    isBufferSettled = true;
    const left = await closeOrKeep("close the buffer after a failed load");
    if (left.state === "closed") {
      PgTerminal.println(
        `${heading} ${PgTerminal.success("Reclaim successful.")}`
      );
      return loadError;
    }
    return new Error(`${toError(loadError).message} ${bufferLeftLine(left)}`, {
      cause: loadError,
    });
  };

  /**
   * After a failure the buffer is closed as on a stop: left open, it held the
   * whole program's rent at an address shown nowhere. A close racing a deploy
   * still in flight is safe, as both consume the buffer.
   */
  const closeAfterFailure = async () => {
    if (isBufferSettled) return;
    // Read first: with preflight off, a close of an account already gone
    // lands as a failed transaction, and costs its fee
    let account;
    try {
      account = await bufferConnection.getAccountInfo(bufferKp.publicKey);
    } catch (e) {
      log.error(e, {
        context: { action: "read the buffer after a failed deploy" },
      });
      // An account that cannot be read is named, never closed blind, unless
      // it surely exists
      if (!isBufferCreated) {
        PgTerminal.println(
          bufferLeftLine({
            state: "unknown",
            address: bufferAddress,
            readBufferUrl,
          })
        );
        return;
      }
      account = true;
    }
    if (!account) {
      // A create that failed every retry most likely made no account. One
      // that lands later still holds rent, so the record stays and nothing
      // is said
      if (!isBufferCreated) return;
      // No proof that it is gone, so the record stays
      PgTerminal.println(
        bufferLeftLine({
          state: "unseen",
          address: bufferAddress,
          program: triedProgram,
          readBufferUrl,
        })
      );
      return;
    }
    const left = await closeOrKeep("close the buffer after a failed deploy");
    PgTerminal.println(bufferLeftLine(left));
  };

  let signature: string;
  try {
    // Create buffer
    await sendAndConfirmTxWithRetries(
      async () => {
        return await BpfLoaderUpgradeable.createBuffer(
          bufferKp,
          bufferBalance,
          programLen,
          { wallet: pgWallet, connection }
        );
      },
      async () => {
        const bufferAcc = await bufferConnection.getAccountInfo(
          bufferKp.publicKey
        );
        return !!bufferAcc;
      }
    );
    isBufferCreated = true;

    // Load buffer
    PgDeployRun.update({ step: "write", percent: 0 });
    const loadBufferResult = await loadBufferWithControl(
      signal,
      bufferKp.publicKey,
      programBytes,
      {
        wallet: pgWallet,
        connection,
        onWrite: (current, total) => {
          const percent = (current / total) * 100;
          PgView.setMainSecondaryProgress(percent);
          PgDeployRun.update({ percent: Math.floor(percent) });
        },
        onMissing: (missingCount) => {
          PgTerminal.println(
            PgTerminal.warning(
              `Warning: ${missingCount} ${PgCommon.makePlural(
                "transaction",
                missingCount
              )} not confirmed, retrying...`
            ),
            { noColor: true }
          );
        },
        onRateLimit: (retryAfter, reason) => {
          PgTerminal.println(
            PgTerminal.warning(
              `Warning: Reached rate-limits (${reason}), waiting (${PgCommon.formatSeconds(
                retryAfter
              )})...`
            ),
            { noColor: true }
          );
        },
        onRefusal: (message) => {
          PgTerminal.println(PgTerminal.warning(refusedWriteLine(message)), {
            noColor: true,
          });
        },
      }
    ).catch(async (e: unknown) => {
      if (signal.aborted) throw await stopWithBuffer();
      // The buffer already holds the program's rent: give it back before the
      // load's failure stands
      let failure = e;
      try {
        failure = await reclaimAfterFailedLoad(e);
      } catch (closing) {
        // An unsettled buffer is still closed by the failure close
        log.error(closing, {
          report: true,
          context: {
            action: "close the buffer after a failed load",
            buffer: bufferAddress,
          },
        });
      }
      throw failure;
    });
    if (loadBufferResult.cancelled) {
      // Stopped: no questions, the buffer is closed
      if (signal.aborted) throw await stopWithBuffer();
      await offerReclaim(
        PgTerminal.warning("Cancelled deployment."),
        "close the buffer on cancel"
      );
      throw new Error("Deployment cancelled");
    }

    // A stop that came as the last chunk landed still ends here; from here the
    // deploy finishes, since its last transactions cannot stop
    if (signal.aborted) throw await stopWithBuffer();
    lockStop();

    // If deploying from a standard wallet, transfer the buffer authority
    // to the standard wallet before deployment, otherwise it doesn't
    // pass on-chain checks.
    if (standardWallet) {
      await sendAndConfirmTxWithRetries(
        async () => {
          return await BpfLoaderUpgradeable.setBufferAuthority(
            bufferKp.publicKey,
            standardWallet.publicKey,
            { wallet: pgWallet, connection }
          );
        },
        async () => {
          const bufferAcc = await bufferConnection.getAccountInfo(
            bufferKp.publicKey
          );
          const isBufferAuthority = bufferAcc?.data
            .slice(5, 37)
            .equals(standardWallet.publicKey.toBuffer());
          return !!isBufferAuthority;
        }
      );
      bufferAuthority = standardWallet;
      await recordBuffer();
    }

    // Deploy
    PgDeployRun.update({
      step: "deploy",
      approval: standardWallet
        ? { wallet: standardWallet.name, n: 2 }
        : // eslint-disable-next-line unicorn/no-null -- a Playground deploy asks no approval
          null,
    });
    try {
      signature = await sendFinal();
    } finally {
      // eslint-disable-next-line unicorn/no-null -- no approval is asked any more
      PgDeployRun.update({ approval: null });
    }
  } catch (e) {
    // The deploy may have landed; its message names the buffer already
    if (e instanceof DeployUnknownError) isBufferSettled = true;
    try {
      await closeAfterFailure();
    } catch (closeError) {
      // The deploy's own error is what the person needs to see
      log.error(closeError, {
        report: true,
        context: { action: "settle the buffer after a failed deploy" },
      });
    }
    // The buffer is settled. Closed before its authority went to the standard
    // wallet, its rent is in the Playground wallet and goes back now; closed
    // after, the standard wallet signed the close and took the rent itself
    await returnLeftover();
    throw e;
  }
  // The deploy consumed the buffer
  await forgetOpenBuffer(bufferAddress);
  await returnLeftover();
  // The program is on chain by now: a failed balance read costs the run its
  // cost figure, never its success, or a retry would pay for an upgrade
  let cost: number | undefined;
  try {
    cost = Math.max(0, balanceBefore - (await spendable()));
  } catch (e) {
    log.warn("could not read the balance after the deploy", {
      context: { error: String(e) },
    });
  }
  return {
    signature,
    cost,
    upgraded: programExists,
    path: "own_sol",
    cluster,
  };

  function sendFinal() {
    const programPk = target.programExists ? target.pk : target.kp.publicKey;
    triedProgram = programPk.toBase58();
    return sendFinalFor({
      connection,
      bufferConnection,
      sendAndConfirm: sendAndConfirmTxWithRetries,
    })({
      program: programPk,
      buffer: bufferKp.publicKey,
      isUpgrade: target.programExists,
      send: () =>
        target.programExists
          ? BpfLoaderUpgradeable.upgradeProgram(target.pk, bufferKp.publicKey, {
              wallet,
              connection,
            })
          : BpfLoaderUpgradeable.deployProgram(
              target.kp,
              bufferKp.publicKey,
              programLen,
              { wallet, connection }
            ),
    });
  }
};

/**
 * Load buffer with the ability to pause, resume and cancel on demand, and to
 * stop: a stop ends the write after the chunks in flight, and answers an open
 * "Continue deployment?" with no.
 *
 * TODO(HOO-2394 follow-up): the stop at the pause question has no unit test
 * yet; the manual deploy scenarios cover it until then.
 */
const loadBufferWithControl = (
  signal: AbortSignal,
  ...args: Parameters<typeof BpfLoaderUpgradeable["loadBuffer"]>
) => {
  return new Promise<
    | {
        cancelled: true;
        success?: never;
      }
    | {
        cancelled?: never;
        success: true;
      }
  >(async (res, rej) => {
    try {
      if (signal.aborted) return res({ cancelled: true });

      const abortController = new AbortController();
      args[2] = { ...args[2], abortController };

      const term = await PgTerminal.get();
      // This load segment's stop; a pause ends the segment and removes it
      const stopLoad = () => {
        term.println(PgTerminal.info("Stopping after this step…"), {
          noColor: true,
        });
        abortController.abort();
      };
      signal.addEventListener("abort", stopLoad, { once: true });
      // An abort while the terminal was fetched fired no listener
      if (signal.aborted) stopLoad();

      const handle = async () => {
        if (abortController.signal.aborted) {
          await term.executeFromStr("yes");
          return;
        }

        abortController.abort();
        signal.removeEventListener("abort", stopLoad);
        if (signal.aborted) {
          dispose();
          PgGlobal.update({ deployState: "cancelled" });
          return res({ cancelled: true });
        }

        // A stop while the question is open answers it, as "no" would
        const answerNo = () => {
          term.executeFromStr("no").catch((e: unknown) => {
            log.error(e, { context: { action: "answer the pause on stop" } });
          });
        };
        signal.addEventListener("abort", answerNo, { once: true });
        const shouldContinue = await term.waitForInput("Continue deployment?", {
          confirm: true,
          default: "yes",
        });
        signal.removeEventListener("abort", answerNo);
        dispose();

        if (shouldContinue && !signal.aborted) {
          PgGlobal.update({ deployState: "loading" });
          loadBufferWithControl(signal, ...args).then(res, rej);
        } else {
          PgGlobal.update({ deployState: "cancelled" });
          res({ cancelled: true });
        }
      };

      let prevState = PgGlobal.deployState;
      const { dispose } = PgGlobal.onDidChangeDeployState((state) => {
        if (
          prevState !== state &&
          (prevState === "paused" || state === "paused")
        ) {
          handle().catch(rej);
        }
        prevState = state;
      });

      // A pause aborts the segment too; `handle` settles the promise then
      const paused = () => abortController.signal.aborted && !signal.aborted;
      try {
        await BpfLoaderUpgradeable.loadBuffer(...args);
        if (signal.aborted) res({ cancelled: true });
        else if (!paused()) res({ success: true });
      } catch (e) {
        if (signal.aborted) {
          // A segment can fail as the stop aborts it: still a stop, so the
          // buffer is closed and its SOL comes back
          log.error(e, {
            report: true,
            context: { action: "load the buffer after a stop" },
          });
          res({ cancelled: true });
        } else if (!paused()) {
          rej(e);
        }
      } finally {
        signal.removeEventListener("abort", stopLoad);
        if (!paused()) dispose();
      }
    } catch (e) {
      rej(e);
    }
  });
};

/**
 * A one-signature transfer's fee, which the Playground wallet pays to return.
 * Exact because the return names a compute unit price of 0: `PgTx` adds the
 * priority fee setting only to a transaction that names none, and with one the
 * return would leave too little for its own fee and fail every attempt.
 */
const TRANSFER_FEE = 5000;

/**
 * Send back to the standard wallet `to` what the Playground wallet `from`
 * holds over `before`, its balance before `to` sent it SOL for the deploy, up
 * to `funded`, what `to` sent.
 * What is owed is read again at each attempt, so a retry after an attempt
 * that landed sends nothing. It never throws: a failed return is logged and
 * says how much stayed, and the deploy keeps its own result.
 */
const leftoverReturnFor = ({
  from,
  to,
  before,
  funded,
  connection,
  sendAndConfirmTxWithRetries,
}: {
  from: Wallet;
  to: Wallet;
  before: number;
  /** What `to` sends `from` for the run: the most that goes back */
  funded: number;
  connection: PgWeb3.Connection;
  sendAndConfirmTxWithRetries: ReturnType<
    typeof sendAndConfirmTxWithRetriesFor
  >;
}) => {
  // The account that funded the run, fixed now, before it sends anything: `to`
  // is the live extension wallet, and one switched to another account while the
  // buffer is written would otherwise take the return
  const recipient = to.publicKey;
  const recipientName = to.name;
  return async () => {
    let owed = 0;
    // What returns are known to have moved, and what they cost in fees. Only
    // a return the chain confirmed counts: a send that returned a signature
    // may have been dropped, and a count made before confirmation made the
    // retry owe nothing and the terminal say "Returned" over a balance that
    // never moved
    let returned = 0;
    let feesPaid = 0;
    // A send whose outcome is not known yet: the balance before it, and what it
    // moved. Settled at the next attempt, or when the run of attempts ends
    let pending: { balanceBefore: number; amount: number } | undefined;
    const settle = (isLanded: boolean, fee: number) => {
      if (isLanded && pending) {
        returned += pending.amount;
        feesPaid += fee;
      }
      pending = undefined;
    };
    // Whether the unconfirmed send moved SOL, from the balance it left
    const settleFromBalance = async () => {
      if (!pending) return;
      const now = await connection.getBalance(from.publicKey);
      const drop = pending.balanceBefore - now;
      // The fee is what left on top of the amount, up to the exact transfer fee
      settle(
        drop >= pending.amount,
        Math.min(TRANSFER_FEE, Math.max(0, drop - pending.amount))
      );
    };
    try {
      const sig = await sendAndConfirmTxWithRetries(
        async () => {
          // A dropped send did not move SOL, a landed one whose confirmation
          // threw did: the balance says which, before anything is owed again
          await settleFromBalance();
          // SOL that lands meanwhile (an airdrop, a web faucet top-up) is not
          // `to`'s: never return more than `to` sent. What went back is added
          // to the balance again, so a retry measures the same total owed
          const balanceBefore = await connection.getBalance(from.publicKey);
          const owedInTotal =
            Math.min(balanceBefore - before + returned + feesPaid, funded) -
            TRANSFER_FEE;
          owed = Math.max(0, owedInTotal - returned);
          if (owed <= 0) return "";
          const ixs = [
            PgWeb3.ComputeBudgetProgram.setComputeUnitPrice({
              microLamports: 0,
            }),
            PgWeb3.SystemProgram.transfer({
              fromPubkey: from.publicKey,
              toPubkey: recipient,
              lamports: owed,
            }),
          ];
          pending = { balanceBefore, amount: owed };
          return await PgTx.send(ixs, { wallet: from, connection });
        },
        async () =>
          (await connection.getBalance(from.publicKey)) <= before + TRANSFER_FEE
      );
      // A signature back means the last send was confirmed
      if (sig) settle(true, TRANSFER_FEE);
      await settleFromBalance();
      if (returned > 0) {
        PgTerminal.println(
          `Returned ${formatLamports(returned)} SOL to ${recipientName}.`
        );
      }
    } catch (e) {
      log.error(e, {
        report: true,
        context: { action: "return the leftover SOL", owed },
      });
      PgTerminal.println(
        PgTerminal.warning(
          owed > 0
            ? `${formatLamports(owed)} SOL stayed in your Playground wallet.`
            : "The leftover SOL stayed in your Playground wallet."
        )
      );
    }
  };
};

/** Lamports as SOL, to five decimals, trailing zeros dropped */
const formatLamports = (lamports: number) =>
  String(Number(PgWeb3.lamportsToSol(lamports).toFixed(5)));

/** How long a stop waits for the kept buffer's balance before it ends */
const KEPT_BALANCE_MS = 5000;

/**
 * What a buffer the stop could not close still holds, for the stopped line.
 * The RPC that failed the close may hang here too, so the read is bounded
 * and the stop never waits on it for long.
 *
 * @returns the lamports, or `undefined` when the cluster did not answer in time,
 * and the line says "its SOL"
 *
 * @param connection the deploy's own: the user may have changed network since,
 * and on another network the buffer reads 0, as one that is missing
 */
const keptLamportsOn =
  (connection: PgWeb3.Connection) => async (buffer: PgWeb3.PublicKey) => {
    try {
      return await PgCommon.timeout(
        connection.getBalance(buffer),
        KEPT_BALANCE_MS
      );
    } catch (e) {
      // Not reported: the close failure just before it already is, and the
      // line still says what to do
      log.error(e, { context: { action: "read the kept buffer's balance" } });
      return undefined;
    }
  };

/**
 * Send and confirm transaction with retries based on `checkConfirmation`
 * condition.
 *
 * `checkConfirmation` is necessary because `PgTx.confirm` can be unreliable.
 *
 * @param connection the deploy's own: it confirms here, and `sendTx` sends
 * on it too
 * @param sendTx send transaction callback
 * @param checkConfirmation asked only after a confirmation that answered an
 * error: truthy ends the retries as a success, a throw waits before the next
 * @returns the last sent transaction's signature: the failed one's when
 * `checkConfirmation` answered truthy, so a deploy goes through `sendFinalFor`
 */
export const sendAndConfirmTxWithRetriesFor =
  (connection: PgWeb3.Connection) =>
  async (
    sendTx: () => Promise<string>,
    checkConfirmation: () => SyncOrAsync<boolean>
  ) => {
    const MAX_RETRIES = 5;
    const SLEEP_MULTIPLIER = 1.8;

    let sleepAmount = 1000;
    let err;
    for (let i = 0; i < MAX_RETRIES; i++) {
      try {
        const txHash = await sendTx();
        if (!txHash) return;
        const result = await PgTx.confirm(txHash, { connection });
        if (!result?.err) return txHash;
        if (await checkConfirmation()) return txHash;
      } catch (e: any) {
        log.warn("Deploy transaction attempt failed", {
          context: { error: e, attempt: i + 1, maxAttempts: MAX_RETRIES },
        });
        err = e;
        if (i === MAX_RETRIES - 1) break;
        await PgCommon.sleep(sleepAmount);
        sleepAmount *= SLEEP_MULTIPLIER;
      }
    }

    throw new Error(
      `Exceeded maximum amount of retries (${MAX_RETRIES}).
This might be an RPC related issue. Consider changing the endpoint from the settings.
${err?.message ? `Reason: ${err.message}` : ""}`
    );
  };
