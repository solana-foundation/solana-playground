// @ts-check
/**
 * The quota a Kora deploy asks before it sends.
 *
 * `POST { action: "reserve", lamports, upgrade }` answers a grant and the
 * stable `userId` the Kora deployer counts its limits by, when the user's tier
 * allows the amount. `POST { action: "settle", grant, lamports, outcome }`
 * records what the deploy spent. The grant is a signed token, so no table
 * holds it. The check is advisory by design: the browser calls the public
 * deployer directly, and the Solana Foundation protects it from abuse. The
 * account id never leaves here: the deployer sees only an HMAC.
 *
 * Signed-in callers only, from our own site. The tier follows the GitHub
 * account's age, by the rule `/api/agent` applies.
 *
 * Plain ESM on raw Node request/response APIs — see `api/health.mjs` for why.
 */

import { readTierWith } from "../src/features/agent/server.mjs";
import {
  readJson,
  warnAboutMissingObservabilityIds,
  withObservability,
} from "../src/features/api/server.mjs";
import { isAllowedOrigin, readSession } from "../src/features/auth/server.mjs";
import {
  allowancesFrom,
  checkAllowanceWith,
  issueGrantWith,
  MalformedAllowance,
  readGrantWith,
  userIdWith,
} from "../src/features/deploy/server.mjs";
import { query } from "../src/features/persistence/server.mjs";
import {
  agentEnv,
  authEnv,
  koraDeployEnv,
} from "../src/shared/config/server-env.mjs";
import { createServerLogger } from "../src/shared/lib/logger/server.mjs";

const log = createServerLogger("api:deploy-quota");

/**
 * @param {import("node:http").ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
const sendJson = (res, status, body) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
};

/** @param {unknown} value */
const isPositiveInteger = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** @param {unknown} value */
const isAmountSpent = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/**
 * The route, with what it reads from outside passed in.
 *
 * @param {{
 *   readSession: typeof readSession;
 *   readTier: (userId: string) => Promise<"newcomer" | "established">;
 *   config: () => {
 *     secret: string | undefined;
 *     allowances: { newcomer?: string; established?: string };
 *   };
 *   now?: () => number;
 * }} deps
 */
export const deployQuotaWith =
  (deps) =>
  /**
   * @param {import("node:http").IncomingMessage} req
   * @param {import("node:http").ServerResponse} res
   */
  async (req, res) => {
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      return sendJson(res, 405, { error: "Use POST." });
    }
    if (!isAllowedOrigin(req)) {
      return sendJson(res, 403, { error: "Cross-origin request refused" });
    }

    // Who is asking comes before the body is read
    const session = await deps.readSession(req);
    if (session.status === "signed-out") {
      return sendJson(res, 401, { error: "signed_out" });
    }
    if (session.status !== "signed-in") {
      return sendJson(res, 503, {
        error: "Sign-in is unavailable right now. Try again shortly.",
      });
    }

    let body;
    try {
      body = await readJson(req);
    } catch {
      // Not JSON, or not an object: the same refusal as a wrong shape
      return sendJson(res, 400, { error: "bad_request" });
    }

    try {
      const { secret, allowances } = deps.config();
      const userId = userIdWith(secret)(session.user.id);

      if (body.action === "reserve") {
        const { lamports, upgrade } = body;
        if (!isPositiveInteger(lamports) || typeof upgrade !== "boolean") {
          return sendJson(res, 400, { error: "bad_request" });
        }
        const amount = /** @type {number} */ (lamports);
        const tier = await deps.readTier(session.user.id);
        const verdict = checkAllowanceWith(allowancesFrom(allowances))(
          tier,
          amount
        );
        if (!verdict.ok) {
          return sendJson(res, 429, {
            error: "over_allowance",
            tier,
            maxLamports: verdict.maxLamports,
          });
        }
        const grant = issueGrantWith({ secret, now: deps.now ?? Date.now })({
          userId,
          tier,
          lamports: amount,
        });
        return sendJson(res, 200, { grant, userId, tier });
      }

      if (body.action === "settle") {
        const { lamports, outcome } = body;
        if (
          typeof body.grant !== "string" ||
          !isAmountSpent(lamports) ||
          (outcome !== "succeeded" && outcome !== "failed")
        ) {
          return sendJson(res, 400, { error: "bad_request" });
        }
        const grant = readGrantWith({ secret, now: deps.now ?? Date.now })(
          body.grant
        );
        // Another user's grant is as unknown as a forged one
        if (!grant || grant.userId !== userId) {
          return sendJson(res, 404, { error: "unknown_grant" });
        }
        log.info("kora deploy settled", {
          context: { tier: grant.tier, lamports, outcome },
        });
        res.statusCode = 204;
        return res.end();
      }

      return sendJson(res, 400, { error: "bad_request" });
    } catch (e) {
      // A malformed allowance or a missing secret is the operator's to fix
      log.error(e, {
        report: true,
        context: { malformedAllowance: e instanceof MalformedAllowance },
      });
      return sendJson(res, 503, {
        error: "Deploy quota is unavailable right now. Try again shortly.",
      });
    }
  };

/**
 * What the deployed route reads from outside, its tiers through `query`
 *
 * @param {typeof query} runQuery
 */
export const getRouteDepsFor = (runQuery) => ({
  readSession,
  /** @param {string} userId */
  readTier: (userId) =>
    readTierWith(runQuery)(userId, agentEnv().NEWCOMER_AGE_DAYS),
  config: () => {
    const env = koraDeployEnv();
    return {
      secret: authEnv().AUTH_SECRET,
      allowances: {
        newcomer: env.MAX_LAMPORTS_NEWCOMER,
        established: env.MAX_LAMPORTS_ESTABLISHED,
      },
    };
  },
});

const handler = deployQuotaWith(getRouteDepsFor(query));

/**
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 */
async function route(req, res) {
  warnAboutMissingObservabilityIds();
  return handler(req, res);
}

export default withObservability("deploy-quota", route);
