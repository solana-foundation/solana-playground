#!/usr/bin/env bash
# Runs the server image as App Engine does and checks that a build cannot reach the server:
# a build runs as the build user and works, a source that reads a file at compile time is
# refused, and neither user can read the server's environment or binary.
# Usage: probe.sh <image>. CI's `Image server` job runs it.
set -euo pipefail

image=$1
key="probe-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
here=$(cd "$(dirname "$0")" && pwd)
container=$(docker run -d -p 127.0.0.1:8080:8080 -e PG_API_KEYS="$key" -e PG_BUILD_CONCURRENCY=1 "$image")
trap 'docker logs "$container" 2>&1 | tail -40; docker rm -f "$container" >/dev/null' EXIT

fail() {
  echo "::error::$*"
  exit 1
}

for _ in $(seq 60); do
  curl -s -o /dev/null http://127.0.0.1:8080/ && break
  sleep 1
done

# POST /build with lib.rs set to $1; the body lands in ./response, the status is printed
build() {
  jq -n --arg code "$1" '{files: [["/src/lib.rs", $code]]}' |
    curl -sS -o response -w '%{http_code}' -H "x-api-key: $key" -H 'origin: http://localhost' \
      -H 'content-type: application/json' --data @- http://127.0.0.1:8080/build
}

status=$(build "$(cat "$here/../programs/default/src/lib.rs")")
[ "$status" = 200 ] || fail "the default program did not build: $status $(cat response)"
uuid=$(jq -r .uuid response)
owner=$(docker exec "$container" stat -c %U "programs/$uuid/solpg.so")
[ "$owner" = solpg-build ] || fail "the binary was written by $owner, not the build user"
curl -sS -o binary -H "x-api-key: $key" "http://127.0.0.1:8080/deploy/$uuid"
[ "$(head -c 4 binary | od -An -c | tr -d ' ')" = '177ELF' ] || fail "/deploy did not return an ELF"

status=$(build 'static S: &[u8] = include_bytes!("/proc/1/environ");')
[ "$status" != 200 ] || fail "a source reading /proc/1/environ was built"
grep -q 'reads a file at compile time' response || fail "refused for another reason: $(cat response)"

for user in solpg solpg-build; do
  if docker exec -u "$user" "$container" cat /proc/1/environ >/dev/null 2>&1; then
    fail "$user can read the server's environment"
  fi
done
if docker exec -u solpg-build "$container" cat solpg-server >/dev/null 2>&1; then
  fail "the build user can read the server binary"
fi

echo "builds are kept from the server"
