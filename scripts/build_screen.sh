#!/bin/sh
# Build the remote desktop's screen helper (helpers/screen) as a signed app.
#
#   scripts/build_screen.sh [folder]     default: ~/Applications
#
# Sign it with the same certificate each time: macOS keeps the Screen Recording
# permission for that signature. HXO_SIGN_ID names it; else a Developer ID in the
# keychain, else an Apple Development one, else none ("-": the permission is
# lost with each build).
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
[ "$(uname -s)" = Darwin ] || { echo "error: only for macOS" >&2; exit 1; }
DIR="${1:-$HOME/Applications}"
APP="$DIR/Hxo Screen.app"
ID="${HXO_SIGN_ID:-}"
for kind in "Developer ID Application" "Apple Development"; do
  [ -n "$ID" ] || ID="$(security find-identity -v -p codesigning | awk -v k="$kind" 'index($0, k) { print $2; exit }')"
done
mkdir -p "$APP/Contents/MacOS"
swiftc -O -swift-version 5 -import-objc-header "$ROOT/helpers/screen/display.h" -o "$APP/Contents/MacOS/hxo-screen" "$ROOT/helpers/screen/main.swift"
cp "$ROOT/helpers/screen/Info.plist" "$APP/Contents/Info.plist"
codesign -f -s "${ID:--}" --options runtime --timestamp=none "$APP"
# A way of running it that got lost ends with 2, and hxo would go on without it.
for mode in clipboard pointer audio; do
  HXO_CLIPBOARD=hxo-build-check "$APP/Contents/MacOS/hxo-screen" "$mode" </dev/null >/dev/null || { echo "error: the helper has no $mode" >&2; exit 1; }
done
"$APP/Contents/MacOS/hxo-screen" locked "" </dev/null | grep -qx no || { echo "error: the helper has no locked" >&2; exit 1; }
echo "Built: $APP"
