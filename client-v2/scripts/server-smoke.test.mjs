import assert from "node:assert/strict";
import test, { describe } from "node:test";

import { TEST_ENDPOINT } from "../src/test-utils/endpoints.mjs";
import {
  fundingNoteFor,
  isCompileFailed,
  isElf,
  lamportsNeededFor,
  postSlackWith,
  readConfig,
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

const outcome = (name, status) => ({ name, status, detail: "" });
const ok = (name) => outcome(name, "ok");
const outcomesOf = (build, clusters) => ({ build, clusters });

describe("readConfig", () => {
  test("refuses to run without the server's URL or key", () => {
    assert.throws(() => readConfig({}, ENDPOINTS), /SMOKE_SERVER_URL/);
    assert.throws(
      () =>
        readConfig({ SMOKE_SERVER_URL: "https://server.example" }, ENDPOINTS),
      /SMOKE_SERVER_API_KEY/
    );
  });

  test("reads each cluster's keypair and falls back to the public endpoints", () => {
    const config = readConfig(
      {
        SMOKE_SERVER_URL: REQUIRED.SMOKE_SERVER_URL,
        SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
        SMOKE_DEVNET_KEYPAIR: "[1,2,3]",
        SMOKE_TESTNET_RPC_URL: "https://testnet.example",
      },
      ENDPOINTS
    );
    assert.deepEqual(
      config.clusters.map((c) => [c.name, c.rpcUrl, c.keypair]),
      [
        ["devnet", TEST_ENDPOINT.DEVNET, "[1,2,3]"],
        ["testnet", "https://testnet.example", undefined],
      ]
    );
  });

  test("leaves Slack unset when its variables are empty", () => {
    const config = readConfig(
      {
        SMOKE_SERVER_URL: REQUIRED.SMOKE_SERVER_URL,
        SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
        SLACK_BOT_TOKEN: "",
        SLACK_ALERTS_CHANNEL: " ",
      },
      ENDPOINTS
    );
    assert.deepEqual(config.slack, {
      token: undefined,
      alerts: undefined,
      notices: undefined,
    });
  });

  test("builds the run's link from GitHub's variables", () => {
    const config = readConfig(
      {
        SMOKE_SERVER_URL: REQUIRED.SMOKE_SERVER_URL,
        SMOKE_SERVER_API_KEY: REQUIRED.SMOKE_SERVER_API_KEY,
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_RUN_ID: "42",
      },
      ENDPOINTS
    );
    assert.equal(
      config.runUrl,
      "https://github.com/owner/repo/actions/runs/42"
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
  test("isCompileFailed reads the compiler's failure line", () => {
    assert.equal(isCompileFailed("error: could not compile `x`"), true);
    assert.equal(isCompileFailed("Finished release"), false);
  });

  test("isElf accepts the ELF magic number only", () => {
    assert.equal(isElf(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 2])), true);
    assert.equal(isElf(new TextEncoder().encode("<html>")), false);
    assert.equal(isElf(new Uint8Array([])), false);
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
});

describe("lamportsNeededFor", () => {
  test("adds the rent of the buffer, program data and program to a fee margin", () => {
    assert.deepEqual(rentSizesFor(1000), [1037, 1045, 36]);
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

  test("gives a notice when a check could not run", () => {
    for (const status of ["cluster-down", "wallet-low", "not-configured"]) {
      assert.equal(
        verdictOf(outcomesOf(ok("build server"), [outcome("devnet", status)])),
        "notice"
      );
    }
  });

  test("gives a notice when a deploy passed on a wallet close to empty", () => {
    const low = {
      name: "devnet",
      status: "ok",
      detail: "",
      warning: "send it SOL",
    };
    assert.equal(verdictOf(outcomesOf(ok("build server"), [low])), "notice");
  });

  test("gives a notice when a passing deploy left rent behind", () => {
    const leftBehind = {
      name: "devnet",
      status: "ok",
      detail: "",
      leftover: "program X",
    };
    assert.equal(
      verdictOf(outcomesOf(ok("build server"), [leftBehind])),
      "notice"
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
});

describe("rpcWith", () => {
  test("returns the result and throws the RPC's error", async () => {
    const answer = (body) => async () =>
      new Response(JSON.stringify(body), { status: 200 });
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
});

describe("postSlackWith", () => {
  test("only logs when Slack is not configured", async (t) => {
    const fetchImpl = t.mock.fn();
    const log = t.mock.method(console, "log", () => undefined);
    await postSlackWith(fetchImpl)(undefined)("#alerts", "text");
    await postSlackWith(fetchImpl)("made-up-token")(undefined, "text");
    assert.equal(fetchImpl.mock.callCount(), 0);
    assert.equal(log.mock.callCount(), 2);
  });

  test("posts the text to the channel with the bot token", async (t) => {
    const fetchImpl = t.mock.fn(
      async () => new Response(JSON.stringify({ ok: true }))
    );
    await postSlackWith(fetchImpl)("made-up-token")("#alerts", "text");
    const [url, init] = fetchImpl.mock.calls[0].arguments;
    assert.equal(url, "https://slack.com/api/chat.postMessage");
    assert.equal(init.headers.authorization, "Bearer made-up-token");
    assert.deepEqual(JSON.parse(init.body), {
      channel: "#alerts",
      text: "text",
    });
  });

  test("logs Slack's refusal without failing the run", async (t) => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ ok: false, error: "channel_not_found" }));
    const error = t.mock.method(console, "error", () => undefined);
    await postSlackWith(fetchImpl)("made-up-token")("#alerts", "text");
    assert.match(error.mock.calls[0].arguments[0], /channel_not_found/);
  });
});
