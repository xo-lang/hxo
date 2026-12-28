#!/bin/sh
# Publish an hxo release to GitHub: every platform's binary, a manifest naming
# each with its SHA-256, and the manifest's signature made with the release
# key. Computers and hubs update from these (update.xo, hxo update).
#
#   scripts/release.sh stable v0.3.0   tag v0.3.0 at HEAD and publish it as the latest release
#   scripts/release.sh dev             publish HEAD as the `dev` prerelease (it replaces the last one)
#   RELEASE_DRY_RUN=1 scripts/release.sh ...   build and sign into a folder, publish nothing
#
# HEAD must be clean, on origin/main, and pass scripts/check.sh (the builds run beside it). Needs gh (logged in), the xo
# toolchain (XO_BIN or xo on PATH), and the release key (~/.hxo/release-key,
# from hxo release keygen; its public half is in update.xo release_pubkeys).
# The macOS builds are signed with a Developer ID certificate from the keychain
# (scripts/sign_mac.sh; HXO_SIGN_ID names one, HXO_SIGN_ID=off skips it).
#
# Two more programs of the releaser's own, each used when it is there
# (knowledgebase/infrastructure/release-signing.md):
#   ~/.hxo/release-notarize ZIP           Apple's check; 0 when accepted (HXO_NOTARIZE)
#   ~/.hxo/release-sign-windows EXE...    signs in place (HXO_SIGN_WINDOWS)
#
# With a Windows machine to test on, make ~/.hxo/release-windows-test an
# executable that runs `$2` (scripts/term_host_windows_test.sh) on `$1` (the
# built hxo.exe) there and exits with its status: nothing is published unless
# that is 0. HXO_WINDOWS_TEST names another one; HXO_WINDOWS_TEST=off skips it.
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
REPO="${HXO_RELEASE_REPO:-xo-lang/hxo}"
PLATFORMS="${HXO_RELEASE_PLATFORMS:-darwin/arm64 darwin/amd64 linux/amd64 linux/arm64 windows/amd64 windows/arm64}"
XO_BIN="${XO_BIN:-$(command -v xo || true)}"
CHANNEL="${1:-}"
VERSION="${2:-}"
DRY="${RELEASE_DRY_RUN:-}"

usage() { echo "usage: scripts/release.sh stable vX.Y.Z | scripts/release.sh dev" >&2; exit 2; }
[ -n "$XO_BIN" ] || { echo "error: 'xo' not found (set XO_BIN)" >&2; exit 1; }
[ -s "$HOME/.hxo/release-key" ] || { echo "error: no release key at ~/.hxo/release-key (hxo release keygen)" >&2; exit 1; }
[ -n "$DRY" ] || command -v gh >/dev/null 2>&1 || { echo "error: gh not found" >&2; exit 1; }

cd "$ROOT"
if [ -z "$DRY" ]; then
  git diff --quiet && git diff --cached --quiet || { echo "error: the tree has uncommitted changes" >&2; exit 1; }
  git fetch -q origin
  git merge-base --is-ancestor HEAD origin/main || { echo "error: HEAD is not on origin/main (push it first)" >&2; exit 1; }
fi

case "$CHANNEL" in
  stable)
    echo "$VERSION" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || usage
    if [ -z "$DRY" ] && git rev-parse -q --verify "refs/tags/$VERSION" >/dev/null; then echo "error: tag $VERSION exists" >&2; exit 1; fi
    TAG="$VERSION"
    HXO_VERSION="$VERSION"
    ;;
  dev)
    [ -z "$VERSION" ] || usage
    TAG="dev"
    HXO_VERSION="$(git describe --tags --always)"
    ;;
  *) usage ;;
esac

BUILD_ID="$(date -u +%Y%m%d%H%M%S)"
XO_VER="$("$XO_BIN" version | head -1)"
OUT="$(mktemp -d "${TMPDIR:-/tmp}/hxo-release.XXXXXX")"
LOGS="$OUT/logs"; mkdir -p "$LOGS"
JOBS=""
# What runs in the background ends before its folder goes: it starts nothing new
# once there is a `stop`.
finish() {
  touch "$LOGS/stop"
  for J in $JOBS; do wait "$J" 2>/dev/null || true; done
  if [ -z "$DRY" ]; then rm -rf "$OUT"; else rm -rf "$LOGS"; fi
}
trap finish EXIT
trap 'exit 130' INT TERM
began="$(date +%s)"
took() { echo "-- $1: $(($(date +%s) - began)) s after the start"; }

SPECS=""
HOST_BIN=""
HOST_OS="$(uname -s | tr 'A-Z' 'a-z')"
HOST_ARCH="$(uname -m)"; [ "$HOST_ARCH" = "x86_64" ] && HOST_ARCH="amd64"; [ "$HOST_ARCH" = "aarch64" ] && HOST_ARCH="arm64"
MACS=""
OTHERS=""
for P in $PLATFORMS; do
  OS="${P%/*}"; ARCH="${P#*/}"
  NAME="hxo-$OS-$ARCH"
  if [ "$OS" = "darwin" ]; then MACS="$MACS $P"; else OTHERS="$OTHERS $P"; fi
  [ "$OS" = "windows" ] && NAME="$NAME.exe"
  SPECS="$SPECS $OS-$ARCH=$OUT/$NAME"
  [ "$OS" = "$HOST_OS" ] && [ "$ARCH" = "$HOST_ARCH" ] && HOST_BIN="$OUT/$NAME"
done
WITH_SCREEN=""
if [ "$HOST_OS" = darwin ] && [ "${HXO_SIGN_ID:-}" != off ]; then
  WITH_SCREEN=1
  SPECS="$SPECS darwin-screen=$OUT/hxo-screen-darwin.zip"
fi

go_on() { [ ! -e "$LOGS/stop" ] || exit 1; }
build() {
  for P in "$@"; do
    go_on
    OS="${P%/*}"; ARCH="${P#*/}"
    NAME="hxo-$OS-$ARCH"
    echo "Building $NAME ($HXO_VERSION, $BUILD_ID)..."
    "$XO_BIN" build --targets="$P" --stamp "VERSION=$HXO_VERSION" --stamp "XO_VERSION=$XO_VER" --stamp "BUILD_ID=$BUILD_ID" -o "$OUT/$NAME" .
    # Before the manifest is made: it names the signed file's SHA-256.
    if [ "$OS" = "darwin" ]; then "$ROOT/scripts/sign_mac.sh" "$OUT/$NAME" release; fi
    # Windows: xo writes NAME.exe and its debug symbols (NAME.pdb, not shipped).
    if [ "$OS" = "windows" ]; then rm -f "$OUT/$NAME.pdb"; fi
  done
}
# The remote desktop's helper app for Macs (screen_install.xo), and Apple's check of
# all that runs on a Mac. The app keeps its ticket; a plain program cannot carry one,
# and macOS asks Apple for it.
mac_app() {
  [ -n "$WITH_SCREEN" ] || return 0
  go_on
  MAC="$OUT/mac"; mkdir -p "$MAC"
  "$ROOT/scripts/build_screen.sh" "$MAC" release
  for F in "$OUT"/hxo-darwin-*; do [ ! -f "$F" ] || cp "$F" "$MAC/"; done
  NOTARIZE="${HXO_NOTARIZE:-$HOME/.hxo/release-notarize}"
  if [ "$NOTARIZE" != off ] && [ -x "$NOTARIZE" ]; then
    go_on
    echo "Notarizing the macOS builds..."
    ditto -c -k "$MAC" "$OUT/mac.zip"
    "$NOTARIZE" "$OUT/mac.zip" || { echo "error: Apple did not accept the macOS builds; nothing was released (HXO_NOTARIZE=off skips it)" >&2; exit 1; }
    xcrun stapler staple -q "$MAC/Hxo Screen.app"
    rm -f "$OUT/mac.zip"
  else
    echo "note: the macOS builds are not notarized (no $NOTARIZE)" >&2
  fi
  ditto -c -k --keepParent "$MAC/Hxo Screen.app" "$OUT/hxo-screen-darwin.zip"
  rm -rf "$MAC"
}

# The builds, and Apple's check, go on beside the tests. The Windows signatures, which
# are billed, the test on Windows and publishing wait until all of that has passed.
# shellcheck disable=SC2086
( set -e; build $MACS; mac_app; took "the Mac builds are ready" ) > "$LOGS/mac" 2>&1 &
MAC_JOB=$!
# shellcheck disable=SC2086
( set -e; build $OTHERS; took "the Linux and Windows builds are ready" ) > "$LOGS/others" 2>&1 &
OTHERS_JOB=$!
JOBS="$MAC_JOB $OTHERS_JOB"

# Nothing is released that fails its checks and tests.
XO_BIN="$XO_BIN" "$ROOT/scripts/check.sh" || { echo "error: scripts/check.sh failed; nothing was released" >&2; exit 1; }
took "the checks passed"

# Waits for one job and shows what it said.
ended() {
  RC=0
  wait "$1" || RC=$?
  cat "$LOGS/$2"
  [ "$RC" = 0 ] || { echo "error: $3 failed; nothing was released" >&2; exit 1; }
}
ended "$OTHERS_JOB" others "the Linux and Windows builds"
ended "$MAC_JOB" mac "the Mac builds"
JOBS=""
# The Windows builds' signature: each one is billed, so a dry run makes none unless told.
SIGN_WIN="${HXO_SIGN_WINDOWS:-$HOME/.hxo/release-sign-windows}"
if [ "$SIGN_WIN" = off ] || { [ -n "$DRY" ] && [ -z "${HXO_SIGN_WINDOWS:-}" ]; }; then
  echo "note: the Windows builds are not signed" >&2
elif [ -x "$SIGN_WIN" ]; then
  "$SIGN_WIN" "$OUT"/hxo-windows-*.exe || { echo "error: signing the Windows builds failed; nothing was released (HXO_SIGN_WINDOWS=off skips it)" >&2; exit 1; }
else
  echo "note: no $SIGN_WIN: the Windows builds are not signed" >&2
fi
# The Windows build on Windows, where there is a machine for it.
WIN_TEST="${HXO_WINDOWS_TEST:-$HOME/.hxo/release-windows-test}"
if [ "$WIN_TEST" = "off" ]; then
  echo "note: HXO_WINDOWS_TEST=off: the Windows build was not tested on Windows" >&2
elif [ ! -f "$OUT/hxo-windows-amd64.exe" ]; then
  echo "note: no windows/amd64 build in this release to test" >&2
elif [ -x "$WIN_TEST" ]; then
  echo "Testing hxo-windows-amd64.exe on Windows..."
  "$WIN_TEST" "$OUT/hxo-windows-amd64.exe" "$ROOT/scripts/term_host_windows_test.sh" || { echo "error: the Windows test failed; nothing was released (HXO_WINDOWS_TEST=off skips it)" >&2; exit 1; }
elif [ -n "${HXO_WINDOWS_TEST:-}" ]; then
  echo "error: HXO_WINDOWS_TEST=$WIN_TEST is not an executable" >&2
  exit 1
else
  echo "note: no $WIN_TEST: the Windows build was not tested on Windows" >&2
fi
took "Windows is done"
[ -n "$HOST_BIN" ] || { echo "error: no build for this machine ($HOST_OS/$HOST_ARCH) to sign with" >&2; exit 1; }

# The installer rides along with each release (curl .../latest/download/install.sh | bash).
cp "$ROOT/install.sh" "$OUT/install.sh"
cp "$ROOT/install.ps1" "$OUT/install.ps1"

MAN="$OUT/manifest-$CHANNEL.json"
# shellcheck disable=SC2086
"$HOST_BIN" release manifest "$CHANNEL" "$HXO_VERSION" "$TAG" "$BUILD_ID" $SPECS > "$MAN"
"$HOST_BIN" release sign "$MAN" > "$MAN.sig"
"$HOST_BIN" release verify "$MAN"

# Release notes: HXO_RELEASE_NOTES (a Markdown file) if given, else every
# commit since the last stable release, one line each, then how it was built.
PREV="$(git describe --tags --abbrev=0 --match 'v[0-9]*' HEAD 2>/dev/null || true)"
[ "$CHANNEL" = "stable" ] && [ "$PREV" = "$TAG" ] && PREV="$(git describe --tags --abbrev=0 --match 'v[0-9]*' HEAD^ 2>/dev/null || true)"
NOTES_FILE="$OUT/notes.md"
if [ -n "${HXO_RELEASE_NOTES:-}" ]; then
  cat "$HXO_RELEASE_NOTES" > "$NOTES_FILE"
else
  {
    echo "## Changes"
    echo
    if [ -n "$PREV" ]; then git log --no-merges --format='- %s' "$PREV..HEAD"; else git log --no-merges --format='- %s' -20; fi
  } > "$NOTES_FILE"
fi
{
  echo
  echo "---"
  echo "Built from $(git rev-parse --short HEAD)${PREV:+ (changes since $PREV)} with $XO_VER at $BUILD_ID UTC."
  echo "Computers and hubs install it by themselves (update = auto), or run: hxo update"
} >> "$NOTES_FILE"
[ -n "$DRY" ] && { echo "--- notes:"; cat "$NOTES_FILE"; }

if [ -n "$DRY" ]; then
  echo "Dry run: built and signed into $OUT (nothing published)"
  exit 0
fi

if [ "$CHANNEL" = "stable" ]; then
  git tag -a "$TAG" -m "hxo $TAG"
  git push -q origin "$TAG"
  gh release create "$TAG" --repo "$REPO" --title "hxo $TAG" --notes-file "$NOTES_FILE" --latest "$OUT"/hxo-* "$OUT"/manifest-* "$OUT"/install.sh "$OUT"/install.ps1
else
  gh release delete dev --repo "$REPO" --yes --cleanup-tag >/dev/null 2>&1 || true
  gh release create dev --repo "$REPO" --target "$(git rev-parse HEAD)" --prerelease --title "hxo dev ($HXO_VERSION)" --notes-file "$NOTES_FILE" "$OUT"/hxo-* "$OUT"/manifest-* "$OUT"/install.sh "$OUT"/install.ps1
fi
took "published"
echo "Published hxo $HXO_VERSION ($CHANNEL): https://github.com/$REPO/releases/tag/$TAG"
