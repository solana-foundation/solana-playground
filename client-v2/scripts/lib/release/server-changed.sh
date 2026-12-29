#!/usr/bin/env bash
# Prints `true` when the build server that deploys from <to> differs from the one that deploys from <from>, else `false`.
# Usage: server-changed.sh <from> <to>
set -euo pipefail

[ "$#" -eq 2 ] || { echo "usage: server-changed.sh <from> <to>" >&2; exit 2; }

status=0
# gcloud uploads server/ alone, so nothing outside it changes what deploys
git diff --quiet "$1" "$2" -- ':(top)server' ':(top,exclude)server/README.md' || status=$?
case "$status" in
  0) echo false ;;
  1) echo true ;;
  *) exit "$status" ;;
esac
