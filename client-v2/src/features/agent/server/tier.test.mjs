import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { readTierWith } from "./tier.mjs";

/** A `query` that answers `rows` and records what it was asked */
const answering = (rows) => {
  const calls = [];
  const query = async (text, params) => {
    calls.push({ text, params });
    return { rows };
  };
  return { query, calls };
};

describe("readTierWith", () => {
  it("passes the user and the newcomer age to the statement", async () => {
    const { query, calls } = answering([{ tier: "established" }]);

    assert.equal(await readTierWith(query)("u1", 30), "established");
    assert.deepEqual(calls[0].params, ["u1", 30]);
  });

  it("answers newcomer for a newcomer, for a user with no row and for anything else", async () => {
    assert.equal(
      await readTierWith(answering([{ tier: "newcomer" }]).query)("u", 30),
      "newcomer"
    );
    assert.equal(await readTierWith(answering([]).query)("u", 30), "newcomer");
    assert.equal(
      await readTierWith(answering([{ tier: "x" }]).query)("u", 30),
      "newcomer"
    );
  });
});

const DB = process.env.DATABASE_URL;

describe("readTierWith on a real user table", () => {
  it(
    "answers by the GitHub account's age, newcomer for no age and for no user",
    { skip: !DB && "DATABASE_URL not set" },
    async () => {
      const pg = (await import("pg")).default;
      const pool = new pg.Pool({ connectionString: DB, max: 1 });
      // An idle client's dropped connection must not crash the test process;
      // the query that needed it fails the test on its own
      pool.on("error", () => {});
      const query = (text, params) => pool.query(text, params);
      const OLD = "test-user-tier-old";
      const YOUNG = "test-user-tier-young";
      const UNKNOWN = "test-user-tier-unknown";
      const ids = [OLD, YOUNG, UNKNOWN];
      const clean = () =>
        pool.query(`delete from "user" where id = any($1)`, [ids]);
      const seed = (id, daysOld) =>
        pool.query(
          `insert into "user" (id, name, email, "emailVerified", login, "githubCreatedAt", "createdAt", "updatedAt")
           values ($1, 'Test', $1 || '@example.com', false, $1,
                   case when $2::float8 is null then null
                        else now() - $2::float8 * interval '1 day' end,
                   now(), now())`,
          [id, daysOld]
        );

      try {
        await clean();
        await seed(OLD, 400);
        await seed(YOUNG, 3);
        // eslint-disable-next-line unicorn/no-null -- a row whose GitHub age was never read holds `null`
        await seed(UNKNOWN, null);
        const readTier = readTierWith(query);

        assert.equal(await readTier(OLD, 30), "established");
        assert.equal(await readTier(YOUNG, 30), "newcomer");
        assert.equal(await readTier(UNKNOWN, 30), "newcomer");
        assert.equal(await readTier("test-user-tier-absent", 30), "newcomer");
        // The age bound is the caller's: a 3-day account passes a 1-day bound
        assert.equal(await readTier(YOUNG, 1), "established");
      } finally {
        await clean();
        await pool.end();
      }
    }
  );
});
