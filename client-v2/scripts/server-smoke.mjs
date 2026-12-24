// Smoke test for the production build server, with no browser and no sign-in:
// build the Anchor template on the server, download the binary, deploy it to
// devnet and testnet with the Solana CLI, then close the program to take the
// rent back. Postmortem HOO-3097, action 8: a cluster change that breaks
// deploys shows here within one scheduled run, not in users' reports. A run
// spends only fees, so a wallet funded once lasts many runs; it warns before
// it runs dry.
//
//   node --experimental-transform-types scripts/server-smoke.mjs
//
// Reads the environment (all names below), runs `solana` and `solana-keygen`
// from PATH, and exits 1 on an `alert` or when the run could not start;
// `verdictOf` decides which results alert. A `notice` exits 0, because a red
// run for someone else's outage teaches people to ignore red runs.
//
// SMOKE_SERVER_URL        the build server's base URL; the workflow reads
//                         production's from App Engine when unset
// SMOKE_SERVER_API_KEY    this job's own entry of the server's PG_API_KEYS
// SMOKE_DEVNET_KEYPAIR    payer keypair for devnet, a JSON byte array
// SMOKE_TESTNET_KEYPAIR   payer keypair for testnet, a JSON byte array
// SMOKE_DEVNET_RPC_URL    optional; the public endpoint by default. A secret:
// SMOKE_TESTNET_RPC_URL   a private RPC's URL carries its key, so the report
//                         names only its origin
// SLACK_BOT_TOKEN         optional; with no token the report is only logged
// SLACK_ALERTS_CHANNEL    optional; where an `alert` goes
// SLACK_NOTICES_CHANNEL   optional; where a `notice` goes
// SMOKE_TRIGGER           optional; what started the run, for the message
// GITHUB_STEP_SUMMARY, GITHUB_OUTPUT, GITHUB_SERVER_URL, GITHUB_REPOSITORY,
// GITHUB_RUN_ID           set by GitHub Actions: the summary, the `reported`
//                         output the workflow's fallback reads, the run link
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

import { isCompileFailed } from "../src/commands/build/compile-failed.mjs";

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
/**
 * Account sizes of the upgradeable loader: the header bytes before the binary
 * in a buffer and in program data, and the program account's whole size
 */
const PROGRAM_DATA_HEADER = 45;
const BUFFER_HEADER = 37;
const PROGRAM_ACCOUNT_SIZE = 36;
const REQUEST_TIMEOUT_MS = 30_000;
const BUILD_TIMEOUT_MS = 300_000;
const CLI_TIMEOUT_MS = 300_000;
/**
 * The run's budget for building and deploying, and the reserve after it that
 * only cleanup (the closes) may spend, so a deploy that lands late is still
 * closed. Both together stay under the `smoke` job's `timeout-minutes`, so the
 * script reports its own result: a run the timeout kills gets only the
 * workflow's generic alert
 */
const RUN_BUDGET_MS = 16 * 60_000;
const CLEANUP_RESERVE_MS = 4 * 60_000;
/** The longest `Retry-After` a busy build server is waited for, once */
const BUSY_WAIT_LIMIT_MS = 60_000;
const AIRDROP_WAIT_MS = 30_000;
const AIRDROP_POLL_MS = 3_000;
const CLOSE_RETRY_MS = 2_000;
const DEPLOY_RETRY_MS = 5_000;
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
 * The origin of an RPC URL: a private RPC carries its key in the path or the
 * query, and the report is public.
 *
 * @param {string} url
 */
export const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch (e) {
    console.warn(`An RPC URL does not parse (${messageOf(e)})`);
    return "the configured RPC";
  }
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * `text` with each of `urls`, and any URL on the same origin, cut to that
 * origin: a CLI's error can echo the `--url` it was given, and may print it
 * normalised (`https://host/?key=…` for `https://host?key=…`), which neither
 * an exact match nor GitHub's masking of the secret's whole value catches.
 *
 * @param {string[]} urls
 */
export const redactFor = (urls) => (text) =>
  urls.reduce((redacted, url) => {
    const origin = originOf(url);
    const onOrigin = new RegExp(`${escapeRegExp(origin)}[^\\s"'<>()]*`, "gi");
    return redacted.split(url).join(origin).replace(onOrigin, origin);
  }, text);

/** Whether `text` is a keypair file's content: a JSON array of 64 bytes */
const isKeypair = (text) => {
  try {
    const bytes = JSON.parse(text);
    return (
      Array.isArray(bytes) &&
      bytes.length === 64 &&
      bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)
    );
  } catch (e) {
    // Only the error's name: the message can quote the secret; the caller's
    // error names the variable
    console.warn(`A keypair is not JSON (${e.name})`);
    return false;
  }
};

/**
 * The run's settings from `env`. The server URL and key are required, and a
 * URL or keypair that is set must parse: without them nothing can be checked,
 * which is a broken job, not a notice.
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
  if (!URL.canParse(serverUrl)) {
    throw new Error("SMOKE_SERVER_URL is not a URL");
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
      const rpcUrl =
        env[`${prefix}_RPC_URL`]?.trim() || endpoints[cluster.name];
      if (!rpcUrl) throw new Error(`No RPC URL for ${cluster.name}`);
      // The value is a secret: the errors name the variable, never the value
      if (!URL.canParse(rpcUrl)) {
        throw new Error(`${prefix}_RPC_URL is not a URL`);
      }
      const keypair = env[`${prefix}_KEYPAIR`]?.trim() || undefined;
      if (keypair !== undefined && !isKeypair(keypair)) {
        throw new Error(
          `${prefix}_KEYPAIR is not the JSON array of 64 bytes solana-keygen writes`
        );
      }
      return {
        name: cluster.name,
        rpcUrl,
        airdropSol: cluster.airdropSol,
        keypair,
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
 * @typedef {"ok" | "failed" | "server-busy" | "cluster-down" | "wallet-low" | "not-configured" | "skipped"} Status
 * @typedef {{ name: string, status: Status, detail: string, leftover?: string, warning?: string }} Outcome
 * @typedef {(command: string, args: string[]) => Promise<string>} Cli
 */

/** Statuses that page: the job is broken or deploys are */
const ALERT_STATUSES = new Set(["failed", "not-configured"]);
/** Statuses that left a check undone for a reason outside the job */
const UNCHECKED_STATUSES = new Set([
  "server-busy",
  "cluster-down",
  "wallet-low",
  "skipped",
]);

/**
 * The verdict over every step's outcome: `alert` when a step failed or a
 * keypair is missing, `notice` when a check could not run, rent was left
 * behind, or a deploy passed on a wallet close to empty, `ok` otherwise.
 *
 * @param {{ build: Outcome, clusters: Outcome[] }} outcomes
 * @returns {"ok" | "notice" | "alert"}
 */
export const verdictOf = (outcomes) => {
  const all = [outcomes.build, ...outcomes.clusters];
  if (all.some((o) => ALERT_STATUSES.has(o.status))) return "alert";
  const isNotice = (o) =>
    UNCHECKED_STATUSES.has(o.status) || Boolean(o.leftover || o.warning);
  if (all.some(isNotice)) return "notice";
  return "ok";
};

/**
 * The report's first line: the verdict, and for a notice which of its reasons,
 * so a refill reminder does not read as an outage.
 *
 * @param {{ build: Outcome, clusters: Outcome[] }} outcomes
 */
export const headingFor = (outcomes) => {
  const all = [outcomes.build, ...outcomes.clusters];
  if (all.some((o) => o.status === "failed")) {
    return "Server smoke FAILED: deploys from Playground may be broken";
  }
  if (all.some((o) => o.status === "not-configured")) {
    return "Server smoke is misconfigured: a smoke keypair is missing";
  }
  if (all.some((o) => UNCHECKED_STATUSES.has(o.status))) {
    return "Server smoke: a check could not run";
  }
  if (all.some((o) => o.leftover)) {
    return "Server smoke passed, but left rent behind";
  }
  if (all.some((o) => o.warning)) {
    return "Server smoke passed; a smoke wallet is running low";
  }
  return "Server smoke passed";
};

const STATUS_WORDS = {
  ok: "passed",
  failed: "FAILED",
  "server-busy": "not checked: the build server was busy",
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
  const lines = [outcomes.build, ...outcomes.clusters].map((o) => {
    const detail = o.detail ? `: ${o.detail}` : "";
    const leftover = o.leftover ? ` (left behind: ${o.leftover})` : "";
    const warning = o.warning ? ` (wallet low: ${o.warning})` : "";
    return `- ${o.name} ${
      STATUS_WORDS[o.status]
    }${detail}${leftover}${warning}`;
  });
  const runLine = context.runUrl ? `\nRun: ${context.runUrl}` : "";
  return `${headingFor(outcomes)} (${context.trigger})\n${lines.join(
    "\n"
  )}${runLine}`;
};

/** The process exit code for a verdict: only an alert turns the run red */
export const exitCodeFor = (verdict) => (verdict === "alert" ? 1 : 0);

/**
 * The Slack channel a verdict goes to, with the variable that names it;
 * `undefined` for `ok`, which posts nothing.
 *
 * @param {{ alerts?: string, notices?: string }} slack
 */
export const channelFor = (slack) => (verdict) =>
  ({
    alert: { channel: slack.alerts, variable: "SLACK_ALERTS_CHANNEL" },
    notice: { channel: slack.notices, variable: "SLACK_NOTICES_CHANNEL" },
    ok: undefined,
  }[verdict]);

/**
 * Posts `text` for `verdict` to its channel. Without a token the report stays
 * in the log by design; a token without the verdict's channel, or a refusal,
 * is an annotation on the run, since then a report someone expects in Slack
 * never arrives.
 *
 * @param {typeof fetch} fetchImpl
 * @returns {(slack: { token?: string, alerts?: string, notices?: string }) => (verdict: "ok" | "notice" | "alert", text: string) => Promise<boolean>}
 *   whether the report went where it was meant to: `false` lets the
 *   workflow's fallback alert try again
 */
export const postReportWith =
  (fetchImpl) => (slack) => async (verdict, text) => {
    const target = channelFor(slack)(verdict);
    if (!target) return true;
    const level = verdict === "alert" ? "error" : "warning";
    if (!slack.token) {
      console.log("Slack is not configured; the report stays in the log.");
      return true;
    }
    if (!target.channel) {
      console.log(
        `::${level}::SLACK_BOT_TOKEN is set but ${target.variable} is not; the ${verdict} was not posted`
      );
      return false;
    }
    try {
      const response = await fetchImpl(
        "https://slack.com/api/chat.postMessage",
        {
          method: "POST",
          headers: {
            "content-type": "application/json; charset=utf-8",
            authorization: `Bearer ${slack.token}`,
          },
          body: JSON.stringify({ channel: target.channel, text }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }
      );
      const body = await response.json();
      if (!body.ok) {
        console.log(`::${level}::Slack refused the ${verdict}: ${body.error}`);
      }
      return body.ok === true;
    } catch (e) {
      console.log(`::${level}::Slack did not answer: ${messageOf(e)}`);
      return false;
    }
  };

/**
 * A JSON-RPC call to a cluster. An HTTP error carries its status in `cause`,
 * so a caller can tell a throttling RPC (429) from one that is down.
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
  if (!response.ok) {
    throw new Error(`${method}: HTTP ${response.status}`, {
      cause: { status: response.status },
    });
  }
  const body = await response.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
};

/**
 * HTTP statuses an RPC answers for a key or URL it does not accept: our
 * setting is wrong, which no wait fixes
 */
const REFUSED_RPC_STATUSES = new Set([401, 403, 404]);

/**
 * Why the cluster cannot be checked, or `undefined` when a blockhash comes
 * back: `cluster-down` for an outage or throttling, which is someone else's
 * and a notice, `failed` for an RPC that refuses our URL or key.
 *
 * @returns {Promise<{ status: "cluster-down" | "failed", reason: string } | undefined>}
 */
const clusterProblemOf = async (rpc) => {
  try {
    await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]);
    return undefined;
  } catch (e) {
    // The caller reports the reason; the log keeps it too
    console.warn(`The cluster did not answer: ${messageOf(e)}`);
    if (REFUSED_RPC_STATUSES.has(e?.cause?.status)) {
      return {
        status: "failed",
        reason: `${messageOf(e)}: the RPC refused the URL or its key`,
      };
    }
    return { status: "cluster-down", reason: messageOf(e) };
  }
};

const balanceOf = async (rpc, address) =>
  (await rpc("getBalance", [address, { commitment: "confirmed" }])).value;

/**
 * Whether `programId` is a deployed program, since a deploy that timed out may
 * have landed: `unknown` when the cluster did not say, which must not read as
 * "absent" and send a second deploy after a program that is there.
 *
 * @returns {Promise<"landed" | "absent" | "unknown">}
 */
const landingOf = async (rpc, programId) => {
  try {
    const info = await rpc("getAccountInfo", [
      programId,
      { encoding: "base64", commitment: "confirmed" },
    ]);
    return info?.value?.executable === true ? "landed" : "absent";
  } catch (e) {
    console.warn(`Could not check ${programId}: ${messageOf(e)}`);
    return "unknown";
  }
};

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
const topUpWith = (pause) => (rpc) => (sol) => async (address) => {
  try {
    const before = await balanceOf(rpc, address);
    await rpc("requestAirdrop", [address, sol * LAMPORTS_PER_SOL]);
    const deadline = Date.now() + AIRDROP_WAIT_MS;
    while (Date.now() < deadline) {
      await pause(AIRDROP_POLL_MS);
      if ((await balanceOf(rpc, address)) > before) return undefined;
    }
    return "the airdrop did not arrive in time";
  } catch (e) {
    // Expected while the faucets are closed: the funding note carries it
    console.warn(`The airdrop was refused: ${messageOf(e)}`);
    return messageOf(e);
  }
};

/**
 * Runs a CLI within the run's budget: each call gets `CLI_TIMEOUT_MS` or what
 * is left before `deadline`, whichever is less. A call cut off by either
 * throws with `cause.timedOut`, so the report says it ran out of time rather
 * than that the cluster refused.
 *
 * @param {number} deadline epoch milliseconds the run must finish by
 */
const cliWith = (deadline) => async (command, args) => {
  const left = deadline - Date.now();
  if (left <= 0) {
    throw new Error("the run's time budget ran out", {
      cause: { timedOut: true },
    });
  }
  const timeout = Math.min(CLI_TIMEOUT_MS, left);
  try {
    const { stdout } = await run(command, args, {
      timeout,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim();
  } catch (e) {
    const output = tailOf([e.stdout, e.stderr].filter(Boolean).join("\n"));
    if (e.killed) {
      const after = `timed out after ${Math.round(timeout / 1000)} s`;
      throw new Error(output ? `${after}: ${output}` : after, {
        cause: { timedOut: true },
      });
    }
    throw new Error(output || messageOf(e), { cause: e });
  }
};

/** Whether a CLI error is a call cut off by its timeout or the run's budget */
const isTimedOut = (e) => e?.cause?.timedOut === true;

/**
 * The wait a `503` asks for in `Retry-After`, capped; `undefined` when it has
 * none. The server's queue refusal (`Error::Busy`) always sends the header, so
 * a `503` without it is an outage, not a queue.
 */
const retryAfterMs = (response) => {
  const header = response.headers.get("retry-after");
  const seconds = header === null ? Number.NaN : Number(header);
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(seconds * 1000, BUSY_WAIT_LIMIT_MS)
    : undefined;
};

/**
 * Builds the template on the server and downloads the binary. A full queue
 * (`503` with `Retry-After`, the server's `Error::Busy`) is waited for once
 * (`retryAfterMs`); a second full queue is `server-busy`, since load is not
 * breakage. A `503` without the header fails, and a refused key (`401`,
 * `403`) is an alert that says so.
 *
 * @param {typeof fetch} fetchImpl
 * @returns {(config: { serverUrl: string, apiKey: string }) => (programId: string) => Promise<{ outcome: Outcome, binary?: Uint8Array }>}
 */
export const buildWith = (fetchImpl) => (config) => async (programId) => {
  const name = "build server";
  const failed = (detail) => ({ outcome: { name, status: "failed", detail } });
  const headers = {
    "content-type": "application/json",
    "x-api-key": config.apiKey,
  };
  const source = withDeclareIdFor(programId)(
    readFileSync(TEMPLATE_PATH, "utf8")
  );
  const requestBuild = () =>
    fetchImpl(new URL("/build", config.serverUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({ files: [["/src/lib.rs", source]] }),
      signal: AbortSignal.timeout(BUILD_TIMEOUT_MS),
    });
  try {
    let built = await requestBuild();
    const firstWait = built.status === 503 ? retryAfterMs(built) : undefined;
    if (firstWait !== undefined) {
      await sleep(firstWait);
      built = await requestBuild();
      if (built.status === 503 && retryAfterMs(built) !== undefined) {
        return {
          outcome: {
            name,
            status: "server-busy",
            detail: "the build queue was full twice (503 with Retry-After)",
          },
        };
      }
    }
    if (built.status === 401 || built.status === 403) {
      return failed(
        `build answered ${built.status}: the server refused SMOKE_SERVER_API_KEY; is it in PG_API_KEYS?`
      );
    }
    if (!built.ok) {
      const text = (await built.text()).slice(0, 300);
      return failed(`build answered ${built.status} ${text}`);
    }
    const body = await built.json();
    if (typeof body?.stderr !== "string" || typeof body?.uuid !== "string") {
      return failed("build answered 200 without `stderr` and `uuid`");
    }
    if (isCompileFailed(body.stderr)) {
      return failed(`build did not compile: ${tailOf(body.stderr)}`);
    }
    if (!body.uuid) {
      return failed("build answered 200 with an empty `uuid`");
    }
    const downloaded = await fetchImpl(
      new URL(`/deploy/${body.uuid}`, config.serverUrl),
      { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    );
    const binary = new Uint8Array(await downloaded.arrayBuffer());
    if (!downloaded.ok || !isElf(binary)) {
      return failed(
        `download answered ${downloaded.status} with ${binary.length} bytes that are not a program`
      );
    }
    return {
      outcome: { name, status: "ok", detail: `${binary.length} bytes` },
      binary,
    };
  } catch (e) {
    return failed(`no answer: ${messageOf(e)}`);
  }
};

/**
 * Deploys the binary to one cluster and closes it, retrying the deploy once.
 * Every exit after the payer's keypair is written closes all of the payer's
 * buffers, this run's and any an earlier run left: a deploy refused after the
 * upload, as in HOO-3097, leaves the buffer holding its rent.
 *
 * A deploy refused after the cluster answered is `failed`, whatever the
 * cluster does next: the refusal is what this job exists to catch, and a
 * throttling RPC must not turn it into a notice. A program that deployed but
 * would not close is `failed` too: each run would strand its rent and drain
 * the wallet.
 *
 * @param {typeof fetch} fetchImpl
 * @param {(ms: number) => Promise<void>} pause waits between tries
 * @param {{ work: Cli, cleanup: Cli }} clis `cleanup`, for the closes, may run
 *   into the reserve that `work` stops before
 * @param {{ binaryPath: string, length: number, programKeypath: string, programId: string, dir: string }} program
 * @returns {(cluster: { name: string, rpcUrl: string, airdropSol: number, keypair?: string }) => Promise<Outcome>}
 */
export const deployWith =
  (fetchImpl) => (pause) => (clis) => (program) => async (cluster) => {
    const { work: cli, cleanup } = clis;
    const { name, rpcUrl } = cluster;
    const { binaryPath, length, programKeypath, programId, dir } = program;
    if (!cluster.keypair) {
      return { name, status: "not-configured", detail: "" };
    }
    const rpc = rpcWith(fetchImpl)(rpcUrl);
    const origin = originOf(rpcUrl);
    const redact = redactFor([rpcUrl]);
    const problem = await clusterProblemOf(rpc);
    if (problem) {
      return {
        name,
        status: problem.status,
        detail: `${origin}: ${problem.reason}`,
      };
    }

    const payerPath = join(dir, `${name}-payer.json`);
    writeFileSync(payerPath, cluster.keypair, { mode: 0o600 });
    const base = ["--keypair", payerPath, "--url", rpcUrl];
    const closeBuffers = async () => {
      try {
        await cleanup("solana", ["program", "close", "--buffers", ...base]);
        return undefined;
      } catch (e) {
        console.warn(
          `${name}: could not close buffers: ${redact(messageOf(e))}`
        );
        return `buffers (${messageOf(e)})`;
      }
    };

    const deployed = async () => {
      const address = await cli("solana-keygen", ["pubkey", payerPath]);
      const refused = await topUpWith(pause)(rpc)(cluster.airdropSol)(address);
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
      const warning =
        balance < needed + LOW_WATER_LAMPORTS ? funding : undefined;

      let deployError;
      let landing;
      for (const attempt of [1, 2]) {
        try {
          await cli("solana", [
            "program",
            "deploy",
            binaryPath,
            "--program-id",
            programKeypath,
            "--use-rpc",
            ...base,
          ]);
          deployError = undefined;
          break;
        } catch (e) {
          deployError = e;
          // The CLI can fail after the deploy landed (a confirmation timeout);
          // a retry would then fail "already in use" and never close it
          landing = await landingOf(rpc, programId);
          if (landing === "landed") {
            deployError = undefined;
            break;
          }
          await closeBuffers();
          if (landing === "unknown") break;
          if (attempt === 1) await pause(DEPLOY_RETRY_MS);
        }
      }
      if (deployError) {
        const after = await clusterProblemOf(rpc);
        const then = after
          ? ` (then the cluster stopped answering: ${after.reason})`
          : "";
        const what = isTimedOut(deployError)
          ? "deploy ran out of time"
          : "deploy refused";
        const unchecked =
          landing === "unknown"
            ? {
                leftover: `${programId}, if the deploy landed: the cluster did not say, so it was not retried or closed`,
              }
            : {};
        return {
          name,
          status: "failed",
          detail: `${what}: ${messageOf(deployError)}${then}`,
          ...unchecked,
        };
      }

      // The loader refuses to close a program in the slot that deployed it
      // ("Program was deployed in this block already"), so each try waits
      // `CLOSE_RETRY_MS` first
      let closeError;
      for (const attempt of [1, 2, 3, 4, 5]) {
        try {
          await pause(CLOSE_RETRY_MS);
          await cleanup("solana", [
            "program",
            "close",
            programId,
            "--bypass-warning",
            ...base,
          ]);
          closeError = undefined;
          break;
        } catch (e) {
          closeError = `after ${attempt} tries: ${messageOf(e)}`;
        }
      }
      if (closeError) {
        return {
          name,
          status: "failed",
          detail: `deployed ${programId}, but it would not close, which strands its rent (${closeError})`,
          ...(warning ? { warning } : {}),
        };
      }
      return {
        name,
        status: "ok",
        detail: `deployed ${programId}`,
        ...(warning ? { warning } : {}),
      };
    };

    try {
      let outcome;
      try {
        outcome = await deployed();
      } catch (e) {
        // A step before the deploy threw: a cluster that stopped answering is a
        // notice, anything else is ours
        const after = await clusterProblemOf(rpc);
        outcome = after
          ? { name, status: after.status, detail: `${origin}: ${messageOf(e)}` }
          : { name, status: "failed", detail: messageOf(e) };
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
 * `outcome` judged for the run's trigger: right after a release moved traffic,
 * a build server too busy to build twice is the release's fault until shown
 * otherwise, so it alerts; on a scheduled run it stays a notice.
 *
 * @param {string} trigger
 */
export const afterReleaseFor = (trigger) => (outcome) =>
  trigger === "release" && outcome.status === "server-busy"
    ? {
        name: outcome.name,
        status: "failed",
        detail: `${outcome.detail}, right after a release`,
      }
    : outcome;

/**
 * The whole run: build once, deploy to each cluster, report. Returns the
 * verdict and the report, with every RPC URL cut to its origin.
 *
 * @param {typeof fetch} fetchImpl
 * @returns {(config: ReturnType<typeof readConfig>) => Promise<{ verdict: "ok" | "notice" | "alert", report: string }>}
 */
export const smokeWith = (fetchImpl) => async (config) => {
  const workEnd = Date.now() + RUN_BUDGET_MS;
  const cli = cliWith(workEnd);
  const clis = { work: cli, cleanup: cliWith(workEnd + CLEANUP_RESERVE_MS) };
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

    const { outcome: built, binary } = await buildWith(fetchImpl)(config)(
      programId
    );
    const build = afterReleaseFor(config.trigger)(built);
    const clusters = [];
    if (binary) {
      const binaryPath = join(dir, "program.so");
      writeFileSync(binaryPath, binary);
      const deploy = deployWith(fetchImpl)(sleep)(clis)({
        binaryPath,
        length: binary.length,
        programKeypath,
        programId,
        dir,
      });
      for (const cluster of config.clusters) {
        clusters.push(await deploy(cluster));
      }
    } else {
      for (const cluster of config.clusters) {
        clusters.push({ name: cluster.name, status: "skipped", detail: "" });
      }
    }

    const outcomes = { build, clusters };
    const redact = redactFor(config.clusters.map((c) => c.rpcUrl));
    return {
      verdict: verdictOf(outcomes),
      report: redact(reportFor(config)(outcomes)),
    };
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
  const env = process.env;
  // Tells the workflow's fallback step that the report reached its channel,
  // so it posts nothing twice; a run killed first, or a post that did not
  // land, is the fallback's to report
  const markReported = () => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "reported=true\n");
  };
  const slackFromEnv = {
    token: env.SLACK_BOT_TOKEN?.trim() || undefined,
    alerts: env.SLACK_ALERTS_CHANNEL?.trim() || undefined,
    notices: env.SLACK_NOTICES_CHANNEL?.trim() || undefined,
  };
  try {
    // `Endpoint` is a TypeScript enum: the workflow runs Node with
    // --experimental-transform-types, and the tests never load it
    const { Endpoint } = await import(
      "../src/entities/cluster/model/endpoint.ts"
    );
    const config = readConfig(
      { devnet: Endpoint.DEVNET, testnet: Endpoint.TESTNET },
      env
    );
    const { verdict, report } = await smokeWith(fetch)(config);
    console.log(report);
    if (config.summaryPath) appendFileSync(config.summaryPath, `${report}\n`);
    if (await postReportWith(fetch)(config.slack)(verdict, report)) {
      markReported();
    }
    if (verdict === "notice") {
      console.log("::warning::Server smoke reported a notice; see the report");
    }
    process.exitCode = exitCodeFor(verdict);
  } catch (e) {
    console.error(`::error::${messageOf(e)}`);
    process.exitCode = 1;
    // A run that could not check anything is an alert too: without it a
    // broken schedule goes quiet in Slack. The settings come from the
    // environment, since reading the config may be what failed
    const runLine =
      env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
        ? `\nRun: ${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
        : "";
    const delivered = await postReportWith(fetch)(slackFromEnv)(
      "alert",
      `Server smoke could not run: ${messageOf(e)}${runLine}`
    );
    if (delivered) markReported();
  }
}
