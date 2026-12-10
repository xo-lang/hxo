#!/bin/sh
# Build and install the `hxo` binary onto PATH (default: ~/xo/bin/hxo).
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
INSTALL_DIR="${1:-$HOME/xo/bin}"
XO_BIN="${XO_BIN:-$(command -v xo || true)}"

if [ -z "$XO_BIN" ]; then
  echo "error: 'xo' compiler not found on PATH (set XO_BIN=/path/to/xo)" >&2
  exit 1
fi

echo "Building hxo with $XO_BIN ($("$XO_BIN" version))..."
mkdir -p "$ROOT/bin" "$INSTALL_DIR"
(cd "$ROOT" && "$XO_BIN" build -o "$ROOT/bin/hxo" .)
# Atomic unlink+copy so macOS arm64 code-signature vnode cache stays valid.
rm -f "$INSTALL_DIR/hxo"
cp "$ROOT/bin/hxo" "$INSTALL_DIR/hxo"
chmod +x "$INSTALL_DIR/hxo"

echo "Installed: $INSTALL_DIR/hxo"
if command -v hxo >/dev/null 2>&1; then
  echo "Ready: $(command -v hxo)"
else
  echo "Note: add '$INSTALL_DIR' to your PATH to run 'hxo' from any directory."
fi
