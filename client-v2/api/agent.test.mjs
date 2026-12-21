import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { AGENT_SUFFIXES } from "../src/shared/config/server-env.mjs";

// The browser's probe (`probeDefaultBackend`) reads this answer: a boolean
// `configured`, and the model by id or `null`. The key never leaves.
const load = async () => {
  const url = new URL("./agent.mjs", import.meta.url);
  url.searchParams.set("t", String(Math.random()));
  return import(url.href);
};

const makeRes = () => ({
  statusCode: 0,
  headers: {},
  body: "",
  setHeader(k, v) {
    this.headers[k] = v;
  },
  end(b) {
    this.body = b ?? "";
  },
});

/** What sign-in needs: the default backend is served only where it can sign a user in */
const SIGN_IN = {
  DATABASE_URL: "postgres://test@localhost/test",
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
  AUTH_SECRET: "test-auth-secret",
};

/** Every deprecated name `agentEnv` falls back to, which an old `.env` may set */
const DEPRECATED_VARS = AGENT_SUFFIXES.map((suffix) => `AGENT_${suffix}`);

const AGENT_VARS = [
  "PG_AI_API_KEY",
  "PG_AI_MODEL",
  "AUTH_OAUTH_PROXY_URL",
  "DATABASE_URL",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "AUTH_SECRET",
];

const configureSignIn = () => Object.assign(process.env, SIGN_IN);

describe("GET /api/agent", () => {
  /** What `yarn test-api` loaded from `.env`, put back after each case */
  const saved = {};

  beforeEach(() => {
    for (const list of [AGENT_VARS, DEPRECATED_VARS]) {
      for (const name of list) {
        saved[name] = process.env[name];
        delete process.env[name];
      }
    }
  });

  afterEach(() => {
    mock.restoreAll();
    for (const list of [AGENT_VARS, DEPRECATED_VARS]) {
      for (const name of list) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    }
  });

  const get = async () => {
    const mod = await load();
    const res = makeRes();
    await mod.default({ method: "GET", url: "/api/agent", headers: {} }, res);
    assert.equal(res.statusCode, 200);
    return JSON.parse(res.body);
  };

  it("answers configured: false and no model without a key", async () => {
    assert.deepEqual(await get(), { configured: false, model: null });
  });

  it("answers configured: false with a key but no sign-in", async () => {
    process.env.PG_AI_API_KEY = "sk-agent-test-key";

    assert.deepEqual(await get(), { configured: false, model: null });
  });

  it("answers configured: true and the model id with a key, never the key", async () => {
    configureSignIn();
    process.env.PG_AI_API_KEY = "sk-agent-test-key";
    process.env.PG_AI_MODEL = "vendor/model-x";

    const body = await get();

    assert.deepEqual(body, { configured: true, model: "vendor/model-x" });
    assert.doesNotMatch(JSON.stringify(body), /sk-agent-test-key/);
  });

  it("still answers configured: true with only the deprecated AGENT_ names", async () => {
    mock.method(console, "warn", () => {});
    configureSignIn();
    process.env.AGENT_API_KEY = "sk-agent-test-key";
    process.env.AGENT_MODEL = "vendor/model-old";

    assert.deepEqual(await get(), {
      configured: true,
      model: "vendor/model-old",
    });
  });

  it("names the default model when none is set", async () => {
    configureSignIn();
    process.env.PG_AI_API_KEY = "sk-agent-test-key";

    const body = await get();

    assert.equal(body.configured, true);
    assert.equal(typeof body.model, "string");
  });
});

describe("settleOrReportWith", () => {
  const TURN = {
    turnId: "41",
    charge: 6477,
    end: { kind: "unfinished" },
    tier: "newcomer",
    day: "2026-11-24",
    reserved: 11793,
  };

  /** A logger that keeps what it was asked to report */
  const recording = () => {
    /** @type {{ error: unknown; entry: any }[]} */
    const reports = [];
    return {
      reports,
      log: { error: (error, entry) => reports.push({ error, entry }) },
    };
  };

  /** A settle that keeps the turns it was given and answers `ended` */
  const settleAnswering = (ended) => {
    /** @type {unknown[]} */
    const given = [];
    return {
      given,
      settle: async (turn) => {
        given.push(turn);
        return ended;
      },
    };
  };

  it("settles the turn's id, charge and end, returns what the settle returns, and reports nothing", async () => {
    const { reports, log } = recording();
    const { given, settle } = settleAnswering(true);
    const { settleOrReportWith } = await load();

    const ended = await settleOrReportWith({ settle, log })(TURN);

    assert.equal(ended, true);
    assert.deepEqual(given, [
      { turnId: "41", charge: 6477, end: { kind: "unfinished" } },
    ]);
    assert.deepEqual(reports, []);
  });

  it("reports a settle that could not connect with the pool's state, and returns undefined", async () => {
    // HOO-2996: SOLANA-PLAYGROUND-K said only "Connection terminated due to
    // connection timeout"
    const { reports, log } = recording();
    const connect = {
      idle: 0,
      total: 1,
      waiting: 0,
      linkAgeMs: 120000,
      renewMs: 3,
      connectMs: 5001,
    };
    const failure = Object.assign(
      new Error("Connection terminated due to connection timeout"),
      { connect }
    );
    /** @type {unknown[]} */
    const given = [];
    const { settleOrReportWith } = await load();

    const ended = await settleOrReportWith({
      settle: async (turn) => {
        given.push(turn);
        throw failure;
      },
      log,
    })(TURN);

    assert.equal(ended, undefined);
    assert.deepEqual(given, [
      { turnId: "41", charge: 6477, end: { kind: "unfinished" } },
    ]);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].error, failure);
    assert.equal(reports[0].entry.report, true);
    assert.deepEqual(reports[0].entry.context, {
      code: undefined,
      turnId: "41",
      end: "unfinished",
      tier: "newcomer",
      day: "2026-11-24",
      reserved: 11793,
      charge: 6477,
      connect,
    });
  });
});
