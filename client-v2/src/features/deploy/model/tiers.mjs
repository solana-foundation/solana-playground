/**
 * The tiers the quota puts a user in, by the age of the GitHub account.
 * Plain ESM: `server/quota.mjs` runs unbundled, and the browser's modules
 * import it too.
 */
const TIERS = /** @type {const} */ (["newcomer", "established"]);

/** @typedef {(typeof TIERS)[number]} Tier */

/** @typedef {Tier | "unknown"} RefusedTier The tier of a refusal, `unknown` when the route named none */

/**
 * @param {unknown} value
 * @returns {value is Tier}
 */
export const isTier = (value) => TIERS.some((tier) => tier === value);
