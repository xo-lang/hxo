#!/bin/sh
# Install hxo from its GitHub releases:
#
#   curl -fsSL https://github.com/xo-lang/hxo/releases/latest/download/install.sh | bash
#   ... | bash -s -- --channel dev        the latest commit's build
#   ... | bash -s -- --version v0.4.0     one release
#   ... | bash -s -- --no-setup           skip the first-run questions
#
# It puts hxo in ~/.local/bin (a folder you own, so hxo can update itself
# there) and adds that folder to PATH in your shell's login profile when it is
# not there yet. The binary's SHA-256 must match the release manifest; later
# updates also check the manifest's signature (hxo update). Remove with
# hxo uninstall. Building from source is scripts/install.sh.
set -eu

REPO="${HXO_REPO:-xo-lang/hxo}"
BASE="https://github.com/$REPO/releases"
DIR="$HOME/.local/bin"
CHANNEL="stable"
VERSION=""
SETUP=1
MARK="# hxo installer"

while [ $# -gt 0 ]; do
  case "$1" in
    --channel) CHANNEL="${2:-}"; shift 2 ;;
    --version) VERSION="${2:-}"; shift 2 ;;
    --no-setup) SETUP=0; shift ;;
    -h|--help) echo "options: --channel stable|dev, --version vX.Y.Z, --no-setup"; exit 0 ;;
    *) echo "hxo install: unknown option $1 (options: --channel stable|dev, --version vX.Y.Z, --no-setup)" >&2; exit 2 ;;
  esac
done
[ -z "${HXO_NO_SETUP:-}" ] || SETUP=0

fail() { echo "hxo install: $*" >&2; exit 1; }

case "$CHANNEL" in
  stable|dev) ;;
  *) fail "--channel is stable or dev" ;;
esac

case "$(uname -s)" in
  Darwin) OS=darwin ;;
  Linux) OS=linux ;;
  MINGW*|MSYS*|CYGWIN*) fail "on Windows, install from PowerShell: irm https://github.com/$REPO/releases/latest/download/install.ps1 | iex" ;;
  *) fail "no hxo build for $(uname -s) yet (macOS, Linux and Windows)" ;;
esac
case "$(uname -m)" in
  arm64|aarch64) ARCH=arm64 ;;
  x86_64|amd64) ARCH=amd64 ;;
  *) fail "no hxo build for $(uname -m) yet (arm64 and amd64)" ;;
esac
PLAT="$OS-$ARCH"

if command -v curl >/dev/null 2>&1; then
  get() { curl -fsSL --retry 2 -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  get() { wget -q -O "$2" "$1"; }
else
  fail "needs curl or wget"
fi
if command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
elif command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
else
  fail "needs shasum or sha256sum to check the download"
fi

if [ -n "$VERSION" ]; then
  MAN_URL="$BASE/download/$VERSION/manifest-stable.json"
elif [ "$CHANNEL" = "dev" ]; then
  MAN_URL="$BASE/download/dev/manifest-dev.json"
else
  MAN_URL="$BASE/latest/download/manifest-stable.json"
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/hxo-install.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

get "$MAN_URL" "$TMP/manifest.json" || fail "could not download $MAN_URL"
MAN="$(tr -d '\n' < "$TMP/manifest.json")"
TAG="$(printf '%s' "$MAN" | sed -n 's/.*"tag":"\([^"]*\)".*/\1/p')"
REL="$(printf '%s' "$MAN" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')"
ENTRY="$(printf '%s' "$MAN" | sed -n "s/.*\"$PLAT\":{\([^}]*\)}.*/\1/p")"
NAME="$(printf '%s' "$ENTRY" | sed -n 's/.*"name":"\([^"]*\)".*/\1/p')"
WANT="$(printf '%s' "$ENTRY" | sed -n 's/.*"sha256":"\([0-9a-fA-F]*\)".*/\1/p' | tr 'A-F' 'a-f')"
[ -n "$TAG" ] && [ -n "$NAME" ] && [ -n "$WANT" ] || fail "release $REL has no build for $PLAT"

echo "Downloading hxo $REL for $PLAT..."
get "$BASE/download/$TAG/$NAME" "$TMP/hxo" || fail "could not download $NAME"
GOT="$(sha256 "$TMP/hxo")"
[ "$GOT" = "$WANT" ] || fail "the download's SHA-256 ($GOT) does not match the release manifest ($WANT): not installed"
chmod +x "$TMP/hxo"

mkdir -p "$DIR"
# A new file renamed over the old one, never a rewrite in place: macOS keeps a
# running binary's code signature cached by file.
cp "$TMP/hxo" "$DIR/.hxo.new.$$"
mv -f "$DIR/.hxo.new.$$" "$DIR/hxo"
echo "Installed $("$DIR/hxo" --version 2>/dev/null || echo "hxo $REL") at $DIR/hxo"

# ~/.local/bin in PATH: when it is not, the login profile adds it.
NEW_TERMINAL=0
case ":$PATH:" in
  *":$DIR:"*) ;;
  *)
    case "${SHELL:-}" in
      */zsh) PROFILE="$HOME/.zprofile" ;;
      */bash) if [ "$OS" = darwin ]; then PROFILE="$HOME/.bash_profile"; else PROFILE="$HOME/.bashrc"; fi ;;
      *) PROFILE="$HOME/.profile" ;;
    esac
    if [ -f "$PROFILE" ] && grep -qF "$MARK" "$PROFILE"; then
      :
    else
      printf '\n%s\nexport PATH="$HOME/.local/bin:$PATH"\n' "$MARK" >> "$PROFILE"
      echo "Added $DIR to PATH in $PROFILE."
    fi
    NEW_TERMINAL=1
    ;;
esac

# Other copies earlier in PATH run instead of this one: removing them is up to you.
OLD_IFS="$IFS"; IFS=:
for d in $PATH; do
  [ -n "$d" ] || continue
  [ "$d" = "$DIR" ] && break
  if [ -x "$d/hxo" ] && [ ! -d "$d/hxo" ]; then
    echo "Note: $d/hxo comes first in PATH, so 'hxo' runs that one. Remove it to use this one: rm -f '$d/hxo' '$d/hxo.prev'"
  fi
done
IFS="$OLD_IFS"

# The daemon that starts at login runs the binary it was installed with.
PLIST="$HOME/Library/LaunchAgents/dev.xolang.hxo.daemon.plist"
if [ -f "$PLIST" ] && command -v plutil >/dev/null 2>&1; then
  AGENT_BIN="$(plutil -extract ProgramArguments.0 raw -o - "$PLIST" 2>/dev/null || true)"
  if [ -n "$AGENT_BIN" ] && [ "$AGENT_BIN" != "$DIR/hxo" ]; then
    echo "Note: the daemon that starts at login runs $AGENT_BIN. To run this one: hxo daemon uninstall, then $DIR/hxo daemon install --workspace DIR"
  fi
fi

# First run on this computer: the setup questions, read from the terminal
# (stdin is this script under curl | bash).
if [ "$SETUP" = 1 ] && [ ! -f "$HOME/.hxo/config.json" ] && [ -t 1 ] && (: < /dev/tty) 2>/dev/null; then
  echo
  "$DIR/hxo" setup < /dev/tty || echo "Setup did not finish: run hxo setup to answer again."
fi

echo
if [ "$NEW_TERMINAL" = 1 ]; then
  echo "Open a new terminal, then run: hxo"
else
  echo "Run: hxo"
fi
