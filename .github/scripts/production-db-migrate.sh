#!/usr/bin/env bash
# The migrate job of production-db.yml, run by `migration-url production` with
# DATABASE_URL set to the proxy, so dbmate reaches `solpg` under the
# production user's role.
#
# Reads DBMATE_MIGRATIONS_DIR (the commit the plan job read), ADDED (the plan
# job's `added`), DRY_RUN and GITHUB_STEP_SUMMARY.
#
# `migrate`, not `up`: `up` creates a missing database, which would belong to
# the service account instead of the production user, so a missing database
# fails, as in `make migrate-production-db`. `--strict` refuses a pending
# migration older than one production already holds, which "migrate first,
# then merge" makes possible: another branch's migration may be applied and
# not yet on master.
set -euo pipefail
export LC_ALL=C
: "${DBMATE_MIGRATIONS_DIR:?}" "${DRY_RUN:?}" "${GITHUB_STEP_SUMMARY:?}"

block() { # title text
  { echo "### $1"; echo; echo '```'; printf '%s\n' "$2"; echo '```'; echo; } >> "$GITHUB_STEP_SUMMARY"
}
note() { echo "$1" | tee -a "$GITHUB_STEP_SUMMARY"; }

status=$(dbmate --wait --wait-timeout 60s status)
printf '%s\n' "$status"
block Before "$status"

# A migration the branch adds that production already holds ran as it was
# then; an edit since is never applied, so the reviewer must see it.
for name in ${ADDED:-}; do
  if grep -qxF "[X] $name" <<<"$status"; then
    echo "::warning::$name is already applied in production; an edit to it since then is not applied: add a new migration instead"
    note "Already applied: \`$name\`."
  fi
done

pending=$(grep -c '^\[ \] ' <<<"$status" || true)
if [ "$pending" -eq 0 ]; then
  note "Nothing to apply."
  exit 0
fi
# The check `--strict` makes, run here too so a dry run reports it: dbmate
# compares the versions as strings
highest=$(sed -n 's/^\[X\] \([0-9]*\)_.*/\1/p' <<<"$status" | sort | tail -n 1)
lowest=$(sed -n 's/^\[ \] \([0-9]*\)_.*/\1/p' <<<"$status" | sort | head -n 1)
if [ -n "$highest" ] && [[ ! "$lowest" > "$highest" ]]; then
  echo "::error::pending migration $lowest is not after $highest, which production already holds: give it a later version than every applied migration"
  exit 1
fi
if [ "$DRY_RUN" = true ]; then
  echo "::warning::dry run: $pending migration(s) pending, nothing applied; production is not migrated"
  note "Dry run: $pending migration(s) pending, nothing applied."
  exit 0
fi

# What production holds after the run, written even when a migration fails:
# each migration commits on its own, so a failure can leave earlier ones applied.
after() {
  local after
  after=$(dbmate status 2>&1 || true)
  echo "After:"
  printf '%s\n' "$after"
  block After "$after"
}
trap after EXIT
dbmate --strict --no-dump-schema migrate
