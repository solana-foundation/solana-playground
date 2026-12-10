#!/usr/bin/env bash
# Runs the server image as App Engine does and checks that a build cannot reach the server:
# builds run as the build user and work, a second build reuses the slot, sources that could read
# a file at compile time are refused, neither user can read the server's environment or binary,
# and the kill wrapper stops the build user's processes.
# Usage: probe.sh <image>. CI's `Image server` job runs it.
set -euo pipefail

image=$1
key="probe-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
here=$(cd "$(dirname "$0")" && pwd)
container=$(docker run -d -p 127.0.0.1:8080:8080 -e PG_API_KEYS="$key" -e PG_BUILD_CONCURRENCY=1 "$image")
trap '{ docker logs "$container" 2>&1 | tail -40; docker rm -f "$container" >/dev/null; } || true' EXIT

fail() {
  echo "::error::$*"
  exit 1
}

as() { docker exec -u "$1" "$container" "${@:2}"; }

ready=
for _ in $(seq 60); do
  [ "$(docker inspect -f '{{.State.Running}}' "$container")" = true ] || fail "the server exited at start"
  if curl -s -o /dev/null http://127.0.0.1:8080/; then ready=1 && break; fi
  sleep 1
done
[ -n "$ready" ] || fail "the server did not answer within 60 seconds"

# POST /build with lib.rs set to $1 (and the uuid $2, if given); the body lands in ./response
build() {
  jq -n --arg code "$1" --arg uuid "${2:-}" \
    '{files: [["/src/lib.rs", $code]]} + (if $uuid == "" then {} else {uuid: $uuid} end)' |
    curl -sS -o response -w '%{http_code}' -H "x-api-key: $key" -H 'origin: http://localhost' \
      -H 'content-type: application/json' --data @- http://127.0.0.1:8080/build
}

# Controls: the checks below that expect a failure would pass on a wrong path or user otherwise
[ "$(as root cat /proc/1/comm)" = solpg-server ] || fail "PID 1 is not the server"
# Root without CAP_SYS_PTRACE cannot read a non-dumpable process's environment either
docker exec --privileged -u root "$container" cat /proc/1/environ | tr '\0' '\n' |
  grep -qx "PG_API_KEYS=$key" || fail "the key is not in PID 1's environment"
as solpg test -r solpg-server || fail "the server binary is not where the checks look"
as solpg-build test -r programs/default/src/lib.rs || fail "the build user cannot read the programs"

# A build runs as the build user and serves its binary; a second one reuses the slot and the uuid
default=$(cat "$here/../programs/default/src/lib.rs")
status=$(build "$default")
[ "$status" = 200 ] || fail "the default program did not build: $status $(cat response)"
uuid=$(jq -r .uuid response)
[ "$uuid" != null ] || fail "no uuid in the build response: $(cat response)"
owner=$(as root stat -c %U "programs/$uuid/solpg.so")
[ "$owner" = solpg-build ] || fail "the binary was written by $owner, not the build user"
curl -sS -o binary -H "x-api-key: $key" "http://127.0.0.1:8080/deploy/$uuid"
[ "$(head -c 4 binary | od -An -c | tr -d ' ')" = '177ELF' ] || fail "/deploy did not return an ELF"
! grep -qaF "$key" binary || fail "the binary holds the API key"
status=$(build "$default fn broken() -> u8 { \"x\" }" "$uuid")
[ "$status" = 200 ] || fail "a rebuild of the same program failed: $status $(cat response)"
grep -q 'error: could not compile' response || fail "the rebuild did not report its compile error"
as solpg rm -r "programs/$uuid" || fail "the server cannot remove a build directory"

# Sources that could read a file at compile time are refused, with their reason
refuse() {
  status=$(build "$1")
  [ "$status" != 200 ] || fail "a source was built: $1"
  grep -q 'which the build server does not allow' response || fail "refused for another reason: $(cat response)"
  ! grep -qF "$key" response || fail "the refusal holds the API key"
}
refuse 'static S: &[u8] = include_bytes!("/proc/1/environ");'
refuse '#[path = "/proc/1/environ"] mod env;'
refuse '#![feature(asm_experimental_arch)] core::arch::global_asm!(".incbin \"/proc/1/environ\"");'
refuse '#![feature(macro_metavar_expr_concat)] macro_rules! m { () => { ${concat(inc, lude_bytes)}!("/proc/1/environ") } }'

# Neither user reads the server's environment or binary
for user in solpg solpg-build; do
  ! as "$user" cat /proc/1/environ >/dev/null 2>&1 || fail "$user can read the server's environment"
done
! as solpg-build cat solpg-server >/dev/null 2>&1 || fail "the build user can read the server binary"

# The server reaches the build user through the two wrappers only, and the kill wrapper works
! as solpg sudo -n -u solpg-build -- /bin/sh -c true 2>/dev/null || fail "sudo lets the server run any command"
as solpg-build setsid sleep 300 &
sleeper=
for _ in $(seq 20); do
  sleeper=$(as root pgrep -u solpg-build -x sleep || true)
  [ -n "$sleeper" ] && break
  sleep 0.2
done
[ -n "$sleeper" ] || fail "the test process did not start"
as solpg sudo -n -u solpg-build -- /usr/local/libexec/solpg/kill-build "$sleeper" || fail "kill-build failed"
! as root pgrep -u solpg-build -x sleep >/dev/null || fail "kill-build left the build user's process running"
wait || true

echo "builds are kept from the server"
