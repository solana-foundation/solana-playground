#!/usr/bin/env bash
# Runs the server image as App Engine does and checks that a build cannot reach the server:
# builds run as the build user and work, a second build reuses the slot, sources that read a file at
# compile time get a permission error for the server's files and for another program's sources,
# neither user can read the server's environment or binary, the kill wrapper stops the build user's
# processes, and a server whose home holds a file a build can read, or that runs outside its home,
# does not start.
# App Engine's kernel has no Landlock, so the container is denied it too: nothing here may pass
# because of it.
# Usage: probe.sh <image>, on host port $PROBE_PORT (8080 unless set). CI's `Image server` job runs it.
set -euo pipefail

image=$1
port=${PROBE_PORT:-8080}
key="probe-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
here=$(cd "$(dirname "$0")" && pwd)
# ENOSYS (38), as a kernel without Landlock answers
seccomp=$(mktemp)
echo '{"defaultAction": "SCMP_ACT_ALLOW", "syscalls": [{"names": ["landlock_create_ruleset"], "action": "SCMP_ACT_ERRNO", "errnoRet": 38}]}' >"$seccomp"
container=$(docker run -d --security-opt "seccomp=$seccomp" -p "127.0.0.1:$port:8080" -e PG_API_KEYS="$key" -e PG_BUILD_CONCURRENCY=1 "$image")
trap '{ docker logs "$container" 2>&1 | tail -40; docker rm -f "$container" >/dev/null; rm -f "$seccomp"; } || true' EXIT

fail() {
  echo "::error::$*"
  exit 1
}

as() { docker exec -u "$1" "$container" "${@:2}"; }

ready=
for _ in $(seq 60); do
  [ "$(docker inspect -f '{{.State.Running}}' "$container")" = true ] || fail "the server exited at start"
  if curl -s -o /dev/null http://127.0.0.1:$port/; then ready=1 && break; fi
  sleep 1
done
[ -n "$ready" ] || fail "the server did not answer within 60 seconds"
# The server exits at start unless the build user is refused its files, which the loop above catches

# POST /build with lib.rs set to $1 (and the uuid $2, if given); the body lands in ./response
build() {
  jq -n --arg code "$1" --arg uuid "${2:-}" \
    '{files: [["/src/lib.rs", $code]]} + (if $uuid == "" then {} else {uuid: $uuid} end)' |
    curl -sS -o response -w '%{http_code}' -H "x-api-key: $key" -H 'origin: http://localhost' \
      -H 'content-type: application/json' --data @- http://127.0.0.1:$port/build
}

# Controls: the checks below that expect a failure would pass on a wrong path or user otherwise
[ "$(as root cat /proc/1/comm)" = solpg-server ] || fail "PID 1 is not the server"
# Root without CAP_SYS_PTRACE cannot read a non-dumpable process's environment either
docker exec --privileged -u root "$container" cat /proc/1/environ | tr '\0' '\n' |
  grep -qx "PG_API_KEYS=$key" || fail "the key is not in PID 1's environment"
as solpg test -r solpg-server || fail "the server binary is not where the checks look"
as solpg-build cat programs/Cargo.toml >/dev/null || fail "the build user cannot read the manifest"

# A build runs as the build user and serves its binary; a second one reuses the slot and the uuid
default=$(cat "$here/../programs/default/src/lib.rs")
status=$(build "$default")
[ "$status" = 200 ] || fail "the default program did not build: $status $(cat response)"
uuid=$(jq -r .uuid response)
[ "$uuid" != null ] || fail "no uuid in the build response: $(cat response)"
owner=$(as root stat -c %U "programs/$uuid/solpg.so")
[ "$owner" = solpg-build ] || fail "the binary was written by $owner, not the build user"
curl -sS -o binary -H "x-api-key: $key" "http://127.0.0.1:$port/deploy/$uuid"
[ "$(head -c 4 binary | od -An -c | tr -d ' ')" = '177ELF' ] || fail "/deploy did not return an ELF"
! grep -qaF "$key" binary || fail "the binary holds the API key"
status=$(build "$default fn broken() -> u8 { \"x\" }" "$uuid")
[ "$status" = 200 ] || fail "a rebuild of the same program failed: $status $(cat response)"
grep -q 'error: could not compile' response || fail "the rebuild did not report its compile error"

# A source that reads a file at compile time builds nothing from it: the key reaches neither the
# response nor a binary. `$2`, if given, must appear in the compiler's output: the
# permission error, so the check fails if the source stops failing for that reason
leak() {
  status=$(build "$1")
  [ "$status" = 200 ] || fail "the build did not run: $status $(cat response)"
  ! grep -qF "$key" response || fail "the build output holds the API key: $1"
  if ! grep -q 'error: could not compile' response; then
    leaked=$(jq -r .uuid response)
    curl -sS -o binary -H "x-api-key: $key" "http://127.0.0.1:$port/deploy/$leaked"
    ! grep -qaF "$key" binary || fail "the binary holds the API key: $1"
  fi
  [ -z "${2:-}" ] || grep -qF "$2" response || fail "no \"$2\" in the build output of $1: $(cat response)"
}
denied='Permission denied'
leak 'static S: &[u8] = include_bytes!("/proc/1/environ");' "$denied"
leak 'static S: &[u8] = include_bytes!("/home/solpg/solpg-server");' "$denied"
leak '#[path = "/proc/1/environ"] mod env;' "$denied"
leak '#![feature(asm_experimental_arch)] core::arch::global_asm!(".incbin \"/proc/1/environ\"");'
leak '#![feature(macro_metavar_expr_concat)] macro_rules! m { () => { ${concat(inc, lude_bytes)}!("/proc/1/environ") } }'

# Another program's sources, and the slot whose manifest names the last program, are closed
# between builds
as solpg test -r "programs/$uuid/src/lib.rs" || fail "the first program's sources are gone"
for file in "programs/$uuid/src/lib.rs" programs/0/Cargo.toml .profile; do
  as solpg test -r "$file" || fail "$file is not where the checks look"
  ! as solpg-build cat "$file" >/dev/null 2>&1 || fail "the build user can read $file"
done
for dir in . programs "programs/$uuid" programs/0; do
  ! as solpg-build ls "$dir" >/dev/null 2>&1 || fail "the build user can list $dir"
done
leak "pub static S: &str = include_str!(\"/home/solpg/programs/$uuid/src/lib.rs\");" "$denied"
# Nor does the slot hand the next build what cargo wrote of the last one: `deps/solpg.d` names its UUID
output=$(as solpg sh -c 'ls programs/0/target/sbpf*/release/deps/solpg.d') || fail "cargo no longer writes deps/solpg.d"
# and a killed build's temporary files, which only the build user can delete, are gone too
as root install -d -o solpg-build -m 700 programs/0/tmp/left || fail "cannot leave a file in the slot"
leak "pub static S: &str = include_str!(\"/home/solpg/$output\");" "No such file"
! as root test -e programs/0/tmp/left || fail "a build keeps the last one's temporary files"
as solpg rm -r "programs/$uuid" || fail "the server cannot remove a build directory"

# Neither user reads the server's environment or binary
for user in solpg solpg-build; do
  ! as "$user" cat /proc/1/environ >/dev/null 2>&1 || fail "$user can read the server's environment"
done
! as solpg-build cat solpg-server >/dev/null 2>&1 || fail "the build user can read the server binary"

# The build user reads every crate, or a build that compiles its dependencies fails, and changes none
unreadable=$(as solpg-build find .cargo/registry ! -readable) || fail "cannot search the crates"
[ -z "$unreadable" ] || fail "the build user cannot read $unreadable"
writable=$(as solpg-build find .cargo -writable ! -name '.global-cache' ! -name '.package-cache*' ! -type l) || fail "cannot search .cargo"
[ -z "$writable" ] || fail "the build user can write $writable"

# The build wrapper empties a slot's tmp and nothing else
for tmp in programs programs/0 programs//tmp programs/0/../tmp /home/solpg/programs/0/tmp programs/0/tmp/; do
  output=$(as solpg sudo -n -u solpg-build -- /usr/local/libexec/solpg/build-sbf --tmp "$tmp" --version 2>&1) &&
    fail "build-sbf took $tmp as a slot's tmp"
  grep -q 'must be programs/<slot>/tmp' <<<"$output" || fail "build-sbf refused $tmp for another reason: $output"
done

# A FIFO the build user can read is refused, not waited on
as solpg mkfifo -m 644 fifo
output=$(as solpg-build timeout 10 /usr/local/libexec/solpg/check-access /home/solpg/fifo 2>&1) && fail "check-access passed a readable FIFO"
grep -q 'can read: /home/solpg/fifo' <<<"$output" || fail "check-access did not name the FIFO: $output"

# The server reaches the build user through the wrappers sudoers lists only, and the kill wrapper works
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
as root ps -o stat= -p "$sleeper" | grep -qv '^Z' && fail "kill-build left the build user's process running"
wait || true

# A file in the server's home that the server cannot close, and a build can read, stops it at start
refused=$(docker run --rm -u root --entrypoint sh "$image" -c \
  'echo x >left-open && exec setpriv --reuid solpg --regid solpg --clear-groups timeout 30 ./solpg-server' 2>&1) &&
  fail "the server started beside a file a build can read"
grep -q 'the build user can read: /home/solpg/left-open' <<<"$refused" || fail "the server stopped for another reason: $refused"

# Outside its home it would close the wrong directory
refused=$(docker run --rm -w /tmp --entrypoint timeout "$image" 30 /home/solpg/solpg-server 2>&1) &&
  fail "the server started outside its home"
grep -q 'the server runs in /tmp, not in its home' <<<"$refused" || fail "the server stopped for another reason: $refused"

echo "builds are kept from the server"
