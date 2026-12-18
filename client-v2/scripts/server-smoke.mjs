// Smoke test for the production build server, with no browser and no sign-in:
// build the Anchor template on the server, download the binary, deploy it to
// devnet and testnet with the Solana CLI, then close the program to take the
// rent back. Postmortem HOO-3097, action 8: a cluster change that breaks
// deploys shows here within one scheduled run, not in users' reports. A run
// spends only fees, so a wallet funded once lasts many runs; it warns before
// it runs dry.
//
//   node scripts/server-smoke.mjs
//
// Reads the environment (all names below), runs `solana` and `solana-keygen`
// from PATH, and exits 1 only on a failure the team must act on (`alert`).
// A cluster that is down, a wallet the faucet has not refilled, or a cluster
// with no keypair is a `notice`: reported, exit 0, because a red run for
// someone else's outage teaches people to ignore red runs.
//
// SMOKE_SERVER_URL        the build server's base URL; the workflow reads
//                         production's from App Engine when unset
// SMOKE_SERVER_API_KEY    this job's own entry of the server's PG_API_KEYS
// SMOKE_DEVNET_KEYPAIR    payer keypair for devnet, a JSON byte array
// SMOKE_TESTNET_KEYPAIR   payer keypair for testnet, a JSON byte array
// SMOKE_DEVNET_RPC_URL    optional; the public endpoint by default
// SMOKE_TESTNET_RPC_URL   optional; the public endpoint by default
// SLACK_BOT_TOKEN         optional; with no token the report is only logged
// SLACK_ALERTS_CHANNEL    optional; where an `alert` goes
// SLACK_NOTICES_CHANNEL   optional; where a `notice` goes
// SMOKE_TRIGGER           optional; what started the run, for the message
// GITHUB_STEP_SUMMARY, GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID
//                         set by GitHub Actions; the summary and the run link
import { execFile } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

const LAMPORTS_PER_SOL = 1_000_000_000;
/** What a run spends beside rent: a few hundred write transactions, with room */
const FEE_MARGIN_LAMPORTS = 0.02 * LAMPORTS_PER_SOL;
/**
 * Above one deploy's need, the balance under which a passing run still warns:
 * the public RPC faucets are closed (they answer 410 and point to
 * faucet.solana.com), so a wallet is refilled by hand, and it should be
 * before it runs dry
 */
const LOW_WATER_LAMPORTS = 0.5 * LAMPORTS_PER_SOL;
const WEB_FAUCET = "https://faucet.solana.com";
/** Account sizes of the upgradeable loader, header bytes before the binary */
const PROGRAM_DATA_HEADER = 45;
const BUFFER_HEADER = 37;
const PROGRAM_ACCOUNT_SIZE = 36;
const REQUEST_TIMEOUT_MS = 30_000;
const BUILD_TIMEOUT_MS = 300_000;
const CLI_TIMEOUT_MS = 600_000;
const AIRDROP_WAIT_MS = 30_000;
const AIRDROP_POLL_MS = 3_000;
const CLOSE_RETRY_MS = 2_000;
const TEMPLATE_PATH = fileURLToPath(
  new URL("../src/frameworks/anchor/files/src/lib.rs", import.meta.url)
);

/** The clusters a run deploys to, with what their faucet gives per request */
const CLUSTERS = [
  { name: "devnet", airdropSol: 5 },
  { name: "testnet", airdropSol: 1 },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const messageOf = (e) => (e instanceof Error ? e.message : String(e));
/** The last lines of a CLI's output: enough to read the error in Slack */
const tailOf = (text) => text.trim().split("\n").slice(-8).join("\n");

/**
 * The run's settings from `env`. The server URL and key are required: without
 * them nothing can be checked, which is a broken job, not a notice.
 *
 * @param {{ devnet: string, testnet: string }} endpoints each cluster's RPC
 *   unless `SMOKE_<CLUSTER>_RPC_URL` names another
 * @param {Record<string, string | undefined>} env
 */
export const readConfig = (endpoints, env) => {
  const serverUrl = env.SMOKE_SERVER_URL?.trim();
  const apiKey = env.SMOKE_SERVER_API_KEY?.trim();
  if (!serverUrl || !apiKey) {
    throw new Error("SMOKE_SERVER_URL and SMOKE_SERVER_API_KEY must be set");
  }
  const runUrl =
    env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : undefined;
  return {
    serverUrl,
    apiKey,
    clusters: CLUSTERS.map((cluster) => {
      const prefix = `SMOKE_${cluster.name.toUpperCase()}`;
      return {
        name: cluster.name,
        rpcUrl: env[`${prefix}_RPC_URL`]?.trim() || endpoints[cluster.name],
        airdropSol: cluster.airdropSol,
        keypair: env[`${prefix}_KEYPAIR`]?.trim() || undefined,
      };
    }),
    slack: {
      token: env.SLACK_BOT_TOKEN?.trim() || undefined,
      alerts: env.SLACK_ALERTS_CHANNEL?.trim() || undefined,
      notices: env.SLACK_NOTICES_CHANNEL?.trim() || undefined,
    },
    trigger: env.SMOKE_TRIGGER?.trim() || "manual",
    runUrl,
    summaryPath: env.GITHUB_STEP_SUMMARY || undefined,
  };
};

/**
 * The template's source with its `declare_id!` set to `programId`, as the
 * client does before a build, so the binary names the address it is
 * deployed at.
 *
 * @param {string} programId
 */
export const withDeclareIdFor = (programId) => (source) =>
  source.replace(
    /^declare_id!\("\w*"\);/m,
    () => `declare_id!("${programId}");`
  );

/**
 * Whether a build's `stderr` reports a failed compile: the same check the
 * client makes (`src/commands/build/build.ts`), since the server answers 200
 * either way.
 *
 * @param {string} stderr
 */
export const isCompileFailed = (stderr) =>
  stderr.includes("error: could not compile");

/** Whether `bytes` start with the ELF magic number */
export const isElf = (bytes) =>
  bytes.length > 4 &&
  bytes[0] === 0x7f &&
  bytes[1] === 0x45 &&
  bytes[2] === 0x4c &&
  bytes[3] === 0x46;

/**
 * The account sizes a deploy of a `length`-byte binary pays rent for: the
 * buffer it writes, the program data it creates, and the program account.
 *
 * @param {number} length
 */
export const rentSizesFor = (length) => [
  BUFFER_HEADER + length,
  PROGRAM_DATA_HEADER + length,
  PROGRAM_ACCOUNT_SIZE,
];

/**
 * The lamports a payer needs for one deploy: the rent of each account, which
 * the closes give back, and the fees, which they do not.
 *
 * @param {number[]} rents rent-exempt minimum of each account in `rentSizesFor`
 */
export const lamportsNeededFor = (rents) =>
  rents.reduce((sum, rent) => sum + rent, 0) + FEE_MARGIN_LAMPORTS;

/**
 * What a smoke wallet holds against what a deploy needs, with where to refill
 * it.
 *
 * @param {{ address: string, refused?: string }} wallet `refused` is why the
 * run's airdrop did not arrive
 */
export const fundingNoteFor =
  ({ address, refused }) =>
  ({ balance, needed }) => {
    const sol = (lamports) => (lamports / LAMPORTS_PER_SOL).toFixed(3);
    const faucet = refused ? ` The airdrop: ${refused}.` : "";
    return `${address} holds ${sol(balance)} SOL and a deploy needs ${sol(
      needed
    )}; send it SOL (${WEB_FAUCET}).${faucet}`;
  };

/**
 * The verdict over every step's outcome: `alert` when the build server or a
 * healthy cluster failed, `notice` when a check could not run, left rent
 * behind, or passed on a wallet close to empty, `ok` otherwise.
 *
 * @param {{ build: Outcome, clusters: Outcome[] }} outcomes
 * @typedef {{ name: string, status: "ok" | "failed" | "cluster-down" | "wallet-low" | "not-configured" | "skipped", detail: string, leftover?: string, warning?: string }} Outcome
 */
export const verdictOf = (outcomes) => {
  const all = [outcomes.build, ...outcomes.clusters];
  if (all.some((o) => o.status === "failed")) return "alert";
  const isNotice = (o) =>
    ["cluster-down", "wallet-low", "not-configured"].includes(o.status) ||
    o.leftover !== undefined ||
    o.warning !== undefined;
  if (all.some(isNotice)) return "notice";
  return "ok";
};

const STATUS_WORDS = {
  ok: "passed",
  failed: "FAILED",
  "cluster-down": "not checked: the cluster did not answer",
  "wallet-low": "not checked: the smoke wallet is low",
  "not-configured": "not checked: no keypair is set",
  skipped: "not run",
};

/**
 * The report, one line per step, for Slack and the job summary.
 *
 * @param {{ trigger: string, runUrl?: string }} context
 */
export const reportFor = (context) => (outcomes) => {
  const verdict = verdictOf(outcomes);
  const heading = {
    alert: "Server smoke FAILED: deploys from Playground may be broken",
    notice: "Server smoke: a check could not run",
    ok: "Server smoke passed",
  }[verdict];
  const lines = [outcomes.build, ...outcomes.clusters].map((o) => {
    const detail = o.detail ? `: ${o.detail}` : "";
    const leftover = o.leftover ? ` (left behind: ${o.leftover})` : "";
    const warning = o.warning ? ` (wallet low: ${o.warning})` : "";
    return `- ${o.name} ${
      STATUS_WORDS[o.status]
    }${detail}${leftover}${warning}`;
  });
  const runLine = context.runUrl ? `\nRun: ${context.runUrl}` : "";
  return `${heading} (${context.trigger})\n${lines.join("\n")}${runLine}`;
};

/**
 * A JSON-RPC call to a cluster.
 *
 * @param {typeof fetch} fetchImpl
 */
export const rpcWith = (fetchImpl) => (url) => async (method, params) => {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
  const body = await response.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
};

/** Whether the cluster answers: a blockhash comes back */
const isClusterUp = async (rpc) => {
  try {
    await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]);
    return true;
  } catch (e) {
    // The run reports the cluster as down; the log keeps why
    console.warn(`The cluster did not answer: ${messageOf(e)}`);
    return false;
  }
};

const balanceOf = async (rpc, address) =>
  (await rpc("getBalance", [address, { commitment: "confirmed" }])).value;

/**
 * Asks the faucet for `sol` and waits a while for the balance to move. A
 * refusal is not a failure: the wallet keeps what it has, and a later run asks
 * again. On 17 Dec 2026 the public devnet and testnet RPCs refused every
 * request (410, "The RPC faucet is closed on this cluster"), so the wallets
 * are funded by hand; the request stays for a faucet that reopens, or an RPC
 * set in SMOKE_<CLUSTER>_RPC_URL that has one.
 *
 * @returns {Promise<string | undefined>} why the airdrop did not arrive
 */
const topUp = async (rpc, { address, sol }) => {
  try {
    const before = await balanceOf(rpc, address);
    await rpc("requestAirdrop", [address, sol * LAMPORTS_PER_SOL]);
    const deadline = Date.now() + AIRDROP_WAIT_MS;
    while (Date.now() < deadline) {
      await sleep(AIRDROP_POLL_MS);
      if ((await balanceOf(rpc, address)) > before) return undefined;
    }
    return "the airdrop did not arrive in time";
  } catch (e) {
    return messageOf(e);
  }
};

const cli = async (command, args) => {
  try {
    const { stdout } = await run(command, args, {
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (e) {
    const output = [e.stdout, e.stderr].filter(Boolean).join("\n");
    throw new Error(tailOf(output) || messageOf(e), { cause: e });
  }
};

/**
 * Builds the template on the server and downloads the binary.
 *
 * @returns {Promise<{ outcome: Outcome, binary?: Uint8Array }>}
 */
const buildOn = async (config, { programId, fetchImpl }) => {
  const name = "build server";
  const headers = {
    "content-type": "application/json",
    "x-api-key": config.apiKey,
  };
  const source = withDeclareIdFor(programId)(
    readFileSync(TEMPLATE_PATH, "utf8")
  );
  try {
    const built = await fetchImpl(new URL("/build", config.serverUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({ files: [["/src/lib.rs", source]] }),
      signal: AbortSignal.timeout(BUILD_TIMEOUT_MS),
    });
    if (!built.ok) {
      const text = (await built.text()).slice(0, 300);
      return {
        outcome: {
          name,
          status: "failed",
          detail: `build answered ${built.status} ${text}`,
        },
      };
    }
    const { stderr, uuid } = await built.json();
    if (isCompileFailed(stderr) || !uuid) {
      return {
        outcome: {
          name,
          status: "failed",
          detail: `build did not compile: ${tailOf(stderr)}`,
        },
      };
    }
    const downloaded = await fetchImpl(
      new URL(`/deploy/${uuid}`, config.serverUrl),
      { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    );
    const binary = new Uint8Array(await downloaded.arrayBuffer());
    if (!downloaded.ok || !isElf(binary)) {
      return {
        outcome: {
          name,
          status: "failed",
          detail: `download answered ${downloaded.status} with ${binary.length} bytes that are not a program`,
        },
      };
    }
    return {
      outcome: { name, status: "ok", detail: `${binary.length} bytes` },
      binary,
    };
  } catch (e) {
    return {
      outcome: {
        name,
        status: "failed",
        detail: `no answer: ${messageOf(e)}`,
      },
    };
  }
};

/**
 * Deploys the binary to one cluster and closes it, retrying the deploy once.
 * Every exit closes the payer's buffers: a deploy refused after the upload,
 * as in HOO-3097, leaves the buffer holding its rent.
 *
 * @returns {Promise<Outcome>}
 */
const deployOn = async (
  cluster,
  { binaryPath, length, programKeypath, programId, dir, fetchImpl }
) => {
  const { name, rpcUrl } = cluster;
  if (!cluster.keypair) {
    return { name, status: "not-configured", detail: "" };
  }
  const rpc = rpcWith(fetchImpl)(rpcUrl);
  if (!(await isClusterUp(rpc))) {
    return { name, status: "cluster-down", detail: rpcUrl };
  }

  const payerPath = join(dir, `${name}-payer.json`);
  writeFileSync(payerPath, cluster.keypair, { mode: 0o600 });
  const base = ["--keypair", payerPath, "--url", rpcUrl];
  const closeBuffers = async () => {
    try {
      await cli("solana", ["program", "close", "--buffers", ...base]);
      return undefined;
    } catch (e) {
      return `buffers (${messageOf(e)})`;
    }
  };

  const deployed = async () => {
    const address = await cli("solana-keygen", ["pubkey", payerPath]);
    const refused = await topUp(rpc, { address, sol: cluster.airdropSol });
    const rents = await Promise.all(
      rentSizesFor(length).map((size) =>
        rpc("getMinimumBalanceForRentExemption", [size])
      )
    );
    const needed = lamportsNeededFor(rents);
    const balance = await balanceOf(rpc, address);
    const funding = fundingNoteFor({ address, refused })({ balance, needed });
    if (balance < needed) {
      return { name, status: "wallet-low", detail: funding };
    }
    // Enough for this run, but not for many more: say so while it still works
    const warning = balance < needed + LOW_WATER_LAMPORTS ? funding : undefined;

    const deploy = () =>
      cli("solana", [
        "program",
        "deploy",
        binaryPath,
        "--program-id",
        programKeypath,
        "--use-rpc",
        ...base,
      ]);
    let deployError;
    for (const attempt of [1, 2]) {
      try {
        await deploy();
        deployError = undefined;
        break;
      } catch (e) {
        deployError = e;
        await closeBuffers();
        if (!(await isClusterUp(rpc))) {
          return { name, status: "cluster-down", detail: rpcUrl };
        }
        if (attempt === 1) await sleep(5_000);
      }
    }
    if (deployError) {
      return {
        name,
        status: "failed",
        detail: `deploy refused: ${messageOf(deployError)}`,
      };
    }

    // The loader refuses to close a program in the slot that deployed it
    // ("Program was deployed in this block already"), so the close waits a
    // slot or two and tries again
    let leftover;
    for (const attempt of [1, 2, 3, 4, 5]) {
      try {
        await sleep(CLOSE_RETRY_MS);
        await cli("solana", [
          "program",
          "close",
          programId,
          "--bypass-warning",
          ...base,
        ]);
        leftover = undefined;
        break;
      } catch (e) {
        leftover = `program ${programId} after ${attempt} tries (${messageOf(
          e
        )})`;
      }
    }
    return {
      name,
      status: "ok",
      detail: `deployed ${programId}`,
      ...(leftover ? { leftover } : {}),
      ...(warning ? { warning } : {}),
    };
  };

  try {
    let outcome;
    try {
      outcome = await deployed();
    } catch (e) {
      // A step before the deploy (rent, balance) did not answer
      outcome = (await isClusterUp(rpc))
        ? { name, status: "failed", detail: messageOf(e) }
        : { name, status: "cluster-down", detail: rpcUrl };
    }
    // Buffers an upload left behind hold rent: the report names them beside
    // whatever the deploy came to, never in its place
    const buffers = await closeBuffers();
    if (!buffers) return outcome;
    const leftover = [outcome.leftover, buffers].filter(Boolean).join("; ");
    return { ...outcome, leftover };
  } finally {
    rmSync(payerPath, { force: true });
  }
};

/**
 * Posts `text` to `channel`, or logs that it did not when Slack is not set
 * up: the job then reports through its log and summary only.
 *
 * @param {typeof fetch} fetchImpl
 */
export const postSlackWith =
  (fetchImpl) => (token) => async (channel, text) => {
    if (!token || !channel) {
      console.log("Slack is not configured; the report stays in the log.");
      return;
    }
    try {
      const response = await fetchImpl(
        "https://slack.com/api/chat.postMessage",
        {
          method: "POST",
          headers: {
            "content-type": "application/json; charset=utf-8",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ channel, text }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }
      );
      const body = await response.json();
      if (!body.ok) console.error(`Slack refused the message: ${body.error}`);
    } catch (e) {
      console.error(`Slack did not answer: ${messageOf(e)}`);
    }
  };

/**
 * The whole run: build once, deploy to each cluster, report.
 *
 * @returns {Promise<"ok" | "notice" | "alert">}
 */
export const smokeWith = (fetchImpl) => async (config) => {
  const dir = mkdtempSync(join(tmpdir(), "server-smoke-"));
  try {
    const programKeypath = join(dir, "program.json");
    await cli("solana-keygen", [
      "new",
      "--no-bip39-passphrase",
      "--silent",
      "--force",
      "--outfile",
      programKeypath,
    ]);
    const programId = await cli("solana-keygen", ["pubkey", programKeypath]);

    const { outcome: build, binary } = await buildOn(config, {
      programId,
      fetchImpl,
    });
    const clusters = [];
    if (binary) {
      const binaryPath = join(dir, "program.so");
      writeFileSync(binaryPath, binary);
      for (const cluster of config.clusters) {
        clusters.push(
          await deployOn(cluster, {
            binaryPath,
            length: binary.length,
            programKeypath,
            programId,
            dir,
            fetchImpl,
          })
        );
      }
    } else {
      for (const cluster of config.clusters) {
        clusters.push({ name: cluster.name, status: "skipped", detail: "" });
      }
    }

    const outcomes = { build, clusters };
    const verdict = verdictOf(outcomes);
    const report = reportFor(config)(outcomes);
    console.log(report);
    if (config.summaryPath) appendFileSync(config.summaryPath, `${report}\n`);
    const channel = {
      alert: config.slack.alerts,
      notice: config.slack.notices,
      ok: undefined,
    }[verdict];
    if (verdict !== "ok") {
      await postSlackWith(fetchImpl)(config.slack.token)(channel, report);
    }
    return verdict;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch (e) {
    console.warn(`Not run as a script: ${messageOf(e)}`);
    return false;
  }
};

if (isMain()) {
  try {
    // `Endpoint` is a TypeScript enum: the workflow runs Node with
    // --experimental-transform-types, and the tests never load it
    const { Endpoint } = await import(
      "../src/entities/cluster/model/endpoint.ts"
    );
    const verdict = await smokeWith(fetch)(
      readConfig(
        { devnet: Endpoint.DEVNET, testnet: Endpoint.TESTNET },
        process.env
      )
    );
    if (verdict === "notice") {
      console.log(
        "::warning::Server smoke could not run every check; see the report"
      );
    }
    process.exitCode = verdict === "alert" ? 1 : 0;
  } catch (e) {
    console.error(`::error::${messageOf(e)}`);
    process.exitCode = 1;
    // A run that could not check anything is an alert too: without it a
    // broken schedule goes quiet in Slack. The settings come from the
    // environment, since reading the config may be what failed
    const env = process.env;
    const runLine =
      env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
        ? `\nRun: ${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
        : "";
    await postSlackWith(fetch)(env.SLACK_BOT_TOKEN?.trim())(
      env.SLACK_ALERTS_CHANNEL?.trim(),
      `Server smoke could not run: ${messageOf(e)}${runLine}`
    );
  }
}
