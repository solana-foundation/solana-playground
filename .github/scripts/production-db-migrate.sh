#!/usr/bin/env bash
# The migrate job of production-db.yml, run by `migration-url production` with
# DATABASE_URL set to the proxy, so dbmate reaches `solpg` under the
# production user's role.
#
# Reads DATABASE_URL, DBMATE_MIGRATIONS_DIR (the commit the plan job read),
# BRANCH (the workflow's input), ADDED (the plan job's `added`), DRY_RUN and
# GITHUB_STEP_SUMMARY.
#
# `migrate`, not `up`: `up` creates a missing database, which would belong to
# the service account instead of the production user, so a missing database
# fails, as in `make migrate-production-db`.
#
# "Migrate first, then merge" lets production hold another branch's migration
# before master does. dbmate sees only the files in the folder, so its
# `status` and `migrate --strict` miss such a migration; the versions
# production holds are read from `schema_migrations` instead, and the run
# fails on one the branch lacks, or on a pending migration that does not sort
# after every applied one, as dbmate compares versions: as strings.
set -euo pipefail
export LC_ALL=C
: "${DATABASE_URL:?}" "${DBMATE_MIGRATIONS_DIR:?}" "${BRANCH:?}" "${DRY_RUN:?}" "${GITHUB_STEP_SUMMARY:?}"

block() { # title text
  { echo "### $1"; echo; echo '```'; printf '%s\n' "$2"; echo '```'; echo; } >> "$GITHUB_STEP_SUMMARY"
}
note() { echo "$1" | tee -a "$GITHUB_STEP_SUMMARY"; }
psql_value() { psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -qtAX -c "$1"; }
nonempty() { sed '/^$/d'; }

status=$(dbmate --wait --wait-timeout 60s status)
printf '%s\n' "$status"
block Before "$status"

# A migration the branch adds that production already holds ran as it was
# then; an edit since is never applied, so the reviewer must see it. The plan
# job admits only names without spaces or glob characters.
for name in ${ADDED:-}; do
  if grep -qxF "[X] $name" <<<"$status"; then
    echo "::warning::$name is already applied in production; an edit to it since then is not applied: add a new migration instead"
    note "Already applied: \`$name\`."
  fi
done

# What production holds, from the table rather than from `status`. A failed
# query stops the run: read as "no table", it would skip both checks below.
applied=
has_table=$(psql_value "select to_regclass('schema_migrations') is not null")
if [ "$has_table" = t ]; then
  applied=$(psql_value "select version from schema_migrations" | nonempty | sort)
fi
ours=$(find "$DBMATE_MIGRATIONS_DIR" -maxdepth 1 -name '*.sql' -exec basename {} ';' |
  sed -n 's/^\([0-9][0-9]*\)_.*/\1/p' | sort)
lacking=$(comm -23 <(printf '%s\n' "$applied" | nonempty) <(printf '%s\n' "$ours" | nonempty))
if [ -n "$lacking" ]; then
  for v in $lacking; do
    echo "::error::production holds migration $v, which this branch lacks: once the PR that adds it has merged, rebase onto master and run again"
  done
  exit 1
fi

pending=$(grep '^\[ \] ' <<<"$status" | sed 's/^\[ \] //' || true)
if [ -z "$pending" ]; then
  note "Nothing to apply."
  exit 0
fi
count=$(wc -l <<<"$pending" | tr -d ' ')
highest=$(printf '%s\n' "$applied" | nonempty | tail -n 1)
lowest=$(sed -n 's/^\([0-9][0-9]*\)_.*/\1/p' <<<"$pending" | sort | head -n 1)
if [ -n "$highest" ] && [[ ! "$lowest" > "$highest" ]]; then
  echo "::error::pending migration $lowest does not sort after $highest, which production already holds: give it a later version than every applied one"
  exit 1
fi

# The reviewer approved what the plan showed: the migrations the branch adds.
# Another pending one is master's, merged without being migrated; only a run
# for master, whose migrations were reviewed when they merged, applies it.
unseen=$pending
if [ -n "${ADDED:-}" ]; then
  unseen=$(grep -vxF -f <(tr ' ' '\n' <<<"$ADDED" | nonempty) <<<"$pending" || true)
fi
if [ -n "$unseen" ]; then
  for name in $unseen; do
    if [ "$BRANCH" = master ]; then
      echo "::warning::applying master's $name, which production lacks"
      note "Master's, pending in production: \`$name\`."
    else
      echo "::error::production lacks master's $name, which this run's plan did not show: run this workflow for master first"
    fi
  done
  [ "$BRANCH" = master ] || exit 1
fi

if [ "$DRY_RUN" = true ]; then
  echo "::warning::dry run: $count migration(s) pending, nothing applied; production is not migrated"
  note "Dry run: $count migration(s) pending, nothing applied."
  exit 0
fi

# What production holds after the run, written even when a migration fails:
# each migration commits on its own, so a failure can leave earlier ones
# applied. `set +e`: a failed write here must not turn a migrated run red.
after() {
  set +e
  local after
  after=$(dbmate status 2>&1)
  echo "After:"
  printf '%s\n' "$after"
  block After "$after"
}
trap after EXIT
# `--strict` is an option of `migrate`, not of dbmate itself
dbmate --no-dump-schema migrate --strict
