/**
 * What this feature offers a server route. The one door into it.
 *
 * `index.ts` is the same thing for the browser; this is its counterpart for
 * `api/deploy-quota.mjs`, which Vercel executes as plain ESM with no build
 * step -- hence `.mjs`. See `features/persistence/server.mjs` for the
 * reasoning in full.
 */
export {
  allowancesFrom,
  checkAllowanceWith,
  GRANT_TTL_MS,
  issueGrantWith,
  MalformedAllowance,
  readGrantWith,
  userIdWith,
} from "./server/quota.mjs";
