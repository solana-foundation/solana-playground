import assert from "node:assert/strict";
import test, { describe } from "node:test";

import { TEST_ENDPOINT } from "../src/test-utils/endpoints.mjs";
import {
  buildWith,
  channelFor,
  exitCodeFor,
  fundingNoteFor,
  headingFor,
  isCompileFailed,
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
      SMOKE_DEVNET_KEYPAIR: "[1,2,3]",
      SMOKE_TESTNET_RPC_URL: "https://testnet.example",
    });
    assert.deepEqual(
      config.clusters.map((c) => [c.name, c.rpcUrl, c.keypair]),
      [
        ["devnet", TEST_ENDPOINT.DEVNET, "[1,2,3]"],
        ["testnet", "https://testnet.example", undefined],
      ]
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

/** A build server that answers `/build` with each of `builds` in turn, and `/deploy/<uuid>` with `download` */
const serverFake = (builds, download) => {
  let call = 0;
  return async (url) => {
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
    await postReportWith(fetchImpl)(SLACK)("ok", "text");
    assert.equal(fetchImpl.mock.callCount(), 0);
  });

  test("only logs when there is no token", async (t) => {
    const fetchImpl = t.mock.fn();
    const log = t.mock.method(console, "log", () => undefined);
    await postReportWith(fetchImpl)({
      token: undefined,
      alerts: "#alerts",
      notices: "#notices",
    })("alert", "text");
    assert.equal(fetchImpl.mock.callCount(), 0);
    assert.match(log.mock.calls[0].arguments[0], /not configured/);
  });

  test("annotates a token without the verdict's channel", async (t) => {
    const fetchImpl = t.mock.fn();
    const log = t.mock.method(console, "log", () => undefined);
    await postReportWith(fetchImpl)({
      token: "made-up-token",
      alerts: undefined,
      notices: "#notices",
    })("alert", "text");
    assert.equal(fetchImpl.mock.callCount(), 0);
    assert.match(
      log.mock.calls[0].arguments[0],
      /^::error::SLACK_BOT_TOKEN is set but SLACK_ALERTS_CHANNEL is not/
    );
  });

  test("posts the text to the verdict's channel with the bot token", async (t) => {
    const fetchImpl = t.mock.fn(async () => json({ ok: true }, 200));
    await postReportWith(fetchImpl)(SLACK)("notice", "text");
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
    await postReportWith(fetchImpl)(SLACK)("notice", "text");
    assert.match(
      log.mock.calls[0].arguments[0],
      /^::warning::Slack refused the notice: channel_not_found/
    );
  });

  test("annotates a Slack that does not answer", async (t) => {
    const fetchImpl = async () => new Response("<html>", { status: 502 });
    const log = t.mock.method(console, "log", () => undefined);
    await postReportWith(fetchImpl)(SLACK)("alert", "text");
    assert.match(
      log.mock.calls[0].arguments[0],
      /^::error::Slack did not answer/
    );
  });
});
