#!/bin/sh
# Sign an hxo binary for macOS with a Developer ID certificate.
#
#   scripts/sign_mac.sh FILE [release]     release: as Apple notarizes it, and a
#                                          missing certificate is an error
#
# Why: launchd pins the program of a service it loads at login. Without a certificate
# it pins that exact file, so the first start after each update is refused; with one it
# pins the team and the identifier, which stay the same
# (knowledgebase/infrastructure/macos-signing.md).
# HXO_SIGN_ID names a certificate; "off" leaves the file as xo built it.
set -eu

FILE="$1"
KIND="${2:-local}"
ID="${HXO_SIGN_ID:-}"
[ "$ID" != off ] || { echo "note: HXO_SIGN_ID=off: $FILE has no Developer ID signature" >&2; exit 0; }
if [ -z "$ID" ] && [ "$(uname -s)" = Darwin ]; then
  ID="$(security find-identity -v -p codesigning | awk '/Developer ID Application/ { print $2; exit }')"
fi
if [ -z "$ID" ]; then
  [ "$KIND" != release ] || { echo "error: no Developer ID Application certificate to sign $FILE with (HXO_SIGN_ID=off releases it without)" >&2; exit 1; }
  exit 0
fi
# Apple notarizes only what has the hardened runtime and a timestamp.
if [ "$KIND" = release ]; then set -- --options runtime --timestamp; else set -- --timestamp=none; fi
codesign -f -s "$ID" -i dev.xolang.hxo "$@" "$FILE"
codesign --verify --strict "$FILE"
