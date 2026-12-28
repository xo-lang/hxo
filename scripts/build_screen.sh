#!/bin/sh
# Build the remote desktop's screen helper (helpers/screen) as a signed app.
#
#   scripts/build_screen.sh [folder]           default: ~/Applications
#   scripts/build_screen.sh folder release     for both kinds of Mac, as Apple notarizes it
#
# Releases carry it and hxo installs it from there (screen_install.xo): this is for
# work on it.
#
# Sign it with the same certificate each time: macOS keeps the Screen Recording
# permission for that signature. HXO_SIGN_ID names it; else a Developer ID in the
# keychain, else an Apple Development one, else none ("-": the permission is
# lost with each build).
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
[ "$(uname -s)" = Darwin ] || { echo "error: only for macOS" >&2; exit 1; }
DIR="${1:-$HOME/Applications}"
KIND="${2:-local}"
APP="$DIR/Hxo Screen.app"
ID="${HXO_SIGN_ID:-}"
for kind in "Developer ID Application" "Apple Development"; do
  [ "$KIND" != release ] || [ "$kind" = "Developer ID Application" ] || continue
  [ -n "$ID" ] || ID="$(security find-identity -v -p codesigning | awk -v k="$kind" 'index($0, k) { print $2; exit }')"
done
[ "$KIND" != release ] || [ -n "$ID" ] || { echo "error: no Developer ID Application certificate" >&2; exit 1; }
mkdir -p "$APP/Contents/MacOS"
compile() { swiftc -O -swift-version 5 -import-objc-header "$ROOT/helpers/screen/display.h" "$@" "$ROOT/helpers/screen/main.swift"; }
BIN="$APP/Contents/MacOS/hxo-screen"
STAMP=--timestamp=none
if [ "$KIND" = release ]; then
  STAMP=--timestamp
  compile -target arm64-apple-macos14.0 -o "$DIR/screen-arm64" & A=$!
  compile -target x86_64-apple-macos14.0 -o "$DIR/screen-x86_64" & B=$!
  wait "$A"; wait "$B"
  lipo -create -output "$BIN" "$DIR/screen-arm64" "$DIR/screen-x86_64"
  rm -f "$DIR/screen-arm64" "$DIR/screen-x86_64"
else
  compile -o "$BIN"
fi
cp "$ROOT/helpers/screen/Info.plist" "$APP/Contents/Info.plist"
codesign -f -s "${ID:--}" --options runtime "$STAMP" "$APP"
# A way of running it that got lost ends with 2, and hxo would go on without it.
for mode in clipboard pointer audio; do
  HXO_CLIPBOARD=hxo-build-check "$APP/Contents/MacOS/hxo-screen" "$mode" </dev/null >/dev/null || { echo "error: the helper has no $mode" >&2; exit 1; }
done
"$APP/Contents/MacOS/hxo-screen" locked "" </dev/null | grep -qx no || { echo "error: the helper has no locked" >&2; exit 1; }
echo "Built: $APP"
