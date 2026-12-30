#!/usr/bin/env bash
# Decides what a cicd.yml run deploys: writes `version_tag`, the App Engine version (empty deploys nothing), and
# `releases=true` when the version then goes live, to $GITHUB_OUTPUT.
# Usage: EVENT_NAME=<push|workflow_dispatch> BEFORE=<the commit master held before the push> resolve-deploy.sh
# Needs the history and the tags of the checkout, and GitHub's own variables.
set -euo pipefail

server_changed="$(dirname "${BASH_SOURCE[0]}")/server-changed.sh"

# Only solana-foundation/solana-playground (id 1003072868) deploys: forks such as hoodieshq hold no GCP access.
# A push there stays green with nothing to deploy; a dispatch there fails, so it does not read as a deploy.
if [ "$GITHUB_REPOSITORY_ID" != "1003072868" ]; then
  if [ "$EVENT_NAME" = "workflow_dispatch" ]; then
    echo "::error::Deploy from solana-foundation/solana-playground; $GITHUB_REPOSITORY deploys nothing."
    exit 1
  fi
  echo "::notice::$GITHUB_REPOSITORY deploys nothing; only solana-foundation/solana-playground does."
  echo "version_tag=" >>"$GITHUB_OUTPUT"
  exit 0
fi

# A branch run could deploy unreviewed code, and the GCP sign-in stops it only on the OIDC path. Fails instead of
# passing with nothing to deploy, so it does not read as a deploy.
if [ "$GITHUB_REF" != "refs/heads/master" ]; then
  echo "::error::Deploy from master; $GITHUB_REF deploys nothing."
  exit 1
fi

# The tags cicd.yml gives released merges name versions that exist already, so none of them names a deploy
describe() { git describe --tags --exclude 'server-m-*' "$@" 2>/dev/null || true; }

if [ "$EVENT_NAME" = "workflow_dispatch" ]; then
  tag=$(describe --abbrev=0)
  if [ -z "$tag" ]; then
    echo "::error::No git tag found to derive a deploy version; create a tag before dispatching."
    exit 1
  fi
  # A deploy replaces the version of the same name, which may be live or the one to roll back to
  changed=$("$server_changed" "$tag" HEAD)
  if [ "$changed" = "true" ]; then
    echo "::error::server/ has changed since $tag, so this deploy would put other code under its name. Tag this commit, then run again."
    exit 1
  fi
else
  # A force push can leave no commit to compare with; the last one is then judged alone
  git cat-file -e "$BEFORE^{commit}" 2>/dev/null || BEFORE=$(git rev-parse HEAD^)
  changed=$("$server_changed" "$BEFORE" HEAD)
  if [ "$changed" = "true" ]; then
    # Never a label that may be live, since a deploy replaces a version of the same name: not a tag's, and another one when the whole run is run again
    {
      echo "version_tag=m-${GITHUB_SHA::12}-$GITHUB_RUN_ATTEMPT"
      echo "releases=true"
    } >>"$GITHUB_OUTPUT"
    exit 0
  fi
  tag=$(describe --exact-match)
fi
# App Engine takes no periods in a version
echo "version_tag=${tag//./-}" >>"$GITHUB_OUTPUT"
