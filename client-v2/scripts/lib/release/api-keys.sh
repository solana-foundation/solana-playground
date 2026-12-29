#!/usr/bin/env bash
# The API keys of a build server version, as cicd.yml deploys it (docs/server-release.md).
# Usage: api-keys.sh add <app.yaml> <version> <secret>
#          adds the secret's keys to <app.yaml>, as PG_API_KEYS
#        api-keys.sh report <app.yaml> <version>
#          says whether the deployed version has keys; fails if <app.yaml> does and it may not
#        api-keys.sh require <app.yaml> <version>
#          fails if <app.yaml> passed no keys, for a version about to be released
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
  local app_yaml=$1 version=$2 secret=$3 key line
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
    "$app_yaml" >"$app_yaml.keyed"
  mv "$app_yaml.keyed" "$app_yaml"
}

# The line `add` writes
passed_keys() { grep -q '^  PG_API_KEYS: ' "$1"; }

require() {
  local app_yaml=$1 version=$2
  if ! passed_keys "$app_yaml"; then
    echo "::error::$version has no API keys, so it stays parked and traffic does not move. See \"The server's API keys\" in docs/server-release.md."
    exit 1
  fi
}

report() {
  local app_yaml=$1 version=$2 state message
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
  # Keys were passed, so a version without them is a failed deploy
  if passed_keys "$app_yaml"; then
    exit 1
  fi
}

case "${1:-}:$#" in
  add:4 | report:3 | require:3) "$@" ;;
  *) echo "usage: api-keys.sh add <app.yaml> <version> <secret> | report <app.yaml> <version> | require <app.yaml> <version>" >&2; exit 2 ;;
esac
