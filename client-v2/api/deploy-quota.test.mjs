import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { initServerLogger } from "../src/shared/lib/logger/server.mjs";
import { deployQuotaWith } from "./deploy-quota.mjs";

const SECRET = "test-secret-not-a-real-one";
const NOW = 1_800_000_000_000;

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

/**
 * A route whose session, tier and environment are the case's own. The user is
 * `account-A` unless the call names another.
 */
const route = ({
  tier = "newcomer",
  allowances = {},
  status = "signed-in",
} = {}) => {
  let accountId = "account-A";
  const handler = deployQuotaWith({
    readSession: async () =>
      status === "signed-in" ? { status, user: { id: accountId } } : { status },
    readTier: async () => tier,
    config: () => ({ secret: SECRET, allowances }),
    now: () => NOW,
  });
  return {
    as: (id) => {
      accountId = id;
    },
    call: async (method, body) => {
      const res = makeRes();
      await handler(
        { method, url: "/api/deploy-quota", headers: {}, body },
        res
      );
      return { status: res.statusCode, headers: res.headers, text: res.body };
    },
    post: async (body) => {
      const res = makeRes();
      await handler(
        { method: "POST", url: "/api/deploy-quota", headers: {}, body },
        res
      );
      return {
        status: res.statusCode,
        json: res.body ? JSON.parse(res.body) : undefined,
      };
    },
  };
};

const RESERVE = { action: "reserve", lamports: 1_000_000, upgrade: false };

describe("client-v2-deploy-quota: No session", () => {
  it("answers 401 signed_out, before reading the body", async () => {
    const { post } = route({ status: "signed-out" });

    // A body that would be a 400 if it were read
    const res = await post("not an object");

    assert.equal(res.status, 401);
    assert.deepEqual(res.json, { error: "signed_out" });
  });
});

describe("client-v2-deploy-quota: GET", () => {
  it("answers 405", async () => {
    const res = await route().call("GET");

    assert.equal(res.status, 405);
    assert.equal(res.headers.allow, "POST");
  });
});

describe("client-v2-deploy-quota: Reserve within the allowance", () => {
  it("answers 200 with a grant, a userId and the tier", async () => {
    const res = await route().post(RESERVE);

    assert.equal(res.status, 200);
    assert.equal(typeof res.json.grant, "string");
    assert.match(res.json.userId, /^[0-9a-f]{64}$/);
    assert.equal(res.json.tier, "newcomer");
  });

  it("still answers when an amount is under a set allowance", async () => {
    const res = await route({ allowances: { newcomer: "2000000000" } }).post(
      RESERVE
    );

    assert.equal(res.status, 200);
  });
});

describe("client-v2-deploy-quota: Negative amount", () => {
  it("answers 400 bad_request", async () => {
    const { post } = route();

    for (const lamports of [-5, 0, 1.5, "100", undefined]) {
      const res = await post({ action: "reserve", lamports, upgrade: false });
      assert.equal(res.status, 400, String(lamports));
      assert.deepEqual(res.json, { error: "bad_request" });
    }
  });

  it("answers 400 for any other body", async () => {
    const { post } = route();

    for (const body of [
      {},
      { action: "other" },
      { action: "reserve", lamports: 5 },
      [],
      "x",
    ]) {
      assert.equal((await post(body)).status, 400);
    }
  });
});

describe("client-v2-deploy-quota: Two grants of one user", () => {
  it("carries the same userId, which does not contain the account id", async () => {
    const { post } = route();

    const first = await post(RESERVE);
    const second = await post(RESERVE);

    assert.equal(first.json.userId, second.json.userId);
    assert.ok(!first.json.userId.includes("account-A"));
    assert.ok(!first.json.grant.includes("account-A"));
  });

  it("differs between users", async () => {
    const r = route();
    const a = await r.post(RESERVE);
    r.as("account-B");
    const b = await r.post(RESERVE);

    assert.notEqual(a.json.userId, b.json.userId);
  });
});

describe("client-v2-deploy-quota: Unknown age", () => {
  it("grants the newcomer tier", async () => {
    // `readTier` answers newcomer for a user with no stored date; the route
    // passes what it answers through
    const res = await route({ tier: "newcomer" }).post(RESERVE);
    assert.equal(res.json.tier, "newcomer");

    const established = await route({ tier: "established" }).post(RESERVE);
    assert.equal(established.json.tier, "established");
  });
});

describe("client-v2-deploy-quota: Over a newcomer's allowance", () => {
  it("answers 429 over_allowance", async () => {
    const res = await route({
      allowances: { newcomer: "2000000000", established: "9000000000" },
    }).post({ action: "reserve", lamports: 3_000_000_000, upgrade: false });

    assert.equal(res.status, 429);
    assert.deepEqual(res.json, {
      error: "over_allowance",
      tier: "newcomer",
      maxLamports: 2_000_000_000,
    });
  });
});

describe("client-v2-deploy-quota: Settle of another user's grant", () => {
  const settle = (
    grant,
    { lamports = 900_000, outcome = "succeeded" } = {}
  ) => ({ action: "settle", grant, lamports, outcome });

  it("answers 404 unknown_grant to user B, and 204 to user A", async () => {
    const r = route();
    const { grant } = (await r.post(RESERVE)).json;

    const own = await r.post(settle(grant));
    r.as("account-B");
    const other = await r.post(settle(grant));

    assert.equal(own.status, 204);
    assert.equal(other.status, 404);
    assert.deepEqual(other.json, { error: "unknown_grant" });
  });

  it("logs the tier, the amount and the outcome, and no account id", async () => {
    const entries = [];
    initServerLogger({ providers: [{ log: (entry) => entries.push(entry) }] });
    const r = route();
    const { grant, userId } = (await r.post(RESERVE)).json;

    await r.post(settle(grant, { outcome: "failed" }));

    const logged = entries.filter((e) => e.ns === "api:deploy-quota");
    assert.equal(logged.length, 1);
    assert.deepEqual(logged[0].context, {
      tier: "newcomer",
      lamports: 900_000,
      outcome: "failed",
    });
    assert.ok(!JSON.stringify(logged).includes("account-A"));
    assert.ok(!JSON.stringify(logged).includes(userId));
  });

  it("answers 404 for a forged or expired grant", async () => {
    const r = route();
    const { grant } = (await r.post(RESERVE)).json;
    const late = deployQuotaWith({
      readSession: async () => ({
        status: "signed-in",
        user: { id: "account-A" },
      }),
      readTier: async () => "newcomer",
      config: () => ({ secret: SECRET, allowances: {} }),
      now: () => NOW + 2 * 60 * 60 * 1000,
    });
    const lateRes = makeRes();
    await late(
      {
        method: "POST",
        headers: {},
        body: settle(grant),
      },
      lateRes
    );

    assert.equal((await r.post(settle(`${grant}x`))).status, 404);
    assert.equal((await r.post(settle("junk"))).status, 404);
    assert.equal(lateRes.statusCode, 404);
  });

  it("answers 400 for a malformed settle", async () => {
    const r = route();
    const { grant } = (await r.post(RESERVE)).json;

    assert.equal(
      (await r.post(settle(grant, { outcome: "maybe" }))).status,
      400
    );
    assert.equal((await r.post(settle(grant, { lamports: -1 }))).status, 400);
    assert.equal((await r.post({ action: "settle" })).status, 400);
  });
});
