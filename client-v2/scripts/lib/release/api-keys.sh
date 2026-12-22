#!/usr/bin/env bash
# The API keys of a build server version, as cicd.yml deploys it (docs/server-release.md).
# Usage: api-keys.sh add <app.yaml> <version> <secret>   the secret's keys into <app.yaml>, as PG_API_KEYS
#        api-keys.sh report <version>                    whether the deployed version has keys
# Needs a signed-in gcloud, and jq.
set -euo pipefail

service=playground-server

# Whether the version exists and has keys: its variables' names only
has_keys() {
  gcloud app versions describe "$1" --service="$service" --format=json |
    jq -e '.envVariables // {} | has("PG_API_KEYS") or has("PG_API_KEY")' >/dev/null
}

# Without keys to pass, a new version deploys all the same, since it takes no traffic. One that has
# keys may be live, and deploying it again would take them away: that stops the run.
without_keys() {
  if has_keys "$version" 2>/dev/null; then
    echo "::error::$1 $version already runs with API keys, which this deploy would remove, so it stops."
    exit 1
  fi
  echo "::error::$1 $version gets no API keys."
  exit 0
}

add() {
  local app_yaml=$1 version=$2 secret=$3 key
  if ! PG_API_KEYS=$(gcloud secrets versions access latest --secret="$secret"); then
    without_keys "Cannot read the secret $secret from Secret Manager."
  fi
  [ -n "${PG_API_KEYS//[[:space:],]/}" ] || without_keys "The secret $secret holds no key."

  # GitHub masks only values it is told of: each key, wherever it appears later
  while read -r key; do
    [ -z "$key" ] || echo "::add-mask::$key"
  done < <(tr ',' '\n' <<<"$PG_API_KEYS")

  export PG_API_KEYS
  # A JSON string is a YAML one
  LINE=$(jq -rn '"  PG_API_KEYS: " + (env.PG_API_KEYS | tojson)') \
    awk '{ print } /^env_variables:/ { print ENVIRON["LINE"]; added = 1 } END { exit !added }' \
    "$app_yaml" >"$app_yaml.keyed"
  mv "$app_yaml.keyed" "$app_yaml"
}

report() {
  local version=$1
  if has_keys "$version"; then
    echo "\`$version\` has API keys: its build and deploy routes answer only a request that holds one." >>"$GITHUB_STEP_SUMMARY"
  else
    echo "::error::$version is deployed without API keys: its build and deploy routes are open. Do not release it."
    echo "**\`$version\` is deployed without API keys: its build and deploy routes are open. Do not release it.**" >>"$GITHUB_STEP_SUMMARY"
  fi
}

case "${1:-}:$#" in
  add:4 | report:2) "$@" ;;
  *) echo "usage: api-keys.sh add <app.yaml> <version> <secret> | report <version>" >&2; exit 2 ;;
esac
