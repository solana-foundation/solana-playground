import assert from "node:assert/strict";
import test, { describe } from "node:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isCompileFailed } from "../src/commands/build/compile-failed.mjs";
import { TEST_ENDPOINT } from "../src/test-utils/endpoints.mjs";
import {
  afterReleaseFor,
  buildWith,
  channelFor,
  deployWith,
  exitCodeFor,
  fundingNoteFor,
  headingFor,
  isElf,
  lamportsNeededFor,
  originOf,
  postReportWith,
  readConfig,
  redactFor,
  rentSizesFor,
  reportFor,
  rpcWith,
  verdictOf,
  withDeclareIdFor,
} from "./server-smoke.mjs";

const ENDPOINTS = {
  devnet: TEST_ENDPOINT.DEVNET,
  testnet: TEST_ENDPOINT.TESTNET,
};

const REQUIRED = {
  SMOKE_SERVER_URL: "https://server.example",
  SMOKE_SERVER_API_KEY: "made-up-key",
};

/** A made-up keypair file's content: the JSON array of 64 bytes solana-keygen writes */
const KEYPAIR = JSON.stringify(Array.from({ length: 64 }, (_, i) => i));

const SLACK = {
  token: "made-up-token",
  alerts: "#alerts",
  notices: "#notices",
};

const outcome = (name, status) => ({ name, status, detail: "" });
const ok = (name) => outcome(name, "ok");
const outcomesOf = (build, clusters) => ({ build, clusters });
const passedWith = (field, value) => ({
  name: "devnet",
  status: "ok",
  detail: "",
  [field]: value,
});

describe("readConfig", () => {
  test("refuses to run without the server's URL or key", () => {
    assert.throws(() => readConfig(ENDPOINTS, {}), /SMOKE_SERVER_URL/);
    assert.throws(
      () =>
        readConfig(ENDPOINTS, { SMOKE_SERVER_URL: "https://server.example" }),
      /SMOKE_SERVER_API_KEY/
    );
  });

  test("refuses to run with a key but no server URL", () => {
    assert.throws(
      () =>
        readConfig(ENDPOINTS, {
          SMOKE_SERVER_URL: " ",
          SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
        }),
      /must be set/
    );
  });

  test("refuses a cluster with no RPC URL", () => {
    assert.throws(
      () => readConfig({ devnet: TEST_ENDPOINT.DEVNET }, REQUIRED),
      /No RPC URL for testnet/
    );
  });

  test("reads each cluster's keypair and falls back to the public endpoints", () => {
    const config = readConfig(ENDPOINTS, {
      SMOKE_SERVER_URL: REQUIRED.SMOKE_SERVER_URL,
      SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
      SMOKE_DEVNET_KEYPAIR: KEYPAIR,
      SMOKE_TESTNET_RPC_URL: "https://testnet.example",
    });
    assert.deepEqual(
      config.clusters.map((c) => [c.name, c.rpcUrl, c.keypair]),
      [
        ["devnet", TEST_ENDPOINT.DEVNET, KEYPAIR],
        ["testnet", "https://testnet.example", undefined],
      ]
    );
  });

  test("refuses a keypair that is not 64 bytes, naming the variable but not the value", () => {
    assert.throws(
      () =>
        readConfig(ENDPOINTS, {
          SMOKE_SERVER_URL: REQUIRED.SMOKE_SERVER_URL,
          SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
          SMOKE_DEVNET_KEYPAIR: "4wBqpZM9made-up-base58",
        }),
      (e) =>
        /SMOKE_DEVNET_KEYPAIR is not the JSON array/.test(e.message) &&
        !e.message.includes("made-up-base58")
    );
  });

  test("refuses URLs that do not parse, naming the variable but not the value", () => {
    assert.throws(
      () =>
        readConfig(ENDPOINTS, {
          SMOKE_SERVER_URL: "server.example",
          SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
        }),
      /^Error: SMOKE_SERVER_URL is not a URL$/
    );
    assert.throws(
      () =>
        readConfig(ENDPOINTS, {
          SMOKE_SERVER_URL: REQUIRED.SMOKE_SERVER_URL,
          SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
          SMOKE_TESTNET_RPC_URL: "testnet.example/made-up-key",
        }),
      /^Error: SMOKE_TESTNET_RPC_URL is not a URL$/
    );
  });

  test("leaves Slack unset when its variables are empty", () => {
    const config = readConfig(ENDPOINTS, {
      SMOKE_SERVER_URL: REQUIRED.SMOKE_SERVER_URL,
      SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
      SLACK_BOT_TOKEN: "",
      SLACK_ALERTS_CHANNEL: " ",
    });
    assert.deepEqual(config.slack, {
      token: undefined,
      alerts: undefined,
      notices: undefined,
    });
  });

  test("builds the run's link from GitHub's variables", () => {
    const config = readConfig(ENDPOINTS, {
      SMOKE_SERVER_URL: REQUIRED.SMOKE_SERVER_URL,
      SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_RUN_ID: "42",
    });
    assert.equal(
      config.runUrl,
      "https://github.com/owner/repo/actions/runs/42"
    );
  });
});

describe("originOf and redactFor", () => {
  test("cuts a private RPC URL to its origin", () => {
    assert.equal(
      originOf("https://devnet.rpc.test/v1/?api-key=made-up"),
      "https://devnet.rpc.test"
    );
  });

  test("replaces every RPC URL in a report with its origin", () => {
    const url = "https://devnet.rpc.test/?api-key=made-up";
    assert.equal(
      redactFor([url])(`- devnet FAILED: --url ${url} refused; ${url}`),
      "- devnet FAILED: --url https://devnet.rpc.test refused; https://devnet.rpc.test"
    );
  });

  test("replaces the URL a CLI prints normalised", () => {
    const url = "https://devnet.rpc.test?api-key=made-up";
    assert.equal(
      redactFor([url])(
        "error sending request for url (https://devnet.rpc.test/?api-key=made-up)"
      ),
      "error sending request for url (https://devnet.rpc.test)"
    );
  });
});

describe("withDeclareIdFor", () => {
  test("sets the program id the template declares", () => {
    const source =
      'use x;\ndeclare_id!("11111111111111111111111111111111");\nmod a {}';
    assert.equal(
      withDeclareIdFor("Prog1111")(source),
      'use x;\ndeclare_id!("Prog1111");\nmod a {}'
    );
  });

  test("replaces the template's own declaration", async () => {
    const { readFileSync } = await import("node:fs");
    const template = readFileSync(
      new URL("../src/frameworks/anchor/files/src/lib.rs", import.meta.url),
      "utf8"
    );
    assert.match(
      withDeclareIdFor("Prog1111")(template),
      /declare_id!\("Prog1111"\);/
    );
  });
});

describe("build checks", () => {
  test("reads the compiler's failure line", () => {
    assert.equal(isCompileFailed("error: could not compile `x`"), true);
    assert.equal(isCompileFailed("Finished release"), false);
  });

  test("accepts the ELF magic number only", () => {
    assert.equal(isElf(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2])), true);
    assert.equal(isElf(new TextEncoder().encode("<html>")), false);
    assert.equal(isElf(new Uint8Array([])), false);
  });
});

const ELF = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
const json = (body, status) => new Response(JSON.stringify(body), { status });

/**
 * A build server that answers `/build` with each of `builds` in turn, and
 * `/deploy/<uuid>` with `download`; `requests` records what it was sent
 */
const serverFake = (builds, download, requests = []) => {
  let call = 0;
  return async (url, init) => {
    requests.push({ path: new URL(url).pathname, init });
    if (new URL(url).pathname === "/build") {
      const answer = builds[Math.min(call, builds.length - 1)];
      call += 1;
      return answer();
    }
    return download();
  };
};
const buildOn = (fetchImpl) =>
  buildWith(fetchImpl)({
    serverUrl: REQUIRED.SMOKE_SERVER_URL,
    apiKey: REQUIRED.SMOKE_SERVER_API_KEY,
  })("Prog1111");
const built = () => json({ stderr: "Finished release", uuid: "u1" }, 200);
const binary = () => new Response(ELF, { status: 200 });

describe("buildWith", () => {
  test("passes with the downloaded program", async () => {
    const result = await buildOn(serverFake([built], binary));
    assert.equal(result.outcome.status, "ok");
    assert.deepEqual(result.binary, ELF);
  });

  test("sends the key and the program id, and downloads the build's uuid", async () => {
    const requests = [];
    await buildOn(serverFake([built], binary, requests));
    assert.deepEqual(
      requests.map((r) => [r.path, r.init.headers["x-api-key"]]),
      [
        ["/build", "made-up-key"],
        ["/deploy/u1", "made-up-key"],
      ]
    );
    const [[path, source]] = JSON.parse(requests[0].init.body).files;
    assert.equal(path, "/src/lib.rs");
    assert.match(source, /declare_id!\("Prog1111"\);/);
  });

  test("fails a build that answers an empty uuid", async () => {
    const empty = () => json({ stderr: "Finished release", uuid: "" }, 200);
    const result = await buildOn(serverFake([empty], binary));
    assert.equal(result.outcome.status, "failed");
    assert.match(result.outcome.detail, /empty `uuid`/);
  });

  test("fails a compile error the server answers 200 for", async () => {
    const failed = () =>
      json({ stderr: "error: could not compile `x`", uuid: "u1" }, 200);
    const result = await buildOn(serverFake([failed], binary));
    assert.equal(result.outcome.status, "failed");
    assert.match(result.outcome.detail, /did not compile/);
    assert.equal(result.binary, undefined);
  });

  test("fails a 200 that lacks the build's fields", async () => {
    const result = await buildOn(serverFake([() => json({}, 200)], binary));
    assert.equal(result.outcome.status, "failed");
    assert.match(result.outcome.detail, /without `stderr` and `uuid`/);
  });

  test("fails a download that is not a program", async () => {
    const page = () => new Response("<html>", { status: 200 });
    const result = await buildOn(serverFake([built], page));
    assert.equal(result.outcome.status, "failed");
    assert.match(result.outcome.detail, /not a program/);
  });

  test("names the key when the server refuses it", async () => {
    const refused = () => new Response("", { status: 401 });
    const result = await buildOn(serverFake([refused], binary));
    assert.equal(result.outcome.status, "failed");
    assert.match(result.outcome.detail, /SMOKE_SERVER_API_KEY/);
  });

  test("fails a 503 without Retry-After, which is an outage, not a queue", async () => {
    const down = () => new Response("", { status: 503 });
    const result = await buildOn(serverFake([down], binary));
    assert.equal(result.outcome.status, "failed");
    assert.match(result.outcome.detail, /503/);
  });

  test("fails a second 503 that drops Retry-After", async () => {
    const busy = () =>
      new Response("", { status: 503, headers: { "retry-after": "0" } });
    const down = () => new Response("", { status: 503 });
    const result = await buildOn(serverFake([busy, down], binary));
    assert.equal(result.outcome.status, "failed");
    assert.match(result.outcome.detail, /503/);
  });

  test("fails another error status", async () => {
    const broken = () => new Response("boom", { status: 500 });
    const result = await buildOn(serverFake([broken], binary));
    assert.equal(result.outcome.status, "failed");
    assert.match(result.outcome.detail, /500 boom/);
  });

  test("waits out one busy answer and passes", async () => {
    const busy = () =>
      new Response("", { status: 503, headers: { "retry-after": "0" } });
    const result = await buildOn(serverFake([busy, built], binary));
    assert.equal(result.outcome.status, "ok");
  });

  test("reports a server busy twice as busy, not failed", async () => {
    const busy = () =>
      new Response("", { status: 503, headers: { "retry-after": "0" } });
    const result = await buildOn(serverFake([busy, busy], binary));
    assert.equal(result.outcome.status, "server-busy");
  });

  test("fails a server that does not answer", async () => {
    const result = await buildOn(async () => {
      throw new Error("connect ECONNREFUSED");
    });
    assert.equal(result.outcome.status, "failed");
    assert.match(result.outcome.detail, /no answer: connect ECONNREFUSED/);
  });
});

describe("fundingNoteFor", () => {
  test("names the wallet, its balance, the need and the faucet", () => {
    assert.equal(
      fundingNoteFor({ address: "Payer1", refused: "closed" })({
        balance: 500_000_000,
        needed: 1_093_000_000,
      }),
      "Payer1 holds 0.500 SOL and a deploy needs 1.093; send it SOL (https://faucet.solana.com). The airdrop: closed."
    );
  });

  test("leaves the airdrop out when none was refused", () => {
    assert.equal(
      fundingNoteFor({ address: "Payer1" })({
        balance: 500_000_000,
        needed: 1_093_000_000,
      }),
      "Payer1 holds 0.500 SOL and a deploy needs 1.093; send it SOL (https://faucet.solana.com)."
    );
  });
});

describe("rentSizesFor", () => {
  test("sizes the buffer, the program data and the program account", () => {
    assert.deepEqual(rentSizesFor(1000), [1037, 1045, 36]);
  });
});

describe("lamportsNeededFor", () => {
  test("adds the accounts' rent to a fee margin", () => {
    assert.equal(lamportsNeededFor([10, 20, 30]), 60 + 20_000_000);
  });
});

describe("verdictOf", () => {
  test("is ok when every step passed", () => {
    assert.equal(
      verdictOf(outcomesOf(ok("build server"), [ok("devnet")])),
      "ok"
    );
  });

  test("alerts on a failed build or deploy", () => {
    assert.equal(
      verdictOf(
        outcomesOf(outcome("build server", "failed"), [
          outcome("devnet", "skipped"),
        ])
      ),
      "alert"
    );
    assert.equal(
      verdictOf(
        outcomesOf(ok("build server"), [
          outcome("devnet", "failed"),
          outcome("testnet", "wallet-low"),
        ])
      ),
      "alert"
    );
  });

  test("alerts on a missing keypair", () => {
    assert.equal(
      verdictOf(
        outcomesOf(ok("build server"), [outcome("devnet", "not-configured")])
      ),
      "alert"
    );
  });

  test("gives a notice when a check could not run", () => {
    for (const status of ["cluster-down", "wallet-low"]) {
      assert.equal(
        verdictOf(outcomesOf(ok("build server"), [outcome("devnet", status)])),
        "notice"
      );
    }
    assert.equal(
      verdictOf(
        outcomesOf(outcome("build server", "server-busy"), [
          outcome("devnet", "skipped"),
        ])
      ),
      "notice"
    );
  });

  test("gives a notice when a deploy passed on a wallet close to empty", () => {
    assert.equal(
      verdictOf(
        outcomesOf(ok("build server"), [passedWith("warning", "send it SOL")])
      ),
      "notice"
    );
  });

  test("gives a notice when a passing deploy left buffer rent behind", () => {
    assert.equal(
      verdictOf(
        outcomesOf(ok("build server"), [passedWith("leftover", "buffers")])
      ),
      "notice"
    );
  });

  test("gives a notice when every cluster was skipped after a passing build", () => {
    assert.equal(
      verdictOf(outcomesOf(ok("build server"), [outcome("devnet", "skipped")])),
      "notice"
    );
  });
});

describe("headingFor", () => {
  test("names the notice's reason", () => {
    assert.equal(
      headingFor(
        outcomesOf(ok("build server"), [outcome("devnet", "cluster-down")])
      ),
      "Server smoke: a check could not run"
    );
    assert.equal(
      headingFor(
        outcomesOf(ok("build server"), [passedWith("leftover", "buffers")])
      ),
      "Server smoke passed, but left rent behind"
    );
    assert.equal(
      headingFor(
        outcomesOf(ok("build server"), [passedWith("warning", "send it SOL")])
      ),
      "Server smoke passed; a smoke wallet is running low"
    );
  });

  test("tells a missing keypair from a broken deploy", () => {
    assert.equal(
      headingFor(
        outcomesOf(ok("build server"), [outcome("devnet", "not-configured")])
      ),
      "Server smoke is misconfigured: a smoke keypair is missing"
    );
  });
});

describe("reportFor", () => {
  test("names each step, the trigger and the run", () => {
    const report = reportFor({ trigger: "schedule", runUrl: "https://run" })(
      outcomesOf(ok("build server"), [
        { name: "devnet", status: "failed", detail: "deploy refused: x" },
        outcome("testnet", "cluster-down"),
      ])
    );
    assert.equal(
      report,
      [
        "Server smoke FAILED: deploys from Playground may be broken (schedule)",
        "- build server passed",
        "- devnet FAILED: deploy refused: x",
        "- testnet not checked: the cluster did not answer",
        "Run: https://run",
      ].join("\n")
    );
  });

  test("shows what was left behind and which wallet is low", () => {
    const report = reportFor({ trigger: "release" })(
      outcomesOf(ok("build server"), [
        {
          name: "devnet",
          status: "ok",
          detail: "deployed P",
          leftover: "buffers (x)",
          warning: "send it SOL",
        },
      ])
    );
    assert.equal(
      report,
      [
        "Server smoke passed, but left rent behind (release)",
        "- build server passed",
        "- devnet passed: deployed P (left behind: buffers (x)) (wallet low: send it SOL)",
      ].join("\n")
    );
  });
});

describe("exitCodeFor", () => {
  test("turns only an alert red", () => {
    assert.equal(exitCodeFor("alert"), 1);
    assert.equal(exitCodeFor("notice"), 0);
    assert.equal(exitCodeFor("ok"), 0);
  });
});

describe("channelFor", () => {
  test("sends an alert to the alerts channel and a notice to the notices channel", () => {
    assert.deepEqual(channelFor(SLACK)("alert"), {
      channel: "#alerts",
      variable: "SLACK_ALERTS_CHANNEL",
    });
    assert.deepEqual(channelFor(SLACK)("notice"), {
      channel: "#notices",
      variable: "SLACK_NOTICES_CHANNEL",
    });
    assert.equal(channelFor(SLACK)("ok"), undefined);
  });
});

describe("rpcWith", () => {
  test("returns the result and throws the RPC's error", async () => {
    const answer = (body) => async () => json(body, 200);
    assert.equal(
      await rpcWith(answer({ result: 7 }))("https://rpc")("getBalance", []),
      7
    );
    await assert.rejects(
      rpcWith(answer({ error: { message: "rate limited" } }))("https://rpc")(
        "requestAirdrop",
        []
      ),
      /requestAirdrop: rate limited/
    );
  });

  test("keeps an HTTP error's status", async () => {
    const throttled = async () => new Response("", { status: 429 });
    await assert.rejects(
      rpcWith(throttled)("https://rpc")("getBalance", []),
      (e) => e.cause.status === 429 && /HTTP 429/.test(e.message)
    );
  });
});

describe("postReportWith", () => {
  test("posts nothing for a passing run", async (t) => {
    const fetchImpl = t.mock.fn();
    assert.equal(await postReportWith(fetchImpl)(SLACK)("ok", "text"), true);
    assert.equal(fetchImpl.mock.callCount(), 0);
  });

  test("logs the report and posts nothing when there is no token", async (t) => {
    const fetchImpl = t.mock.fn();
    const log = t.mock.method(console, "log", () => undefined);
    const delivered = await postReportWith(fetchImpl)({
      token: undefined,
      alerts: "#alerts",
      notices: "#notices",
    })("alert", "text");
    assert.equal(delivered, true);
    assert.equal(fetchImpl.mock.callCount(), 0);
    assert.match(log.mock.calls[0].arguments[0], /not configured/);
  });

  test("annotates a token without the verdict's channel", async (t) => {
    const fetchImpl = t.mock.fn();
    const log = t.mock.method(console, "log", () => undefined);
    const delivered = await postReportWith(fetchImpl)({
      token: "made-up-token",
      alerts: undefined,
      notices: "#notices",
    })("alert", "text");
    assert.equal(delivered, false);
    assert.equal(fetchImpl.mock.callCount(), 0);
    assert.match(
      log.mock.calls[0].arguments[0],
      /^::error::SLACK_BOT_TOKEN is set but SLACK_ALERTS_CHANNEL is not/
    );
  });

  test("posts the text to the verdict's channel with the bot token", async (t) => {
    const fetchImpl = t.mock.fn(async () => json({ ok: true }, 200));
    assert.equal(
      await postReportWith(fetchImpl)(SLACK)("notice", "text"),
      true
    );
    const [url, init] = fetchImpl.mock.calls[0].arguments;
    assert.equal(url, "https://slack.com/api/chat.postMessage");
    assert.equal(init.headers.authorization, "Bearer made-up-token");
    assert.deepEqual(JSON.parse(init.body), {
      channel: "#notices",
      text: "text",
    });
  });

  test("annotates Slack's refusal without failing the run", async (t) => {
    const fetchImpl = async () =>
      json({ ok: false, error: "channel_not_found" }, 200);
    const log = t.mock.method(console, "log", () => undefined);
    assert.equal(
      await postReportWith(fetchImpl)(SLACK)("notice", "text"),
      false
    );
    assert.match(
      log.mock.calls[0].arguments[0],
      /^::warning::Slack refused the notice: channel_not_found/
    );
  });

  test("annotates a Slack that does not answer", async (t) => {
    const fetchImpl = async () => new Response("<html>", { status: 502 });
    const log = t.mock.method(console, "log", () => undefined);
    assert.equal(
      await postReportWith(fetchImpl)(SLACK)("alert", "text"),
      false
    );
    assert.match(
      log.mock.calls[0].arguments[0],
      /^::error::Slack did not answer/
    );
  });
});

describe("afterReleaseFor", () => {
  const busy = {
    name: "build server",
    status: "server-busy",
    detail: "the build queue was full twice",
  };

  test("alerts on a busy build server right after a release", () => {
    assert.deepEqual(afterReleaseFor("release")(busy), {
      name: "build server",
      status: "failed",
      detail: "the build queue was full twice, right after a release",
    });
  });

  test("keeps a busy build server a notice on a scheduled run", () => {
    assert.equal(afterReleaseFor("schedule")(busy), busy);
  });
});

/** An RPC's HTTP error, as an answer of `rpcFake` */
const httpError = (status) => ({ httpStatus: status });

/**
 * A cluster's RPC: each method answers `{ result }` from `answers`, or the
 * HTTP error `httpError` names; a function answers per call
 */
const rpcFake = (answers) => async (_url, init) => {
  const { method, params } = JSON.parse(init.body);
  const answer =
    typeof answers[method] === "function"
      ? answers[method](params)
      : answers[method];
  if (answer?.httpStatus !== undefined) {
    return new Response("", { status: answer.httpStatus });
  }
  return json({ jsonrpc: "2.0", id: 1, result: answer }, 200);
};

const HEALTHY = {
  getLatestBlockhash: { value: { blockhash: "hash" } },
  getBalance: { value: 5_000_000_000 },
  requestAirdrop: httpError(410),
  getMinimumBalanceForRentExemption: 1_000_000,
  getAccountInfo: { value: null },
};
const LANDED = { value: { executable: true } };

/** A CLI that records each call and answers through `answer` */
const cliFake = (answer) => {
  const calls = [];
  const cli = async (command, args) => {
    calls.push([command, ...args]);
    return answer(command, args);
  };
  return { cli, calls };
};
const isProgramDeploy = (args) => args[0] === "program" && args[1] === "deploy";
const isCloseOf = (target) => (args) =>
  args[0] === "program" && args[1] === "close" && args[2] === target;
const workCli = (deploy) =>
  cliFake((command, args) => {
    if (command === "solana-keygen") return "Payer1";
    if (isProgramDeploy(args)) return deploy();
    throw new Error(`unexpected ${command} ${args.join(" ")}`);
  });
const refusing = (message) => () => {
  throw new Error(message);
};
const passing = () => "";

describe("deployWith", () => {
  const dirs = [];
  const deployOn = (answers) => (clis) => (cluster) => {
    const dir = mkdtempSync(join(tmpdir(), "server-smoke-test-"));
    dirs.push(dir);
    return deployWith(rpcFake(answers))(async () => undefined)(clis)({
      binaryPath: join(dir, "program.so"),
      length: 100,
      programKeypath: join(dir, "program.json"),
      programId: "Prog1111",
      dir,
    })(cluster);
  };
  const devnet = {
    name: "devnet",
    rpcUrl: "https://devnet.rpc.test/?api-key=made-up",
    airdropSol: 2,
    keypair: KEYPAIR,
  };
  const quiet = (t) => t.mock.method(console, "warn", () => undefined);

  test.after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  test("deploys, then closes the program and the buffers through the cleanup CLI", async (t) => {
    quiet(t);
    const work = workCli(passing);
    const cleanup = cliFake(passing);
    const deployed = await deployOn(HEALTHY)({
      work: work.cli,
      cleanup: cleanup.cli,
    })(devnet);
    assert.deepEqual(deployed, {
      name: "devnet",
      status: "ok",
      detail: "deployed Prog1111",
    });
    const closes = cleanup.calls.map((c) => c.slice(1, 4).join(" "));
    assert.deepEqual(closes, [
      "program close Prog1111",
      "program close --buffers",
    ]);
    assert.ok(cleanup.calls[0].includes("--bypass-warning"));
    assert.equal(
      work.calls.some((c) => c[2] === "close"),
      false
    );
  });

  test("fails a deploy refused twice, even when the cluster then stops answering", async (t) => {
    quiet(t);
    let blockhashes = 0;
    const answers = {
      getLatestBlockhash: () => {
        blockhashes += 1;
        return blockhashes === 1 ? HEALTHY.getLatestBlockhash : httpError(503);
      },
      getBalance: HEALTHY.getBalance,
      requestAirdrop: HEALTHY.requestAirdrop,
      getMinimumBalanceForRentExemption:
        HEALTHY.getMinimumBalanceForRentExemption,
      getAccountInfo: HEALTHY.getAccountInfo,
    };
    const work = workCli(refusing("Error: Deploying program failed"));
    const deployed = await deployOn(answers)({
      work: work.cli,
      cleanup: cliFake(passing).cli,
    })(devnet);
    assert.equal(deployed.status, "failed");
    assert.match(
      deployed.detail,
      /^deploy refused: Error: Deploying program failed \(then the cluster stopped answering: getLatestBlockhash: HTTP 503\)$/
    );
    assert.equal(
      work.calls.filter((c) => isProgramDeploy(c.slice(1))).length,
      2
    );
  });

  test("closes a deploy that landed although the CLI failed", async (t) => {
    quiet(t);
    const answers = {
      getLatestBlockhash: HEALTHY.getLatestBlockhash,
      getBalance: HEALTHY.getBalance,
      requestAirdrop: HEALTHY.requestAirdrop,
      getMinimumBalanceForRentExemption:
        HEALTHY.getMinimumBalanceForRentExemption,
      getAccountInfo: LANDED,
    };
    const work = workCli(refusing("confirmation timed out"));
    const cleanup = cliFake(passing);
    const deployed = await deployOn(answers)({
      work: work.cli,
      cleanup: cleanup.cli,
    })(devnet);
    assert.equal(deployed.status, "ok");
    assert.equal(
      work.calls.filter((c) => isProgramDeploy(c.slice(1))).length,
      1
    );
    assert.ok(cleanup.calls.some((c) => isCloseOf("Prog1111")(c.slice(1))));
  });

  test("does not retry a deploy whose landing the cluster would not confirm", async (t) => {
    quiet(t);
    const answers = {
      getLatestBlockhash: HEALTHY.getLatestBlockhash,
      getBalance: HEALTHY.getBalance,
      requestAirdrop: HEALTHY.requestAirdrop,
      getMinimumBalanceForRentExemption:
        HEALTHY.getMinimumBalanceForRentExemption,
      getAccountInfo: httpError(500),
    };
    const work = workCli(refusing("confirmation timed out"));
    const deployed = await deployOn(answers)({
      work: work.cli,
      cleanup: cliFake(passing).cli,
    })(devnet);
    assert.equal(deployed.status, "failed");
    assert.match(deployed.leftover, /^Prog1111, if the deploy landed/);
    assert.equal(
      work.calls.filter((c) => isProgramDeploy(c.slice(1))).length,
      1
    );
  });

  test("says a deploy ran out of time rather than that it was refused", async (t) => {
    quiet(t);
    const timedOut = () => {
      throw new Error("timed out after 300 s", { cause: { timedOut: true } });
    };
    const deployed = await deployOn(HEALTHY)({
      work: workCli(timedOut).cli,
      cleanup: cliFake(passing).cli,
    })(devnet);
    assert.equal(deployed.status, "failed");
    assert.match(
      deployed.detail,
      /^deploy ran out of time: timed out after 300 s$/
    );
  });

  test("fails a program that would not close after five tries", async (t) => {
    quiet(t);
    const cleanup = cliFake((_command, args) => {
      if (isCloseOf("Prog1111")(args)) {
        throw new Error("Program was deployed in this block already");
      }
      return "";
    });
    const deployed = await deployOn(HEALTHY)({
      work: workCli(passing).cli,
      cleanup: cleanup.cli,
    })(devnet);
    assert.equal(deployed.status, "failed");
    assert.match(
      deployed.detail,
      /would not close, which strands its rent \(after 5 tries/
    );
    assert.equal(
      cleanup.calls.filter((c) => isCloseOf("Prog1111")(c.slice(1))).length,
      5
    );
  });

  test("names buffers it could not close beside the deployed", async (t) => {
    quiet(t);
    const cleanup = cliFake((_command, args) => {
      if (isCloseOf("--buffers")(args)) throw new Error("buffer close refused");
      return "";
    });
    const deployed = await deployOn(HEALTHY)({
      work: workCli(passing).cli,
      cleanup: cleanup.cli,
    })(devnet);
    assert.equal(deployed.status, "ok");
    assert.equal(deployed.leftover, "buffers (buffer close refused)");
  });

  test("reports a wallet too low to deploy, and warns on one running low", async (t) => {
    quiet(t);
    const withBalance = (lamports) => ({
      getLatestBlockhash: HEALTHY.getLatestBlockhash,
      getBalance: { value: lamports },
      requestAirdrop: HEALTHY.requestAirdrop,
      getMinimumBalanceForRentExemption:
        HEALTHY.getMinimumBalanceForRentExemption,
      getAccountInfo: HEALTHY.getAccountInfo,
    });
    const clis = () => ({
      work: workCli(passing).cli,
      cleanup: cliFake(passing).cli,
    });
    const low = await deployOn(withBalance(0))(clis())(devnet);
    assert.equal(low.status, "wallet-low");
    assert.match(low.detail, /^Payer1 holds 0\.000 SOL/);
    const runningLow = await deployOn(withBalance(100_000_000))(clis())(devnet);
    assert.equal(runningLow.status, "ok");
    assert.match(runningLow.warning, /^Payer1 holds 0\.100 SOL/);
  });

  test("fails an RPC that refuses the URL's key, and calls one that is down a notice", async (t) => {
    quiet(t);
    const clis = () => ({
      work: workCli(passing).cli,
      cleanup: cliFake(passing).cli,
    });
    const answering = (status) => ({ getLatestBlockhash: status });
    const refused = await deployOn(answering(httpError(401)))(clis())(devnet);
    assert.equal(refused.status, "failed");
    assert.match(refused.detail, /the RPC refused the URL or its key/);
    const down = await deployOn(answering(httpError(503)))(clis())(devnet);
    assert.equal(down.status, "cluster-down");
  });

  test("checks nothing on a cluster with no keypair", async () => {
    const work = workCli(passing);
    const deployed = await deployOn(HEALTHY)({
      work: work.cli,
      cleanup: cliFake(passing).cli,
    })({ name: "testnet", rpcUrl: "https://testnet.rpc.test", airdropSol: 1 });
    assert.deepEqual(deployed, {
      name: "testnet",
      status: "not-configured",
      detail: "",
    });
    assert.equal(work.calls.length, 0);
  });
});
