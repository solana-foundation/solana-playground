/**
 * The stale-turn sweep, called by Vercel Cron: ends the assistant turns whose
 * route never settled them (`settleStaleTurns`). Bookkeeping on the ledger,
 * kept apart from the retention job, which removes personal data.
 *
 * Deliberately plain ESM using raw Node request/response APIs, like the rest
 * of `api/` -- see `api/health.mjs` for why.
 */
import { settleStaleTurns } from "../src/features/agent/server.mjs";
import {
  refuseCronFor,
  sendJsonFor,
  warnAboutMissingObservabilityIds,
  withObservability,
} from "../src/features/api/server.mjs";
import { query } from "../src/features/persistence/server.mjs";
import { createServerLogger } from "../src/shared/lib/logger/server.mjs";

const log = createServerLogger("api:stale-turns");

const refuse = refuseCronFor("stale-turns");

/** How many ended turns a report names; the count covers the rest */
const REPORTED_TURNS = 50;

/**
 * The route, with the sweep passed in; the default export wires the real
 * one, the tests their own.
 *
 * A sweep that ended turns is reported as a warning naming them: a turn whose
 * function was killed at `maxDuration` reported nothing of its own, so this
 * is the only signal that turns are dying unsettled. The report names turns
 * and days, not users.
 *
 * @param {{ sweep: () => Promise<import("../src/features/agent/server/ledger.mjs").StaleTurn[]> }} deps
 */
export const handleWith = (deps) => async (req, res) => {
  if (refuse(req, res)) return;
  try {
    const ended = await deps.sweep();
    const staleTurns = ended.length;
    log.info("stale-turns ran", { context: { staleTurns } });
    if (staleTurns > 0) {
      log.warn("stale-turns ended turns that never settled", {
        report: true,
        context: {
          staleTurns,
          turns: ended
            .slice(0, REPORTED_TURNS)
            .map(({ turnId, day, charged }) => ({ turnId, day, charged })),
        },
      });
    }
    return sendJsonFor(res)(200, { staleTurns });
  } catch (e) {
    log.error(new Error("stale-turns sweep failed", { cause: e }), {
      report: true,
      // The driver's code, and the pool's state and timings when the failure
      // was a connect (`ConnectContext`, on the Cloud SQL provider only)
      context: { code: e?.code, connect: e?.connect },
    });
    return sendJsonFor(res)(500, { error: "The sweep failed" });
  }
};

export default withObservability("stale-turns", (req, res) => {
  warnAboutMissingObservabilityIds();
  return handleWith({ sweep: () => settleStaleTurns(query) })(req, res);
});
