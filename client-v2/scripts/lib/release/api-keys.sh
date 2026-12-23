#!/usr/bin/env bash
# The API keys of a build server version, as cicd.yml deploys it (docs/server-release.md).
# Usage: api-keys.sh add <app.yaml> <keyed> <version> <secret>
#          writes <keyed>: <app.yaml> with the secret's keys, as PG_API_KEYS; no file without keys
#        api-keys.sh report <version>
#          says whether the deployed version has keys
# Needs a signed-in gcloud, and jq.
set -euo pipefail

service=playground-server

# Asks the list first: `describe` fails alike for a version that does not exist and for no answer
keys_of() {
  local versions listed described
  versions=$(gcloud app versions list --service="$service" --format=json) || return
  listed=$(jq --arg id "$1" 'any(.[]; .id == $id)' <<<"$versions") || return
  if [ "$listed" = false ]; then
    echo absent
    return
  fi
  described=$(gcloud app versions describe "$1" --service="$service" --format=json) || return
  jq -r '.envVariables // {} |
    if has("PG_API_KEYS") or has("PG_API_KEY") then "keys" else "no-keys" end' <<<"$described"
}

# Without keys to pass, a new version deploys all the same, since it takes no traffic. One that has
# keys may be live, and deploying it again would take them away: that stops the run, and so does not
# knowing.
without_keys() {
  local state
  state=$(keys_of "$version") || state=unknown
  case "$state" in
    absent | no-keys)
      echo "::error::$1 $version gets no API keys."
      exit 0
      ;;
    keys) echo "::error::$1 $version already runs with API keys, which this deploy would remove, so it stops." ;;
    *) echo "::error::$1 App Engine does not say whether $version has API keys, which this deploy would remove, so it stops." ;;
  esac
  exit 1
}

add() {
  local app_yaml=$1 keyed=$2 version=$3 secret=$4 key line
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
  line=$(jq -rn '"  PG_API_KEYS: " + (env.PG_API_KEYS | tojson)')
  LINE=$line awk '{ print } /^env_variables:/ { print ENVIRON["LINE"]; added = 1 } END { exit !added }' \
    "$app_yaml" >"$keyed"
}

report() {
  local version=$1 state message
  state=$(keys_of "$version") || state=unknown
  case "$state" in
    keys)
      echo "\`$version\` has API keys: its build and deploy routes answer only a request that holds one." >>"$GITHUB_STEP_SUMMARY"
      return
      ;;
    no-keys) message="$version is deployed without API keys: its build and deploy routes are open. Do not release it." ;;
    absent) message="App Engine holds no version $version, so nothing was deployed under that name." ;;
    *) message="App Engine does not say whether $version has API keys. Do not release it before you know." ;;
  esac
  echo "::error::$message"
  echo "**$message**" >>"$GITHUB_STEP_SUMMARY"
}

case "${1:-}:$#" in
  add:5 | report:2) "$@" ;;
  *) echo "usage: api-keys.sh add <app.yaml> <keyed> <version> <secret> | report <version>" >&2; exit 2 ;;
esac
