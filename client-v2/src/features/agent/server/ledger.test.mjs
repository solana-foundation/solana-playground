import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import pg from "pg";

import {
  chargeFor,
  costOf,
  recordCapped,
  reserve,
  secondsToReset,
  settle,
  settleStaleTurns,
  STALE_TURN_AGE,
  toMicro,
  utcDay,
} from "./ledger.mjs";

const PRICES = { input: 0.15, output: 0.5 };

describe("ledger arithmetic", () => {
  it("takes a turn as stale only well past the agent route's maxDuration", () => {
    // A sweep that ended a turn its route still relays would charge the
    // reservation over what the turn really cost
    const { functions } = JSON.parse(
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads the repository's own files
      readFileSync(new URL("../../../../vercel.json", import.meta.url), "utf8")
    );
    assert.ok(STALE_TURN_AGE >= 2 * functions["api/agent.mjs"].maxDuration);
  });

  it("counts the seconds to the next 00:00 UTC", () => {
    assert.equal(secondsToReset(new Date("2026-10-29T23:59:00Z")), 60);
    assert.equal(secondsToReset(new Date("2026-10-29T00:00:00Z")), 86400);
    assert.equal(secondsToReset(new Date("2026-10-29T23:59:59.500Z")), 1);
  });

  it("names the UTC day, whatever the local zone", () => {
    assert.equal(utcDay(new Date("2026-10-29T23:30:00-05:00")), "2026-10-30");
  });

  it("prices reported usage in micro-USD", () => {
    // 1M input at $0.15 and 1M output at $0.50
    assert.equal(
      costOf({ prompt_tokens: 1e6, completion_tokens: 1e6 }, PRICES),
      650000
    );
    assert.equal(toMicro(0.1), 100000);
  });

  it("charges usage, the reservation, or nothing, by how the turn ended", () => {
    const usage = { prompt_tokens: 1000, completion_tokens: 100 };
    assert.equal(chargeFor({ kind: "completed", usage }, 9999, PRICES), 200);
    assert.equal(chargeFor({ kind: "unfinished" }, 9999, PRICES), 9999);
    assert.equal(chargeFor({ kind: "refused" }, 9999, PRICES), 0);
    assert.equal(chargeFor({ kind: "abandoned" }, 9999, PRICES), 0);
  });

  it("charges the cost the upstream reported over the tokens", () => {
    // Nous on 2026-11-10: 18 + 6 tokens of z-ai/glm-5.3-flash:US
    const usage = {
      prompt_tokens: 18,
      completion_tokens: 6,
      cost: 0.000009405,
    };
    assert.equal(chargeFor({ kind: "completed", usage }, 9999, PRICES), 10);
  });

  it("charges the tokens when the reported cost is below them", () => {
    // The Gateway reported `cost: 0` for a free-tier turn on 2026-10-29
    const usage = { prompt_tokens: 1000, completion_tokens: 100, cost: 0 };
    assert.equal(chargeFor({ kind: "completed", usage }, 9999, PRICES), 200);
    const cheap = { prompt_tokens: 1000, completion_tokens: 100, cost: 1e-4 };
    assert.equal(
      chargeFor({ kind: "completed", usage: cheap }, 9999, PRICES),
      200
    );
  });

  // A cost the ledger cannot store falls back to the tokens at the prices
  // eslint-disable-next-line unicorn/no-null -- a JSON usage frame can carry `null`
  for (const bad of ["0.01", -0.01, Number.NaN, Infinity, 1e20, null]) {
    it(`charges the tokens for a completed turn reporting a cost of ${String(
      bad
    )}`, () => {
      const usage = { prompt_tokens: 1000, completion_tokens: 100, cost: bad };
      assert.equal(chargeFor({ kind: "completed", usage }, 9999, PRICES), 200);
    });
  }

  it("charges a reported cost even when the token counts cannot be priced", () => {
    const usage = { prompt_tokens: -1, completion_tokens: 100, cost: 0.001 };
    assert.equal(chargeFor({ kind: "completed", usage }, 9999, PRICES), 1000);
  });

  // The upstream's usage is not ours: a count that cannot be priced charges
  // the reservation, never NaN, a negative or an overflow
  // eslint-disable-next-line unicorn/no-null -- a JSON usage frame can carry `null`
  for (const bad of ["x", -1, 2.5, 2 ** 31, Number.NaN, null]) {
    it(`charges the reservation for a completed turn reporting ${String(
      bad
    )} tokens`, () => {
      const usage = { prompt_tokens: bad, completion_tokens: 100 };
      assert.equal(chargeFor({ kind: "completed", usage }, 9999, PRICES), 9999);
    });
  }

  it("prices a count the upstream left out as none", () => {
    const usage = { completion_tokens: 100 };
    assert.equal(chargeFor({ kind: "completed", usage }, 9999, PRICES), 50);
  });
});

// `yarn test-api` loads `.env`; without a database this suite skips rather
// than fails, which is what lets the unit suites run on their own.
const DB = process.env.DATABASE_URL;

// A pool of the test's own: the route's comes from `persistence`, which a
// feature may not import. The ledger takes any `query` of that shape.
const pool = DB && new pg.Pool({ connectionString: DB });
const query = (text, params) => pool.query(text, params);
after(() => pool && pool.end());

describe("ledger", { skip: !DB && "DATABASE_URL not set" }, () => {
  const NEW = "test-user-ledger-new";
  const OLD = "test-user-ledger-old";
  const OTHER = "test-user-ledger-other";
  const DAY = "2026-10-29";
  const CAPS = { newcomer: 100000, established: 500000 };

  const addUser = (id, githubCreatedAt) =>
    query(
      `insert into "user" (id, name, email, "emailVerified", "githubCreatedAt")
       values ($1, 'Test', $1 || '@example.com', false, $2)
       on conflict (id) do update set "githubCreatedAt" = excluded."githubCreatedAt"`,
      [id, githubCreatedAt]
    );

  before(async () => {
    await addUser(NEW, null);
    await addUser(OLD, "2011-01-25T18:44:36Z");
    await addUser(OTHER, null);
  });

  beforeEach(async () => {
    await query("delete from agent_spend where user_id = any($1)", [
      [NEW, OLD, OTHER],
    ]);
    await query("delete from agent_turn where user_id = any($1)", [
      [NEW, OLD, OTHER],
    ]);
  });

  const MODEL = "openai/gpt-test";

  /** The turns recorded for `userId`, oldest first */
  const turns = async (userId) => {
    const { rows } = await query(
      `select to_char(day, 'YYYY-MM-DD') as day, tier, model, outcome,
            prompt_tokens, completion_tokens, charged::int,
            settled_at is not null as settled
       from agent_turn where user_id = $1 order by id`,
      [userId]
    );
    return rows;
  };

  /**
   * A settle through `run` of the turn `turnId` names, ended `unfinished`
   * unless `turn` says otherwise
   */
  const closeOn = (run) => (turn) =>
    settle(run, {
      turnId: turn.turnId,
      charge: turn.charge,
      end: turn.end ?? { kind: "unfinished" },
    });
  const close = closeOn(query);

  /** The count of capped turns on `userId`'s day row */
  const capped = async (userId) => {
    const { rows } = await query(
      `select capped from agent_spend where user_id = $1 and day = $2`,
      [userId, DAY]
    );
    return rows[0]?.capped;
  };

  /** A reservation of `amount` for `userId` on `day` */
  const take = (userId, amount, day = DAY, run = query) =>
    reserve(run, {
      userId,
      day,
      amount,
      model: MODEL,
      newcomerAgeDays: 30,
      caps: CAPS,
    });

  /** The gate {@link reserve} returns, without the turn's id, which is serial */
  const gateOf = ({ tier, dated, admitted }) => ({ tier, dated, admitted });

  const row = async (userId, day = DAY) => {
    const { rows } = await query(
      `select reserved::int, spent::int from agent_spend
        where user_id = $1 and day = $2`,
      [userId, day]
    );
    return rows[0];
  };

  it("reads a missing creation date as a newcomer", async () => {
    assert.deepEqual(gateOf(await take(NEW, 1)), {
      tier: "newcomer",
      dated: false,
      admitted: true,
    });
  });

  it("reads an old creation date as established", async () => {
    assert.deepEqual(gateOf(await take(OLD, 1)), {
      tier: "established",
      dated: true,
      admitted: true,
    });
  });

  it("reads a recent creation date as a newcomer", async () => {
    await addUser(OTHER, new Date(Date.now() - 86400 * 1000).toISOString());
    try {
      const gate = await take(OTHER, 1);
      assert.equal(gate.tier, "newcomer");
      assert.equal(gate.dated, true);
    } finally {
      await addUser(OTHER, null);
    }
  });

  it("refuses a reserve at the cap, and still names the tier", async () => {
    await take(NEW, CAPS.newcomer);
    assert.deepEqual(await take(NEW, 1), {
      tier: "newcomer",
      dated: false,
      admitted: false,
    });
    assert.deepEqual(await row(NEW), { reserved: CAPS.newcomer, spent: 0 });
  });

  it("refuses a single turn costing more than the cap on an empty day", async () => {
    assert.equal((await take(NEW, CAPS.newcomer + 1)).admitted, false);
    assert.equal(await row(NEW), undefined);
  });

  it("records an admitted turn as started, at its reservation, with the model", async () => {
    const gate = await take(NEW, 5000);

    assert.equal(typeof gate.turnId, "string");
    assert.deepEqual(await turns(NEW), [
      {
        day: DAY,
        tier: "newcomer",
        model: MODEL,
        outcome: "started",
        prompt_tokens: null, // eslint-disable-line unicorn/no-null -- an `agent_turn` column: no usage is SQL `NULL`
        completion_tokens: null, // eslint-disable-line unicorn/no-null -- an `agent_turn` column: no usage is SQL `NULL`
        charged: 5000,
        settled: false,
      },
    ]);
  });

  it("writes no turn for a reserve the cap refuses", async () => {
    await take(NEW, CAPS.newcomer);
    const refused = await take(NEW, 1);

    assert.equal(refused.admitted, false);
    assert.equal("turnId" in refused, false);
    assert.equal((await turns(NEW)).length, 1);
  });

  it("admits one of two parallel reserves at the edge", async () => {
    await take(NEW, CAPS.newcomer - 600);

    const both = await Promise.all([take(NEW, 500), take(NEW, 500)]);

    assert.deepEqual(both.map((gate) => gate.admitted).sort(), [false, true]);
    assert.equal((await row(NEW)).reserved, CAPS.newcomer - 100);
    // The first reserve and the one parallel turn admitted, nothing for the other
    assert.deepEqual(
      (await turns(NEW)).map((turn) => turn.charged),
      [CAPS.newcomer - 600, 500]
    );
  });

  it("holds an established user to the established cap, not the newcomer's", async () => {
    await take(OLD, CAPS.established - 600);

    const both = await Promise.all([take(OLD, 500), take(OLD, 500)]);

    assert.deepEqual(both.map((gate) => gate.admitted).sort(), [false, true]);
    assert.ok(both.every((gate) => gate.tier === "established"));
    assert.equal((await row(OLD)).reserved, CAPS.established - 100);
  });

  // No row yet: both insert, and the second falls through to the update
  it("admits one of two parallel first reserves of the day", async () => {
    const both = await Promise.all([take(NEW, 60000), take(NEW, 60000)]);

    assert.deepEqual(both.map((gate) => gate.admitted).sort(), [false, true]);
    assert.equal((await row(NEW)).reserved, 60000);
    assert.deepEqual(
      (await turns(NEW)).map((turn) => turn.charged),
      [60000]
    );
  });

  it("settles a turn on the day it was reserved, not on another", async () => {
    await take(NEW, 3000);
    const { turnId } = await take(NEW, 5000, "2026-10-30");

    await close({ turnId, charge: 1200 });

    assert.deepEqual(await row(NEW, "2026-10-30"), {
      reserved: 0,
      spent: 1200,
    });
    assert.deepEqual(await row(NEW), { reserved: 3000, spent: 0 });
  });

  it("settles one of two parallel settles of a turn", async () => {
    const { turnId } = await take(NEW, 5000);

    const both = await Promise.all([
      close({ turnId, charge: 1200 }),
      close({ turnId, charge: 1200 }),
    ]);

    assert.deepEqual(both.sort(), [false, true]);
    assert.deepEqual(await row(NEW), { reserved: 0, spent: 1200 });
  });

  // The code deployed while the migration is applied inserts settled rows
  // with no `settled_at`; they must still pass `agent_turn_settled_check`
  it("accepts a settled row written without a settled time", async () => {
    await query(
      `insert into agent_turn (user_id, day, tier, outcome, charged)
       values ($1, $2, 'newcomer', 'completed', 5)`,
      [NEW, DAY]
    );
    assert.equal((await turns(NEW))[0].settled, true);
  });

  it("settles a reservation to its charge", async () => {
    const { turnId } = await take(NEW, 5000);
    assert.equal(await close({ turnId, charge: 1200 }), true);
    assert.deepEqual(await row(NEW), { reserved: 0, spent: 1200 });
  });

  it("settles the started turn in place with its tokens and charge", async () => {
    const { turnId } = await take(OLD, 5000);
    await close({
      turnId,
      charge: 1200,
      end: {
        kind: "completed",
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      },
    });
    assert.deepEqual(await turns(OLD), [
      {
        day: DAY,
        tier: "established",
        model: MODEL,
        outcome: "completed",
        prompt_tokens: 100,
        completion_tokens: 20,
        charged: 1200,
        settled: true,
      },
    ]);
    assert.equal((await row(OLD)).spent, 1200);
  });

  it("records an unfinished turn with no tokens, charged its reservation", async () => {
    const { turnId } = await take(NEW, 5000);
    await close({ turnId, charge: 5000 });
    assert.deepEqual(await turns(NEW), [
      {
        day: DAY,
        tier: "newcomer",
        model: MODEL,
        outcome: "unfinished",
        prompt_tokens: null, // eslint-disable-line unicorn/no-null -- an `agent_turn` column: no usage is SQL `NULL`
        completion_tokens: null, // eslint-disable-line unicorn/no-null -- an `agent_turn` column: no usage is SQL `NULL`
        charged: 5000,
        settled: true,
      },
    ]);
  });

  it("charges a turn once when it is settled twice", async () => {
    const { turnId } = await take(NEW, 5000);
    await close({ turnId, charge: 1200 });

    assert.equal(await close({ turnId, charge: 1200 }), false);
    assert.deepEqual(await row(NEW), { reserved: 0, spent: 1200 });
    assert.equal((await turns(NEW))[0].charged, 1200);
  });

  // The reservation stays held: an overcharge, never an undercharge
  it("changes nothing for a turn with no started row", async () => {
    await take(NEW, 5000);

    assert.equal(await close({ turnId: "-1", charge: 0 }), false);
    assert.deepEqual(await row(NEW), { reserved: 5000, spent: 0 });
    assert.equal((await turns(NEW))[0].outcome, "started");
  });

  // The upstream's usage is not ours: a count `agent_turn` cannot hold must not
  // fail the statement that settles the charge
  for (const bad of [2.5, "12", -1, 2 ** 31, Number.NaN]) {
    it(`settles a turn whose upstream reported ${String(
      bad
    )} tokens`, async () => {
      const { turnId } = await take(NEW, 5000);
      await close({
        turnId,
        charge: 1200,
        end: {
          kind: "completed",
          usage: { prompt_tokens: bad, completion_tokens: 7 },
        },
      });
      assert.deepEqual(await row(NEW), { reserved: 0, spent: 1200 });
      const [turn] = await turns(NEW);
      // eslint-disable-next-line unicorn/no-null -- an `agent_turn` column: a count it cannot hold is SQL `NULL`
      assert.equal(turn.prompt_tokens, null);
      assert.equal(turn.completion_tokens, 7);
    });
  }

  it("refuses tokens on a turn that did not complete", async () => {
    await assert.rejects(
      query(
        `insert into agent_turn
           (user_id, day, tier, outcome, prompt_tokens, settled_at)
         values ($1, $2, 'newcomer', 'refused', 5, now())`,
        [NEW, DAY]
      ),
      /agent_turn_tokens_check/
    );
  });

  it("refuses a settled time on a started turn, none on a settled one, or one before the reserve", async () => {
    await assert.rejects(
      query(
        `insert into agent_turn (user_id, day, tier, outcome, settled_at)
         values ($1, $2, 'newcomer', 'started', now())`,
        [NEW, DAY]
      ),
      /agent_turn_settled_check/
    );
    await assert.rejects(
      query(
        `insert into agent_turn (user_id, day, tier, outcome, settled_at)
         values ($1, $2, 'newcomer', 'refused', null)`,
        [NEW, DAY]
      ),
      /agent_turn_settled_check/
    );
    await assert.rejects(
      query(
        `insert into agent_turn (user_id, day, tier, outcome, settled_at)
         values ($1, $2, 'newcomer', 'refused', now() - interval '1 second')`,
        [NEW, DAY]
      ),
      /agent_turn_settled_check/
    );
  });

  it("counts turns the cap refused on the day's row, without a turn row", async () => {
    await take(NEW, CAPS.newcomer);
    await recordCapped(query, { userId: NEW, day: DAY });
    await recordCapped(query, { userId: NEW, day: DAY });
    assert.equal(await capped(NEW), 2);
    assert.deepEqual(await row(NEW), { reserved: CAPS.newcomer, spent: 0 });
    // The one admitted turn's row, and none for the two capped ones
    assert.equal((await turns(NEW)).length, 1);
  });

  it("counts a refusal on a day with no row yet", async () => {
    await recordCapped(query, { userId: NEW, day: DAY });
    assert.equal(await capped(NEW), 1);
    assert.deepEqual(await row(NEW), { reserved: 0, spent: 0 });
  });

  it("counts settled spend against the cap", async () => {
    const { turnId } = await take(NEW, 90000);
    await close({ turnId, charge: 90000 });
    assert.equal((await take(NEW, 20000)).admitted, false);
    assert.equal((await take(NEW, 10000)).admitted, true);
  });

  it("starts the cap again on the next UTC day", async () => {
    await take(NEW, CAPS.newcomer);
    assert.equal((await take(NEW, 1)).admitted, false);
    assert.equal((await take(NEW, 1, "2026-10-30")).admitted, true);
  });

  it("does not share a cap between users", async () => {
    await take(NEW, CAPS.newcomer);
    assert.equal((await take(OTHER, 1)).admitted, true);
  });

  it("takes one round trip to reserve and one to settle", async () => {
    let count = 0;
    const counted = (text, params) => {
      count += 1;
      return query(text, params);
    };

    const { turnId } = await take(NEW, 10, DAY, counted);
    assert.equal(count, 1);
    await closeOn(counted)({ turnId, charge: 5 });
    assert.equal(count, 2);
  });

  it("throws for a user with no row, so the route fails closed", async () => {
    await assert.rejects(take("test-user-ledger-missing", 1), /no user row/);
  });

  /** Moves the reserve of the turn `turnId` names `age` into the past */
  const backdate = (turnId, age) =>
    query(
      `update agent_turn set at = now() - $2::interval where id = $1::bigint`,
      [turnId, age]
    );

  /** How each of `userId`'s turns ended, oldest first */
  const endings = async (userId) =>
    (await turns(userId)).map(({ day, outcome, charged, settled }) => ({
      day,
      outcome,
      charged,
      settled,
    }));

  /**
   * Runs the sweep and returns the test users' turns it ended. The sweep ends
   * every stale turn in the database, and a dev server killed mid-turn leaves
   * one of its own in the local database, so the rest are left out.
   */
  const sweep = async () =>
    (await settleStaleTurns(query)).filter(({ userId }) =>
      [NEW, OLD, OTHER].includes(userId)
    );

  it("ends turns started over an hour ago as unfinished at their reservation", async () => {
    // HOO-2996: a settle that could not connect left the turn started and its
    // reservation held. Two on one day, since one update cannot apply two
    // turns to one `agent_spend` row
    const first = await take(NEW, 300);
    const second = await take(NEW, 200);
    await take(NEW, 50);
    await backdate(first.turnId, "61 minutes");
    await backdate(second.turnId, "2 hours");

    assert.deepEqual(await sweep(), [
      { turnId: String(first.turnId), userId: NEW, day: DAY, charged: 300 },
      { turnId: String(second.turnId), userId: NEW, day: DAY, charged: 200 },
    ]);
    assert.deepEqual(await endings(NEW), [
      { day: DAY, outcome: "unfinished", charged: 300, settled: true },
      { day: DAY, outcome: "unfinished", charged: 200, settled: true },
      { day: DAY, outcome: "started", charged: 50, settled: false },
    ]);
    assert.deepEqual(await row(NEW), { reserved: 50, spent: 500 });
  });

  it("moves each day's reservations into that day's spend, per user", async () => {
    // A sweep every 6 hours crosses midnight: one user's stale turns on two
    // days, another user's on one, and a third user's fresh turn
    const NEXT = "2026-10-30";
    const stale = [
      await take(NEW, 300),
      await take(NEW, 200),
      await take(NEW, 70, NEXT),
      await take(OLD, 40),
    ];
    await take(NEW, 5, NEXT);
    await take(OTHER, 9);
    for (const { turnId } of stale) await backdate(turnId, "2 hours");

    assert.equal((await sweep()).length, 4);
    assert.deepEqual(await row(NEW), { reserved: 0, spent: 500 });
    assert.deepEqual(await row(NEW, NEXT), { reserved: 5, spent: 70 });
    assert.deepEqual(await row(OLD), { reserved: 0, spent: 40 });
    assert.deepEqual(await row(OTHER), { reserved: 9, spent: 0 });
    assert.deepEqual(await endings(OTHER), [
      { day: DAY, outcome: "started", charged: 9, settled: false },
    ]);
  });

  it("leaves a turn started within the hour to its route", async () => {
    const { turnId } = await take(NEW, 300);
    await backdate(turnId, "59 minutes");
    assert.deepEqual(await sweep(), []);
    assert.deepEqual(await endings(NEW), [
      { day: DAY, outcome: "started", charged: 300, settled: false },
    ]);
    assert.deepEqual(await row(NEW), { reserved: 300, spent: 0 });
  });

  it("charges a swept turn once, whatever settles it after", async () => {
    const { turnId } = await take(NEW, 300);
    await backdate(turnId, "2 hours");
    assert.equal((await sweep()).length, 1);
    assert.equal(await close({ turnId, charge: 10 }), false);
    assert.deepEqual(await sweep(), []);
    assert.deepEqual(await row(NEW), { reserved: 0, spent: 300 });
  });

  it("leaves a settled turn alone, however old", async () => {
    // A filter on any outcome but `started` would charge it a second time
    const { turnId } = await take(OLD, 5000);
    await close({
      turnId,
      charge: 1200,
      end: {
        kind: "completed",
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      },
    });
    await backdate(turnId, "2 hours");

    assert.deepEqual(await sweep(), []);
    assert.deepEqual(await endings(OLD), [
      { day: DAY, outcome: "completed", charged: 1200, settled: true },
    ]);
    assert.deepEqual(await row(OLD), { reserved: 0, spent: 1200 });
  });
});
