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
"$XO_BIN" test --real ./...
mkdir -p "$ROOT/bin"
"$XO_BIN" build -o "$ROOT/bin/hxo" .
echo "ok: hxo check, test, and build passed"
