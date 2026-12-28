#!/bin/sh
# Full check, test, and build gate for xo-lang/hxo.
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
XO_BIN="${XO_BIN:-$(command -v xo || true)}"

if [ -z "$XO_BIN" ]; then
  echo "error: 'xo' compiler not found on PATH" >&2
  exit 1
fi

cd "$ROOT"
XO_WARNINGS=all "$XO_BIN" check ./...
if command -v node >/dev/null 2>&1; then node scripts/web_test.js; node scripts/term_test.js; else echo "note: no node on PATH, scripts/web_test.js and term_test.js did not run" >&2; fi
# The unit tests mostly wait, so the build and the tests of the built program run
# beside them. Their output is shown once they are over.
UNIT="$(mktemp "${TMPDIR:-/tmp}/hxo-unit.XXXXXX")"
"$XO_BIN" test --real ./... > "$UNIT" 2>&1 &
UNIT_PID=$!
trap 'wait "$UNIT_PID" 2>/dev/null || true; rm -f "$UNIT"' EXIT
mkdir -p "$ROOT/bin"
"$XO_BIN" build -o "$ROOT/bin/hxo" .
if command -v node >/dev/null 2>&1; then node scripts/stop_test.js "$ROOT/bin/hxo"; node scripts/term_host_test.js "$ROOT/bin/hxo"; else echo "note: no node on PATH, scripts/stop_test.js and term_host_test.js did not run" >&2; fi
RC=0
wait "$UNIT_PID" || RC=$?
cat "$UNIT"
[ "$RC" = 0 ] || { echo "error: the unit tests failed ($RC)" >&2; exit 1; }
echo "ok: hxo check, test, and build passed"
