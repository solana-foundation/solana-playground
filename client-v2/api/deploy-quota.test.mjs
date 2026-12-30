import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { initServerLogger } from "../src/shared/lib/logger/server.mjs";
import { deployQuotaWith, getRouteDepsFor } from "./deploy-quota.mjs";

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

/** Run `body` with these environment variables, and put the old values back */
const withEnv = async (values, body) => {
  const before = Object.keys(values).map((name) => [name, process.env[name]]);
  Object.assign(process.env, values);
  try {
    return await body();
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};

/** A reserve by `userId` on the route as deployed: its own tier reader over `query`, its own environment */
const reserveAsDeployed = async (query, { userId, lamports }) => {
  const deps = getRouteDepsFor(query);
  const res = makeRes();
  await deployQuotaWith({
    readSession: async () => ({ status: "signed-in", user: { id: userId } }),
    readTier: deps.readTier,
    config: deps.config,
    now: () => NOW,
  })(
    {
      method: "POST",
      headers: {},
      body: { action: "reserve", lamports, upgrade: false },
    },
    res
  );
  return { status: res.statusCode, json: JSON.parse(res.body) };
};

const DB = process.env.DATABASE_URL;

const RESERVE = { action: "reserve", lamports: 1_000_000, upgrade: false };

describe("client-v2-deploy-quota: No session", () => {
  it("answers 401 signed_out to a reserve", async () => {
    const { post } = route({ status: "signed-out" });

    const res = await post(RESERVE);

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
  it(
    "grants the newcomer tier to a user whose GitHub date is not stored",
    { skip: !DB && "DATABASE_URL not set" },
    async () => {
      const pg = (await import("pg")).default;
      const pool = new pg.Pool({ connectionString: DB, max: 1 });
      // An idle client's dropped connection must not crash the test process
      pool.on("error", () => {});
      const query = (text, params) => pool.query(text, params);
      const userId = "test-user-quota-unknown-age";
      const clean = () => query(`delete from "user" where id = $1`, [userId]);
      try {
        await clean();
        await query(
          `insert into "user" (id, name, email, "emailVerified", login, "createdAt", "updatedAt")
           values ($1, 'Test', $1 || '@example.com', false, $1, now(), now())`,
          [userId]
        );
        const res = await withEnv({ AUTH_SECRET: SECRET }, () =>
          reserveAsDeployed(query, { userId, lamports: 1 })
        );

        assert.equal(res.status, 200);
        assert.equal(res.json.tier, "newcomer");
      } finally {
        await clean();
        await pool.end();
      }
    }
  );

  it("grants the newcomer tier when the user has no row", async () => {
    const res = await withEnv({ AUTH_SECRET: SECRET }, () =>
      reserveAsDeployed(async () => ({ rows: [] }), {
        userId: "account-A",
        lamports: 1,
      })
    );

    assert.equal(res.json.tier, "newcomer");
  });
});

describe("the allowance variables", () => {
  it("cap each tier by its own", async () => {
    const reserveIn = (tier) =>
      withEnv(
        {
          AUTH_SECRET: SECRET,
          KORA_DEPLOY_MAX_LAMPORTS_NEWCOMER: "2000",
          KORA_DEPLOY_MAX_LAMPORTS_ESTABLISHED: "9000",
        },
        () =>
          reserveAsDeployed(async () => ({ rows: [{ tier }] }), {
            userId: "account-A",
            lamports: 10_000,
          })
      );

    assert.equal((await reserveIn("newcomer")).json.maxLamports, 2000);
    assert.equal((await reserveIn("established")).json.maxLamports, 9000);
  });
});

describe("requests the route does not serve", () => {
  it("answers 403 to another site's request, before the session is read", async () => {
    const res = makeRes();
    await withEnv({ AUTH_BASE_URL: "https://play.test" }, () =>
      deployQuotaWith({
        readSession: async () => assert.fail("the session was read"),
        readTier: async () => "newcomer",
        config: () => ({ secret: SECRET, allowances: {} }),
      })(
        {
          method: "POST",
          headers: { origin: "https://elsewhere.test" },
          body: RESERVE,
        },
        res
      )
    );

    assert.equal(res.statusCode, 403);
    assert.deepEqual(JSON.parse(res.body), {
      error: "Cross-origin request refused",
    });
  });

  it("answers 503 while the session cannot be read", async () => {
    const res = await route({ status: "unavailable" }).post(RESERVE);

    assert.equal(res.status, 503);
    assert.deepEqual(res.json, {
      error: "Sign-in is unavailable right now. Try again shortly.",
    });
  });

  it("answers 503 for a malformed allowance, and reports it", async () => {
    const entries = [];
    initServerLogger({ providers: [{ log: (entry) => entries.push(entry) }] });
    const res = await route({ allowances: { newcomer: "2 SOL" } }).post(
      RESERVE
    );

    assert.equal(res.status, 503);
    assert.deepEqual(res.json, {
      error: "Deploy quota is unavailable right now. Try again shortly.",
    });
    const reported = entries.filter((e) => e.report);
    assert.equal(reported.length, 1);
    assert.equal(reported[0].context.malformedAllowance, true);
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

    r.as("account-B");
    const other = await r.post(settle(grant));
    r.as("account-A");
    const own = await r.post(settle(grant));

    assert.equal(other.status, 404);
    assert.deepEqual(other.json, { error: "unknown_grant" });
    assert.equal(own.status, 204);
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
