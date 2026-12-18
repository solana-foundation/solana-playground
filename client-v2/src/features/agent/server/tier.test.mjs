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
