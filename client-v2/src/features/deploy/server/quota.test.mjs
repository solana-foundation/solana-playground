import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";

import {
  allowancesFrom,
  checkAllowanceWith,
  GRANT_TTL_MS,
  issueGrantWith,
  MalformedAllowance,
  readGrantWith,
  userIdWith,
} from "./quota.mjs";

const SECRET = "test-secret-not-a-real-one";
const NOW = 1_800_000_000_000;
const GRANT = { userId: "a".repeat(64), tier: "newcomer", lamports: 1_000_000 };

describe("the user id", () => {
  it("is the same for one account, differs between accounts, and hides the account id", () => {
    const userId = userIdWith(SECRET);
    const first = userId("account-1234");

    assert.equal(userId("account-1234"), first);
    assert.notEqual(userId("account-5678"), first);
    assert.match(first, /^[0-9a-f]{64}$/);
    assert.ok(!first.includes("account-1234"));
  });

  it("changes with the secret", () => {
    assert.notEqual(userIdWith(SECRET)("x"), userIdWith("another-secret")("x"));
  });

  it("refuses to run without a secret", () => {
    assert.throws(() => userIdWith(undefined), /AUTH_SECRET/);
  });
});

describe("a grant", () => {
  const issue = issueGrantWith({ secret: SECRET, now: () => NOW });
  const read = (now) => readGrantWith({ secret: SECRET, now: () => now });

  it("reads back what was issued, expiring one hour on", () => {
    assert.deepEqual(read(NOW)(issue(GRANT)), {
      userId: GRANT.userId,
      tier: GRANT.tier,
      lamports: GRANT.lamports,
      expiresAt: NOW + GRANT_TTL_MS,
    });
  });

  it("is refused once expired", () => {
    const token = issue(GRANT);

    assert.ok(read(NOW + GRANT_TTL_MS - 1)(token));
    assert.equal(read(NOW + GRANT_TTL_MS)(token), undefined);
  });

  it("is refused when forged: a changed payload, another secret, no signature", () => {
    const [payload, signature] = issue(GRANT).split(".");
    const forged = Buffer.from(
      JSON.stringify({ u: GRANT.userId, t: "established", l: 9, e: NOW + 1e9 })
    ).toString("base64url");
    const other = issueGrantWith({ secret: "another-secret", now: () => NOW });

    assert.equal(read(NOW)(`${forged}.${signature}`), undefined);
    assert.equal(read(NOW)(other(GRANT)), undefined);
    assert.equal(read(NOW)(payload), undefined);
    assert.equal(read(NOW)(`${payload}.`), undefined);
    assert.equal(read(NOW)(`${payload}.${signature}.extra`), undefined);
    assert.equal(read(NOW)(undefined), undefined);
    assert.equal(read(NOW)("not a grant"), undefined);
  });

  it("is refused when signed but not a grant", () => {
    const payload = Buffer.from("not json").toString("base64url");
    const signature = createHmac("sha256", SECRET)
      .update(payload)
      .digest("base64url");

    assert.equal(read(NOW)(`${payload}.${signature}`), undefined);
  });
});

describe("the allowances", () => {
  it("is no cap for an unset or empty value", () => {
    const check = checkAllowanceWith(allowancesFrom({}));

    assert.deepEqual(check("newcomer", Number.MAX_SAFE_INTEGER), { ok: true });
    assert.deepEqual(allowancesFrom({ newcomer: "", established: undefined }), {
      newcomer: undefined,
      established: undefined,
    });
  });

  it("refuses an amount over the tier's own allowance", () => {
    const check = checkAllowanceWith(
      allowancesFrom({ newcomer: "2000000000", established: "5000000000" })
    );

    assert.deepEqual(check("newcomer", 2_000_000_000), { ok: true });
    assert.deepEqual(check("newcomer", 3_000_000_000), {
      ok: false,
      maxLamports: 2_000_000_000,
    });
    assert.deepEqual(check("established", 3_000_000_000), { ok: true });
  });

  it("rejects a malformed value, naming the variable", () => {
    for (const value of [
      "abc",
      "-5",
      "1.5",
      "1e9",
      " 7",
      "99999999999999999999",
    ]) {
      assert.throws(
        () => allowancesFrom({ newcomer: value }),
        (e) =>
          e instanceof MalformedAllowance &&
          e.message.includes("KORA_DEPLOY_MAX_LAMPORTS_NEWCOMER")
      );
    }
  });
});
