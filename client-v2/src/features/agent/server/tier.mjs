/**
 * A user's tier, read on its own for a route that is not the agent's: the same
 * rule `reserve` in `ledger.mjs` applies, so one account is the same tier on
 * both. `established` when `"user"."githubCreatedAt"` is set and older than
 * `newcomerAgeDays`, `newcomer` otherwise, including when it is not known or
 * the user has no row.
 */

/**
 * @param {(text: string, params?: unknown[]) => Promise<{ rows: any[] }>} query
 * @returns {(userId: string, newcomerAgeDays: number) =>
 *   Promise<"newcomer" | "established">} `newcomerAgeDays` is `PG_AI_NEWCOMER_AGE_DAYS`
 */
export const readTierWith = (query) => async (userId, newcomerAgeDays) => {
  const { rows } = await query(
    `select case
              when "githubCreatedAt" is not null
               and "githubCreatedAt" < now() - $2::float8 * interval '1 day'
              then 'established'
              else 'newcomer'
            end as tier
       from "user"
      where id = $1`,
    [userId, newcomerAgeDays]
  );
  return rows[0]?.tier === "established" ? "established" : "newcomer";
};
