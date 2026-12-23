#!/usr/bin/env bash
# Runs the server image as App Engine does and checks that a build reaches neither the server nor
# another build: each slot builds as a user of its own, a second build reuses the slot and finds
# nothing of the first, sources that read a file at compile time get a permission error for the
# server's files and for a program that builds at the same moment, whose UUID no build can see, no
# user can read the server's environment or binary, the kill wrapper stops a build's processes, and a
# server whose home holds a file a build can read, that runs outside its home, or that has fewer
# slots than builds, does not start.
# App Engine's kernel has no Landlock, so the container is denied it too: nothing here may pass
# because of it.
# Usage: probe.sh <image built with BUILD_SLOTS=2>, on host port $PROBE_PORT (8080 unless set). CI's `Image server` job runs it.
set -euo pipefail

image=$1
port=${PROBE_PORT:-8080}
key="probe-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
here=$(cd "$(dirname "$0")" && pwd)
# ENOSYS (38), as a kernel without Landlock answers
seccomp=$(mktemp)
echo '{"defaultAction": "SCMP_ACT_ALLOW", "syscalls": [{"names": ["landlock_create_ruleset"], "action": "SCMP_ACT_ERRNO", "errnoRet": 38}]}' >"$seccomp"
container=$(docker run -d --security-opt "seccomp=$seccomp" -p "127.0.0.1:$port:8080" -e PG_API_KEYS="$key" -e PG_BUILD_CONCURRENCY=2 "$image")
trap '{ docker logs "$container" 2>&1 | tail -40; docker rm -f "$container" >/dev/null; rm -f "$seccomp"; } || true' EXIT

fail() {
  echo "::error::$*"
  exit 1
}

as() { docker exec -u "$1" "$container" "${@:2}"; }

# Whether user $1 runs a process named $2. A killed orphan stays a zombie, which runs nothing: PID 1
# is the server, which never reaps it
runs() { as root ps -u "$1" -o stat=,comm= | awk -v name="$2" '$1 !~ /^Z/ && $2 == name { found = 1 } END { exit !found }'; }

ready=
for _ in $(seq 60); do
  [ "$(docker inspect -f '{{.State.Running}}' "$container")" = true ] || fail "the server exited at start"
  if curl -s -o /dev/null http://127.0.0.1:$port/; then ready=1 && break; fi
  sleep 1
done
[ -n "$ready" ] || fail "the server did not answer within 60 seconds"
# The server exits at start unless each build user is refused its files, which the loop above catches

# POST /build with lib.rs set to $1 (and the uuid $2, if given); the body lands in ./response, or $3
build() {
  jq -n --rawfile code <(printf '%s' "$1") --arg uuid "${2:-}" \
    '{files: [["/src/lib.rs", $code]]} + (if $uuid == "" then {} else {uuid: $uuid} end)' |
    curl -sS -o "${3:-response}" -w '%{http_code}' -H "x-api-key: $key" -H 'origin: http://localhost' \
      -H 'content-type: application/json' --data @- http://127.0.0.1:$port/build
}

# Controls: the checks below that expect a failure would pass on a wrong path or user otherwise
[ "$(as root cat /proc/1/comm)" = solpg-server ] || fail "PID 1 is not the server"
# Root without CAP_SYS_PTRACE cannot read a non-dumpable process's environment either
docker exec --privileged -u root "$container" cat /proc/1/environ | tr '\0' '\n' |
  grep -qx "PG_API_KEYS=$key" || fail "the key is not in PID 1's environment"
as solpg test -r solpg-server || fail "the server binary is not where the checks look"
as solpg-build-0 cat programs/0/Cargo.toml >/dev/null || fail "a build user cannot read its slot's manifest"
as solpg-build-1 cat programs/1/Cargo.toml >/dev/null || fail "a build user cannot read its slot's manifest"

# A build runs as its slot's user and serves its binary, which does not name the uuid; a second one reuses the slot and the uuid
default=$(cat "$here/../programs/default/src/lib.rs")
status=$(build "$default")
[ "$status" = 200 ] || fail "the default program did not build: $status $(cat response)"
uuid=$(jq -r .uuid response)
[ "$uuid" != null ] || fail "no uuid in the build response: $(cat response)"
owner=$(as root stat -c %U programs/0/out/solpg.so)
[ "$owner" = solpg-build-0 ] || fail "the binary was written by $owner, not the slot's user"
curl -sS -o binary -H "x-api-key: $key" "http://127.0.0.1:$port/deploy/$uuid"
[ "$(head -c 4 binary | od -An -c | tr -d ' ')" = '177ELF' ] || fail "/deploy did not return an ELF"
! grep -qaF "$key" binary || fail "the binary holds the API key"
grep -qaF src/lib.rs binary || fail "the binary no longer names its sources, so the next check proves nothing"
! grep -qaF "$uuid" binary || fail "the binary holds the UUID"
status=$(build "$default fn broken() -> u8 { \"x\" }" "$uuid")
[ "$status" = 200 ] || fail "a rebuild of the same program failed: $status $(cat response)"
grep -q 'error: could not compile' response || fail "the rebuild did not report its compile error"

# Only lib.rs and its modules are the program: another entry point is neither compiled nor left behind
jq -n --arg code "$default" '{files: [["/src/lib.rs", $code], ["/src/main.rs", "not rust"], ["/src/bin/extra.rs", "not rust"]]}' |
  curl -sS -o response -H "x-api-key: $key" -H 'content-type: application/json' --data @- http://127.0.0.1:$port/build
grep -q Finished response || fail "a program with a main.rs did not build: $(cat response)"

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

# A stored program is closed to every build, and a slot to the other slots' builds
for file in "programs/$uuid/solpg.so" programs/1/Cargo.toml .profile; do
  as solpg test -r "$file" || fail "$file is not where the checks look"
  ! as solpg-build-0 cat "$file" >/dev/null 2>&1 || fail "slot 0's user can read $file"
done
for dir in . programs "programs/$uuid" programs/1; do
  ! as solpg-build-0 ls "$dir" >/dev/null 2>&1 || fail "slot 0's user can list $dir"
done
# What the server creates from now on is closed to them too
umask=$(as root sed -n 's/^Umask:[[:space:]]*//p' /proc/1/status)
[ "$umask" = 0027 ] || fail "the server's umask is $umask"
! as solpg-build-0 id -nG | tr ' ' '\n' | grep -qx solpg || fail "a build user is in the server's group"

# A slot hands the next build nothing of the last one: not its sources, not what cargo wrote of it,
as solpg sh -c 'mkdir programs/0/src/last && echo x >programs/0/src/last/mod.rs' || fail "cannot leave a source in the slot"
output=$(as solpg sh -c 'ls programs/0/target/sbpf*/release/deps/solpg.d') || fail "cargo no longer writes deps/solpg.d"
# not a killed build's temporary files, which only the slot's user can delete, and no process
as root install -d -o solpg-build-0 -m 700 programs/0/tmp/left programs/0/out/left || fail "cannot leave a file in the slot"
as solpg-build-0 setsid sleep 301 &
for _ in $(seq 20); do runs solpg-build-0 sleep && break; sleep 0.2; done
runs solpg-build-0 sleep || fail "the test process did not start"
leak "pub static S: &str = include_str!(\"/home/solpg/$output\");" "No such file"
for left in src/last tmp/left out/left; do
  ! as root test -e "programs/0/$left" || fail "a build keeps the last one's $left"
done
! runs solpg-build-0 sleep || fail "a process of the slot's last build still runs"
wait || true
as solpg rm -r "programs/$uuid" || fail "the server cannot remove a build directory"

# A source can have the linker write a file: it changes none of the dependencies the slot's builds
# share, and the next build finds none it added
dep=$(as solpg sh -c 'ls programs/0/target/sbpf*/release/deps/lib*.rlib | grep -v libsolpg | head -1')
[ -n "$dep" ] || fail "the slot holds no dependency where the checks look"
sum=$(as solpg sha256sum "$dep")
map() { build "#![feature(link_arg_attribute)]
$default
#[link(kind = \"link-arg\", name = \"--Map=/home/solpg/$1\")] extern \"C\" {}"; }
status=$(map "$dep.map")
[ "$status" = 200 ] && as solpg test -s "$dep.map" || fail "the linker no longer writes a map, so the next check proves nothing: $status $(cat response)"
status=$(map "$dep")
[ "$status" = 200 ] || fail "the build did not run: $status $(cat response)"
grep -qF "$denied" response || fail "the linker was not refused a dependency: $(cat response)"
[ "$(as solpg sha256sum "$dep")" = "$sum" ] || fail "a source changed a dependency of its slot"
! as root test -e "$dep.map" || fail "a build keeps a file the last one added to the dependencies"
status=$(build "$default")
[ "$status" = 200 ] && grep -q Finished response || fail "the slot no longer builds: $status $(cat response)"
! grep -q 'Compiling [^s]' response || fail "the slot compiled its dependencies again: $(cat response)"

# Two builds at the same moment: the second finds neither the sources, the slot nor the UUID of the
# first, which is long enough to outlast it
victim=11111111-2222-4333-8444-555555555555
long=$(
  echo "$default"
  echo 'pub const SECRET: &str = "victim-source";'
  for i in $(seq 6000); do
    echo "pub fn f$i(x: u64) -> u64 { let mut v = std::vec::Vec::new(); for i in 0..x { v.push(i * $i); } v.iter().sum() }"
  done
)
build "$long" "$victim" victim >victim-status &
builder=$!
compiling=
for _ in $(seq 100); do
  runs solpg-build-0 rustc && compiling=1 && break
  sleep 0.2
done
[ -n "$compiling" ] || fail "the first build did not start in slot 0"
as solpg grep -q victim-source programs/0/src/lib.rs || fail "the first build's sources are not where the checks look"
# The command line of a process is open to every user
commands=$(as solpg-build-1 sh -c 'cat /proc/[0-9]*/cmdline 2>/dev/null | tr "\0" "\n"')
grep -qx programs/0/Cargo.toml <<<"$commands" || fail "the first build's command line is not where the checks look"
! grep -qF "$victim" <<<"$commands" || fail "a command line holds the UUID of a running build"
for file in src/lib.rs Cargo.toml; do
  leak "pub static S: &str = include_str!(\"/home/solpg/programs/0/$file\");" "$denied"
done
runs solpg-build-0 rustc || fail "the first build ended before the second, so they did not overlap"
wait "$builder" || fail "the first build's request failed"
[ "$(cat victim-status)" = 200 ] || fail "the first build failed: $(cat victim-status) $(head -c 2000 victim)"
! grep -q 'error: could not compile' victim || fail "the first build did not compile: $(head -c 2000 victim)"

# No user reads the server's environment, and no build its binary
for user in solpg solpg-build-0 solpg-build-1; do
  ! as "$user" cat /proc/1/environ >/dev/null 2>&1 || fail "$user can read the server's environment"
done
! as solpg-build-0 cat solpg-server >/dev/null 2>&1 || fail "a build user can read the server binary"

# A build user reads the whole toolchain, or a build that compiles its dependencies fails, and
# changes none of it
toolchain='.cargo .rustup .local/share/solana .cache/solana'
# shellcheck disable=SC2086 # a list of paths
unreadable=$(as solpg-build-0 find $toolchain ! -type l ! -readable) || fail "cannot search the toolchain"
[ -z "$unreadable" ] || fail "a build user cannot read $unreadable"
# shellcheck disable=SC2086
writable=$(as solpg-build-0 find $toolchain -writable ! -name '.global-cache' ! -name '.package-cache*' ! -type l) || fail "cannot search the toolchain"
[ -z "$writable" ] || fail "a build user can write $writable"

# The build wrapper takes a slot's number and nothing else, and a user has no use of another's slot
for slot in '' . .. 0/.. 0/../1 /home/solpg -1; do
  output=$(as solpg sudo -n -u solpg-build-0 -- /usr/local/libexec/solpg/build-sbf "$slot" --version 2>&1) &&
    fail "build-sbf took \"$slot\" as a slot"
  grep -q 'usage: build-sbf <slot>' <<<"$output" || fail "build-sbf refused \"$slot\" for another reason: $output"
done
! as solpg sudo -n -u solpg-build-0 -- /usr/local/libexec/solpg/build-sbf 1 --version >/dev/null 2>&1 || fail "slot 0's user built in slot 1"

# A FIFO a build user can read is refused, not waited on
as solpg mkfifo -m 644 fifo
output=$(as solpg-build-0 timeout 10 /usr/local/libexec/solpg/check-access 0 /home/solpg/fifo 2>&1) && fail "check-access passed a readable FIFO"
grep -q 'can read: /home/solpg/fifo' <<<"$output" || fail "check-access did not name the FIFO: $output"

# The server reaches the build users through the wrappers sudoers lists only, and the kill wrapper works
! as solpg sudo -n -u solpg-build-0 -- /bin/sh -c true 2>/dev/null || fail "sudo lets the server run any command"
! as solpg sudo -n -u root -- /usr/local/libexec/solpg/build-sbf 0 --version >/dev/null 2>&1 || fail "sudo lets the server build as root"
as solpg-build-0 setsid sleep 300 &
sleeper=
for _ in $(seq 20); do
  sleeper=$(as root ps -u solpg-build-0 -o pid=,stat=,comm= | awk '$2 !~ /^Z/ && $3 == "sleep" { print $1 }' || true)
  [ -n "$sleeper" ] && break
  sleep 0.2
done
[ -n "$sleeper" ] || fail "the test process did not start"
as solpg sudo -n -u solpg-build-0 -- /usr/local/libexec/solpg/kill-build "$sleeper" || fail "kill-build failed"
as root ps -o stat= -p "$sleeper" | grep -qv '^Z' && fail "kill-build left the build's process running"
wait || true

# A file in the server's home that the server cannot close, and a build can read, stops it at start
refused=$(docker run --rm -u root --entrypoint sh "$image" -c \
  'echo x >left-open && exec setpriv --reuid solpg --regid solpg --init-groups timeout 30 ./solpg-server' 2>&1) &&
  fail "the server started beside a file a build can read"
grep -q 'the build user can read: /home/solpg/left-open' <<<"$refused" || fail "the server stopped for another reason: $refused"

# Outside its home it would close the wrong directory
refused=$(docker run --rm -w /tmp --entrypoint timeout "$image" 30 /home/solpg/solpg-server 2>&1) &&
  fail "the server started outside its home"
grep -q 'the server runs in /tmp, not in its home' <<<"$refused" || fail "the server stopped for another reason: $refused"

# A build past the image's slots would have no user of its own
refused=$(docker run --rm -e PG_BUILD_CONCURRENCY=3 --entrypoint timeout "$image" 60 ./solpg-server 2>&1) &&
  fail "the server started with more builds than slots"
grep -q 'Build slot 2 of 3' <<<"$refused" || fail "the server stopped for another reason: $refused"

echo "builds are kept from the server and from each other"
