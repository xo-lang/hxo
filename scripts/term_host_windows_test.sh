#!/usr/bin/env bash
# Windows: terminals outlive the daemon's stop, its death and an update.
# Run it in Git Bash, on Windows, as scripts/term_host_test.js is elsewhere:
#   scripts/term_host_windows_test.sh path/to/hxo.exe
# UPDATE=1: also lets the daemon update itself from the published release, with
# a terminal open. For that the binary has to be stamped as an older build:
#   xo build --targets=windows/amd64 --stamp VERSION=v0.0.1 --stamp BUILD_ID=20260101000000 -o hxo .
# It has a home and a port of its own; the hxo installed here is left alone.
set -u
# A daemon started from an SSH session goes through WMI, without this environment.
unset SSH_CONNECTION SSH_CLIENT SSH_TTY
exe=$(realpath "${1:?usage: term_host_windows_test.sh hxo.exe}")
R=$(mktemp -d "$(cygpath -u "$USERPROFILE")/hxo-term-host-XXXXXX") || exit 2
mkdir -p "$R/ws" "$R/bin" && cp "$exe" "$R/bin/hxo.exe" || exit 2
port=$((20000 + RANDOM % 20000))
HOME=$(cygpath -m "$R"); USERPROFILE=$(cygpath -w "$R")
export HOME USERPROFILE HXO_UPDATE=off HXO_NO_BROWSER=1 HXO_TERM_HOST_IDLE_MS=4000
H=$R/.hxo failed=0 host=0 id=

check() { if [ "$2" = 0 ]; then echo "ok   $1"; else echo "FAIL $1"; failed=1; fi; }
pid_in() { sed 's/.*"pid":\([0-9]*\).*/\1/' "$H/$1" 2>/dev/null || echo 0; }
live() { tasklist //FI "PID eq $1" //NH 2>/dev/null | grep -q " $1 "; }
api() { curl -s -m "${wait_s:-20}" -H "Authorization: Bearer $(cat "$H/token" 2>/dev/null)" "http://127.0.0.1:$port$1" "${@:2}"; }
field() { sed -n "s/.*\"$1\":\"\{0,1\}\([^,\"}]*\).*/\1/p"; }
until_ok() { for _ in $(seq "$1"); do "${@:2}" && return 0; sleep .5; done; return 1; }
answers() { api /terminals -f >/dev/null; }
start() { (cd "$R" && "$R/bin/hxo.exe" daemon --workspace "$HOME/ws" --addr "127.0.0.1:$port" >>"$R/daemon.out" 2>&1 &); until_ok 60 answers || { echo "FAIL the daemon does not answer"; tail -5 "$R/daemon.out"; exit 1; }; }
type_in() { api "/terminals/$id/input" -X POST -d "{\"b64\":\"$(printf '%s\r' "$1" | base64 -w0)\"}" >/dev/null; }
output() { wait_s=2 api "/terminals/$id/stream?after=0" | sed -n 's/^data: .*"b64":"\([^"]*\)".*/\1/p' | while read -r l; do echo "$l" | base64 -d; done; }
shows() { output | grep -aqF "$1"; }
dead() { ! live "$1"; }
finish() {
  live "$(pid_in daemon.json)" && api /shutdown -X POST >/dev/null
  [ "$host" != 0 ] && live "$host" && taskkill //F //T //PID "$host" >/dev/null
  sleep 2; cd / && rm -rf "${R:?}"
}
trap finish EXIT

start
new=$(api /terminals -X POST -d '{"cols":100,"rows":30}')
id=$(echo "$new" | field id) created=$(echo "$new" | field created_ms) host=$(pid_in term-host.json)
live "$host"; check "a terminal has a host" $?
[ "$(find "$H/term-host" -name 'hxo-*.exe' | wc -l)" = 1 ]; check "the host runs from its own copy" $?
type_in '$k="kept"; echo "a$(40+2)"'; until_ok 6 shows a42; check "typing" $?

api /shutdown -X POST >/dev/null; until_ok 20 dead "$(pid_in daemon.json)"
live "$host"; check "the host outlives a stop" $?
start
[ "$(api /terminals | field created_ms)" = "$created" ]; check "the same terminal is listed" $?
type_in 'echo "$k-$(1+1)"'; until_ok 6 shows kept-2; check "the same shell after a stop" $?

# Killed, and its binary replaced as an update replaces it.
taskkill //F //PID "$(pid_in daemon.json)" >/dev/null; sleep 1
mv "$R/bin/hxo.exe" "$R/bin/hxo.exe.prev" && cp "$exe" "$R/bin/hxo.exe" && rm "$R/bin/hxo.exe.prev"
check "the old binary can be replaced and deleted" $?
start
type_in 'echo "$k-$(1+2)"'; until_ok 6 shows kept-3; check "the same shell after a kill" $?

if [ -n "${UPDATE:-}" ]; then
  api /shutdown -X POST >/dev/null; until_ok 20 dead "$(pid_in daemon.json)"
  export HXO_UPDATE=auto; old=$("$R/bin/hxo.exe" --version); start
  builds() { grep -hs 'update: running' "$R/daemon.out" "$H/daemon.log" | sed 's/.*(build \([0-9]*\)).*/\1/' | sort -u | wc -l; }
  updated() { [ "$(builds)" -ge 2 ] && answers; }
  until_ok 240 updated; check "it updated itself" $?
  grep -hs 'update: ' "$R/daemon.out" "$H/daemon.log" | sed 's/^/     /'
  [ "$("$R/bin/hxo.exe" --version)" != "$old" ]; check "a newer binary is there" $?
  [ "$(pid_in term-host.json)" = "$host" ] && live "$host"; check "the host is the one from before" $?
  type_in 'echo "$k-$(1+3)"'; until_ok 6 shows kept-4; check "the same shell after an update" $?
fi

api "/terminals/$id/resize" -X POST -d '{"cols":123,"rows":33}' >/dev/null
type_in 'echo "w$($Host.UI.RawUI.WindowSize.Width)"'; until_ok 6 shows w123; check "a new size reaches it" $?
type_in 'exit 7'; exited() { wait_s=2 api "/terminals/$id/stream?after=0" | grep -A1 'event: exit' | grep -q '"code":7'; }
until_ok 5 exited; check "its exit code" $?
api "/terminals/$id" -X DELETE >/dev/null
until_ok 40 dead "$host"; check "an idle host ends" $?
[ "$failed" = 0 ] && echo "ok: term_host_windows_test"
exit $failed
