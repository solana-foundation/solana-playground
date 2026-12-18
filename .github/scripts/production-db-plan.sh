#!/usr/bin/env bash
# The plan job of production-db.yml: checks a branch's migrations against
# master's and writes the ones it adds to the run's summary for the reviewer
# who approves the migrate job. Needs no Google identity.
#
#   production-db-plan.sh <master migrations dir> <branch migrations dir>
#
# Reads LABEL (what the branch input resolved to), SHA (the commit read),
# DRY_RUN, GITHUB_STEP_SUMMARY and GITHUB_OUTPUT, and writes `added`, the
# names of the migrations the branch adds, space-separated, to GITHUB_OUTPUT.
#
# dbmate identifies a migration by its leading digits and applies pending
# ones in the string order of those versions, so the checks below compare
# versions as strings, not names: a migration whose version production already
# holds would never run, and one that sorts first would run out of order.
#
# Every name reaches the summary, the step's outputs and the log, so a `.sql`
# entry must be a regular file named `<digits>_<letters, digits, _ . ->.sql`:
# a newline, a backtick or a `<` in a name could hide another migration's SQL
# from the reviewer, and a symlink could show the plan other text than dbmate
# reads.
set -euo pipefail
export LC_ALL=C

m=${1:?master migrations dir} b=${2:?branch migrations dir}
: "${LABEL:?}" "${SHA:?}" "${DRY_RUN:?}" "${GITHUB_STEP_SUMMARY:?}" "${GITHUB_OUTPUT:?}"
shopt -s nullglob dotglob

NAME='^([0-9]+)_[A-Za-z0-9_.-]+\.sql$'
version_of() { [[ "$1" =~ $NAME ]] && printf '%s\n' "${BASH_REMATCH[1]}"; }
# dbmate's order: C-locale string order
version_gt() { [[ "$1" > "$2" ]]; }

# The name holding a version in a "<version> <name>" list
holder_of() { awk -v v="$1" '$1 == v { print $2; found = 1 } END { exit !found }' <<<"$2"; }

failed=0
fail() { echo "::error::$1"; failed=1; }

# Refuses what dbmate would read as a migration but the plan cannot show
# safely. Prints nothing; the names are checked, not echoed, so a refused one
# reaches the log only escaped by printf %q.
check_entries() { # dir whose
  local f name
  for f in "$1"/*; do
    name=$(basename "$f")
    if [ -L "$f" ] || { [ -e "$f" ] && [ ! -f "$f" ]; }; then
      [[ "$name" == *.sql || -L "$f" ]] && fail "$2 $(printf %q "$name") is not a regular file"
    elif [[ "$name" == *.sql && ! "$name" =~ $NAME ]]; then
      fail "$2 $(printf %q "$name"): a migration's name must be <digits>_<letters, digits, _ . ->.sql"
    fi
  done
}
check_entries "$m" "master's"
check_entries "$b" "$LABEL's"
[ "$failed" -eq 0 ] || exit 1

master_files=("$m"/*.sql)
[ "${#master_files[@]}" -gt 0 ] || { echo "::error::no migrations under $m"; exit 1; }

# Every version below is checked against all of master's, so the branch holds
# each of master's migrations unchanged: an applied migration is never edited,
# and a branch that lacks one must be rebased first.
newest=
master_versions= # one "<version> <name>" per line
for f in "${master_files[@]}"; do
  name=$(basename "$f")
  v=$(version_of "$name")
  master_versions+="$v $name"$'\n'
  if [ -z "$newest" ] || version_gt "$v" "$newest"; then newest=$v; fi
  if [ ! -f "$b/$name" ]; then
    fail "$LABEL lacks master's migration $name: rebase it onto master"
  elif ! cmp -s "$f" "$b/$name"; then
    fail "$LABEL changes master's migration $name: add a new migration instead"
  fi
done

# A migration the branch adds has a version of its own that sorts after
# master's newest, so a database built from master applies the files in the
# order production did.
added=()
branch_versions=
for f in "$b"/*.sql; do
  name=$(basename "$f")
  [ -f "$m/$name" ] && continue
  v=$(version_of "$name")
  if holder=$(holder_of "$v" "$master_versions"); then
    fail "$LABEL adds $name with version $v, which master's $holder already has: give it a later version"
  elif holder=$(holder_of "$v" "$branch_versions"); then
    fail "$LABEL adds $name and $holder with the same version $v"
  elif ! version_gt "$v" "$newest"; then
    fail "$LABEL adds $name, whose version $v does not sort after master's newest, $newest: give it a later version of the same length"
  fi
  branch_versions+="$v $name"$'\n'
  added+=("$name")
done
[ "$failed" -eq 0 ] || exit 1

echo "added=${added[*]+${added[*]}}" >> "$GITHUB_OUTPUT"
# The log too, not only the summary: what the run read, for whoever debugs it
# from the log alone. Names only; a file's text could carry workflow commands.
echo "$LABEL at $SHA; dry run: $DRY_RUN"
echo "Migrations the branch adds over master: ${added[*]:-none}"

commit_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/commit/$SHA"
{
  echo "## Production migration plan"
  echo
  echo "$LABEL at [\`$SHA\`]($commit_url); dry run: \`$DRY_RUN\`."
  echo
  echo "Migrations the branch adds over master. Production may already hold some of them;"
  echo "the migrate job lists what is pending there and names any it already holds."
  echo
} >> "$GITHUB_STEP_SUMMARY"
if [ "${#added[@]}" -eq 0 ]; then
  echo "None: the branch's migrations are master's." >> "$GITHUB_STEP_SUMMARY"
fi
for name in ${added[@]+"${added[@]}"}; do
  # A fence longer than any run of backticks in the file, so no line of the
  # migration can close it and hide what follows from the reviewer
  longest=$({ grep -o '`\+' "$b/$name" || true; } | awk '{ if (length > n) n = length } END { print n + 0 }')
  fence=$(printf '%*s' "$(( longest >= 3 ? longest + 1 : 3 ))" '' | tr ' ' '`')
  { echo "### \`$name\`"; echo; echo "${fence}sql"; cat "$b/$name"; [ -z "$(tail -c 1 "$b/$name")" ] || echo; echo "$fence"; echo; } >> "$GITHUB_STEP_SUMMARY"
done
