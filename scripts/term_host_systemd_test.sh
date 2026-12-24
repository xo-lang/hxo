#!/bin/sh
# Linux under systemd: terminals outlive a restart and a kill of the daemon's
# user service, and end with `hxo daemon uninstall`. Needs Docker; the
# container runs systemd as its init.
#   scripts/term_host_systemd_test.sh path/to/hxo-linux
# The binary is for Docker's own architecture:
#   xo build --targets=linux/arm64 -o hxo-linux .
set -eu

if [ "${1:-}" != "--inside" ]; then
  BIN="$(cd "$(dirname "${1:?usage: term_host_systemd_test.sh hxo-linux}")" && pwd)/$(basename "$1")"
  HERE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
  IMAGE=hxo-systemd-test
  docker build -q -t "$IMAGE" - >/dev/null <<'EOF'
FROM debian:trixie-slim
RUN apt-get update -qq && apt-get install -y -qq systemd systemd-sysv dbus-user-session libpam-systemd procps curl >/dev/null \
 && useradd -m -s /bin/bash u && mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/u
CMD ["/sbin/init"]
EOF
  C="$(docker run -d --rm --privileged --tmpfs /run --tmpfs /tmp -v "$BIN":/hxo:ro -v "$HERE":/scripts:ro "$IMAGE")"
  trap 'docker rm -f "$C" >/dev/null 2>&1' EXIT
  docker exec -u u "$C" sh /scripts/term_host_systemd_test.sh --inside
  exit
fi

export XDG_RUNTIME_DIR="/run/user/$(id -u)" HXO_UPDATE=off
UNIT=hxo-daemon.service
H="$HOME/.hxo"
cd "$HOME"
mkdir -p ws
cp /hxo ./hxo
failed=0
check() { if [ "$2" = 0 ]; then echo "ok   $1"; else echo "FAIL $1"; failed=1; fi; }
until_ok() { n=$1; shift; while [ "$n" -gt 0 ]; do "$@" >/dev/null 2>&1 && return 0; n=$((n - 1)); sleep .2; done; return 1; }
pid_in() { sed 's/.*"pid":\([0-9]*\).*/\1/' "$H/$1"; }
api() { p=$1; shift; curl -sf -m 10 -H "Authorization: Bearer $(cat "$H/token")" "http://127.0.0.1:7781$p" "$@"; }
new_daemon() { [ "$(pid_in daemon.json)" != "$old" ] && api /terminals; }
listed() { api /terminals | grep -q '"alive":true'; }
gone() { ! kill -0 "$1" 2>/dev/null; }

until_ok 100 systemctl --user show-environment || { echo "FAIL no user systemd in the container"; exit 1; }
./hxo daemon install --workspace "$HOME/ws" >/dev/null
until_ok 50 api /terminals
api /terminals -X POST -d '{}' >/dev/null
host=$(pid_in term-host.json)
shell=$(pgrep -P "$host")
rc=0; grep -q '\.scope$' "/proc/$host/cgroup" || rc=1; check "the host has a scope of its own" $rc

old=$(pid_in daemon.json)
systemctl --user restart "$UNIT"
rc=0; until_ok 100 new_daemon || rc=1; check "the service restarts" $rc
rc=0; { kill -0 "$shell" && listed; } || rc=1; check "the shell outlives a restart" $rc

old=$(pid_in daemon.json)
kill -9 "$old"
rc=0; until_ok 150 new_daemon || rc=1; check "systemd starts a killed daemon again" $rc
rc=0; { kill -0 "$shell" && listed; } || rc=1; check "the shell outlives a kill" $rc

./hxo daemon uninstall >/dev/null
rc=0; until_ok 50 gone "$shell" || rc=1; check "uninstall ends it" $rc
[ "$failed" = 0 ] && echo "ok: term_host_systemd_test"
exit "$failed"
