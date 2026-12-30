/**
 * The one rule for a user's tier, as the SQL expression over a `"user"` row:
 * `established` when `"githubCreatedAt"` is set and older than the newcomer
 * age, `newcomer` otherwise, including when it is not known. {@link readTierWith}
 * and `reserve` in `ledger.mjs` both read it, so an account has one tier.
 *
 * @param {`$${number}`} ageParam the statement's parameter holding the
 *   newcomer age in days
 */
export const tierSqlFor = (ageParam) =>
  `case
     when "githubCreatedAt" is not null
      and "githubCreatedAt" < now() - ${ageParam}::float8 * interval '1 day'
     then 'established'
     else 'newcomer'
   end`;

/**
 * A user's tier on its own, for a route that is not the agent's; `newcomer`
 * for a user with no row.
 *
 * @param {(text: string, params?: unknown[]) => Promise<{ rows: any[] }>} query
 * @returns {(userId: string, newcomerAgeDays: number) =>
 *   Promise<"newcomer" | "established">} `newcomerAgeDays` is `PG_AI_NEWCOMER_AGE_DAYS`
 */
export const readTierWith = (query) => async (userId, newcomerAgeDays) => {
  const { rows } = await query(
    `select ${tierSqlFor("$2")} as tier
       from "user"
      where id = $1`,
    [userId, newcomerAgeDays]
  );
  return rows[0]?.tier === "established" ? "established" : "newcomer";
};
