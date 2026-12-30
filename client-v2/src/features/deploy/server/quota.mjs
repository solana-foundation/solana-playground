/**
 * The quota a Kora deploy asks for before it sends: who it is counted as, what
 * one deploy may reserve, and the grant that proves a reserve was answered.
 * `api/deploy-quota.mjs` composes these with the session and the tier.
 *
 * Every function takes its configuration first (the secret, the environment,
 * the clock), so a test passes its own and reads no `process.env`.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { createServerLogger } from "../../../shared/lib/logger/server.mjs";
import { isTier } from "../model/tiers.mjs";

const log = createServerLogger("deploy:quota");

/** How long a grant can be settled after it was issued */
export const GRANT_TTL_MS = 60 * 60 * 1000;

/** Keeps the user id from matching any other HMAC of the same secret */
const USER_ID_LABEL = "kora-user-id:";

/** @typedef {import("../model/tiers.mjs").Tier} Tier */

/** A tier allowance variable that is set and not a whole number of lamports */
export class MalformedAllowance extends Error {
  /** @param {string} name @param {string} value */
  constructor(name, value) {
    super(
      `${name} must be a whole number of lamports (digits only) or unset; got ${JSON.stringify(
        value
      )}`
    );
    this.name = "MalformedAllowance";
  }
}

/**
 * @param {string | undefined} secret
 * @returns {string}
 */
const requireSecret = (secret) => {
  if (!secret) throw new Error("deploy quota: AUTH_SECRET is not set");
  return secret;
};

/**
 * The id the Kora deployer counts a user's limits by: an HMAC of the account
 * id, so it is stable, differs between users, and does not give the account id
 * back.
 *
 * @param {string | undefined} secret
 * @returns {(accountId: string) => string} hex
 */
export const userIdWith = (secret) => {
  const key = requireSecret(secret);
  return (accountId) =>
    createHmac("sha256", key)
      .update(`${USER_ID_LABEL}${accountId}`)
      .digest("hex");
};

/**
 * The per-deploy allowance of each tier, in lamports. An unset or empty value
 * is no cap, as `undefined`.
 *
 * @param {{ newcomer?: string; established?: string }} env the raw values of
 *   `KORA_DEPLOY_MAX_LAMPORTS_NEWCOMER` and `..._ESTABLISHED`
 * @returns {Record<Tier, number | undefined>}
 * @throws {MalformedAllowance} for a value that is not digits, or not a safe integer
 */
export const allowancesFrom = (env) => {
  /** @param {string} name @param {string | undefined} value */
  const parse = (name, value) => {
    if (value === undefined || value === "") return undefined;
    const n = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(n)) {
      throw new MalformedAllowance(name, value);
    }
    return n;
  };
  return {
    newcomer: parse("KORA_DEPLOY_MAX_LAMPORTS_NEWCOMER", env.newcomer),
    established: parse("KORA_DEPLOY_MAX_LAMPORTS_ESTABLISHED", env.established),
  };
};

/**
 * Whether `lamports` fits the tier's allowance.
 *
 * @param {Record<Tier, number | undefined>} allowances
 * @returns {(tier: Tier, lamports: number) =>
 *   { ok: true } | { ok: false; maxLamports: number }}
 */
export const checkAllowanceWith = (allowances) => (tier, lamports) => {
  const max = allowances[tier];
  return max === undefined || lamports <= max
    ? { ok: true }
    : { ok: false, maxLamports: max };
};

/** @param {string} payload @param {string} key */
const sign = (payload, key) =>
  createHmac("sha256", key).update(payload).digest("base64url");

/**
 * @typedef {{ userId: string; tier: Tier; lamports: number; expiresAt: number }} Grant
 */

/**
 * Issue a grant: `base64url(json).hmac`, stateless. It holds the user id, the
 * tier, the lamports reserved and an expiry {@link GRANT_TTL_MS} on.
 *
 * @param {{ secret: string | undefined; now: () => number }} config
 * @returns {(grant: { userId: string; tier: Tier; lamports: number }) => string}
 */
export const issueGrantWith = ({ secret, now }) => {
  const key = requireSecret(secret);
  return ({ userId, tier, lamports }) => {
    const payload = Buffer.from(
      JSON.stringify({
        u: userId,
        t: tier,
        l: lamports,
        e: now() + GRANT_TTL_MS,
      })
    ).toString("base64url");
    return `${payload}.${sign(payload, key)}`;
  };
};

/**
 * Read a grant back. `undefined` for anything that is not a grant this secret
 * signed and that has not expired: a forged signature, a malformed token, an
 * expired one.
 *
 * @param {{ secret: string | undefined; now: () => number }} config
 * @returns {(token: unknown) => Grant | undefined}
 */
export const readGrantWith = ({ secret, now }) => {
  const key = requireSecret(secret);
  return (token) => {
    if (typeof token !== "string") return undefined;
    const parts = token.split(".");
    if (parts.length !== 2) return undefined;
    const [payload, signature] = parts;

    const expected = Buffer.from(sign(payload, key));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return undefined;
    }

    let body;
    try {
      body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch (e) {
      // Signed by us but not JSON: not a grant this code issued
      log.warn("a signed grant does not read as JSON", {
        context: { error: e instanceof Error ? e.message : String(e) },
      });
      return undefined;
    }
    if (
      typeof body?.u !== "string" ||
      !isTier(body.t) ||
      !Number.isSafeInteger(body.l) ||
      !Number.isSafeInteger(body.e) ||
      body.e <= now()
    ) {
      return undefined;
    }
    return {
      userId: body.u,
      tier: body.t,
      lamports: body.l,
      expiresAt: body.e,
    };
  };
};
