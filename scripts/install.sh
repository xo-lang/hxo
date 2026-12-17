#!/bin/sh
# Build and install the `hxo` binary into ~/.local/bin/hxo, the only place
# hxo is installed (updates land there too).
#
# ~/.local/bin is yours, so hxo can update itself there, and it is the usual
# per-user folder for command-line tools. When the default folder is not in
# PATH, the line that adds it goes in your shell's login profile.
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
DEFAULT_DIR="$HOME/.local/bin"
if [ $# -gt 0 ]; then
  echo "error: scripts/install.sh takes no folder: hxo always installs to ~/.local/bin" >&2
  exit 2
fi
INSTALL_DIR="$DEFAULT_DIR"
XO_BIN="${XO_BIN:-$(command -v xo || true)}"

if [ -z "$XO_BIN" ]; then
  echo "error: 'xo' compiler not found on PATH (set XO_BIN=/path/to/xo)" >&2
  exit 1
fi

echo "Building hxo with $XO_BIN ($("$XO_BIN" version))..."
mkdir -p "$ROOT/bin" "$INSTALL_DIR"
HXO_VERSION="$(git -C "$ROOT" describe --tags --always --dirty 2>/dev/null || echo dev)"
XO_VER="$("$XO_BIN" version | head -1)"
(cd "$ROOT" && "$XO_BIN" build --stamp "VERSION=$HXO_VERSION" --stamp "XO_VERSION=$XO_VER" --stamp "BUILD_ID=$(date -u +%Y%m%d%H%M%S)" -o "$ROOT/bin/hxo" .)
echo "Built $("$ROOT/bin/hxo" --version)"
# Atomic unlink+copy so macOS arm64 code-signature vnode cache stays valid.
rm -f "$INSTALL_DIR/hxo"
cp "$ROOT/bin/hxo" "$INSTALL_DIR/hxo"
chmod +x "$INSTALL_DIR/hxo"
INSTALL_DIR="$(CDPATH= cd -- "$INSTALL_DIR" && pwd)"
echo "Installed: $INSTALL_DIR/hxo"

# The folder in PATH: when it is not, add it in the login profile (default
# folder only: a folder you chose is yours to put in PATH).
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    if [ "$INSTALL_DIR" = "$(CDPATH= cd -- "$DEFAULT_DIR" && pwd)" ]; then
      case "${SHELL:-}" in
        */zsh) PROFILE="$HOME/.zprofile" ;;
        */bash) PROFILE="$HOME/.bash_profile" ;;
        *) PROFILE="" ;;
      esac
      LINE='export PATH="$HOME/.local/bin:$PATH"'
      if [ -z "$PROFILE" ]; then
        echo "Note: add '$INSTALL_DIR' to your PATH to run 'hxo' from any folder."
      elif [ -f "$PROFILE" ] && grep -qF "# hxo installer" "$PROFILE"; then
        echo "PATH: $PROFILE already adds $INSTALL_DIR: open a new terminal to use it."
      else
        printf '\n# hxo installer\n%s\n' "$LINE" >> "$PROFILE"
        echo "PATH: added $INSTALL_DIR in $PROFILE: open a new terminal to use it."
      fi
    else
      echo "Note: add '$INSTALL_DIR' to your PATH to run 'hxo' from any folder."
    fi
    ;;
esac

# Another hxo earlier in PATH would run instead of this one (and update
# itself, not this one).
FIRST=""
OLD_IFS="$IFS"; IFS=:
for d in $PATH; do
  if [ -n "$d" ] && [ -x "$d/hxo" ] && [ ! -d "$d/hxo" ]; then FIRST="$d/hxo"; break; fi
done
IFS="$OLD_IFS"
if [ -n "$FIRST" ] && [ "$FIRST" != "$INSTALL_DIR/hxo" ]; then
  echo "Warning: $FIRST comes first in PATH, so 'hxo' runs that one. Remove it (and hxo.prev beside it):"
  echo "  rm -f '$FIRST' '$FIRST.prev'"
fi

# A daemon installed at login (hxo daemon install) runs the binary it was
# installed with.
PLIST="$HOME/Library/LaunchAgents/dev.xolang.hxo.daemon.plist"
if [ -f "$PLIST" ] && command -v plutil >/dev/null 2>&1; then
  AGENT_BIN="$(plutil -extract ProgramArguments.0 raw -o - "$PLIST" 2>/dev/null || true)"
  if [ -n "$AGENT_BIN" ] && [ "$AGENT_BIN" != "$INSTALL_DIR/hxo" ]; then
    echo "Warning: the daemon that starts at login runs $AGENT_BIN. To run this one:"
    echo "  hxo daemon uninstall && $INSTALL_DIR/hxo daemon install --workspace DIR"
  fi
fi
