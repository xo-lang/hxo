#!/bin/sh
# Build hxo for Linux and deploy it to Fly.io as a Remote Control hub.
#
#   scripts/deploy_fly.sh            deploy the app named in deploy/fly/.app or fly.toml
#   FLY_APP=name scripts/deploy_fly.sh
#
# The first run for an app also sets it up: the app, a 1 GB volume for the
# hub's state (/data), and its access token (the HXO_TOKEN secret, kept here
# in ~/.hxo/fly-hub-token). Needs flyctl, logged in (flyctl auth login).
#
# An app with an IPv4 address of its own (flyctl ips allocate-v4, billed by Fly) also
# gets UDP for remote desktops (knowledgebase/designs/web-ui-desktop-udp.md).
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
DIR="$ROOT/deploy/fly"
XO_BIN="${XO_BIN:-$(command -v xo || true)}"
TOKEN_FILE="${HXO_FLY_TOKEN_FILE:-$HOME/.hxo/fly-hub-token}"

command -v flyctl >/dev/null 2>&1 || { echo "error: flyctl not found (brew install flyctl)" >&2; exit 1; }
[ -n "$XO_BIN" ] || { echo "error: 'xo' compiler not found on PATH (set XO_BIN=/path/to/xo)" >&2; exit 1; }
flyctl auth whoami >/dev/null 2>&1 || { echo "error: not logged in to Fly.io (flyctl auth login)" >&2; exit 1; }

# The app: FLY_APP, else deploy/fly/.app (one line, not committed), else fly.toml.
APP="${FLY_APP:-}"
[ -n "$APP" ] || { [ -s "$DIR/.app" ] && APP="$(head -1 "$DIR/.app" | tr -d ' \n')"; } || true
[ -n "$APP" ] || APP="$(sed -n 's/^app *= *"\(.*\)"/\1/p' "$DIR/fly.toml" | head -1)"
REGION="$(sed -n 's/^primary_region *= *"\(.*\)"/\1/p' "$DIR/fly.toml" | head -1)"
[ -n "$APP" ] || { echo "error: no app name (set app in deploy/fly/fly.toml or FLY_APP)" >&2; exit 1; }
REGION="${REGION:-iad}"

# First run: the app, its volume and its token.
if ! flyctl status --app "$APP" >/dev/null 2>&1; then
  echo "Creating Fly app $APP..."
  flyctl apps create "$APP"
fi
if ! flyctl volumes list --app "$APP" 2>/dev/null | grep -q hxo_data; then
  echo "Creating volume hxo_data in $REGION..."
  flyctl volumes create hxo_data --region "$REGION" --size 1 --app "$APP" --yes
fi
if ! flyctl secrets list --app "$APP" 2>/dev/null | grep -q HXO_TOKEN; then
  if [ ! -s "$TOKEN_FILE" ]; then
    mkdir -p "$(dirname "$TOKEN_FILE")"
    (umask 077; openssl rand -base64 24 | tr '+/' '-_' | tr -d '=\n' > "$TOKEN_FILE")
  fi
  echo "Setting the hub's access token (from $TOKEN_FILE)..."
  flyctl secrets set HXO_TOKEN="$(cat "$TOKEN_FILE")" --app "$APP" --stage
fi

echo "Building hxo for linux/amd64 with $XO_BIN..."
trap 'rm -f "$DIR/hxo" "$DIR/.udp.toml"' EXIT
HXO_VERSION="$(git -C "$ROOT" describe --tags --always --dirty 2>/dev/null || echo dev)"
XO_VER="$("$XO_BIN" version | head -1)"
(cd "$ROOT" && "$XO_BIN" build --targets=linux/amd64 --stamp "VERSION=$HXO_VERSION" --stamp "XO_VERSION=$XO_VER" --stamp "BUILD_ID=$(date -u +%Y%m%d%H%M%S)" -o "$DIR/hxo" .)

echo "Deploying $APP..."
# UDP for remote desktops needs an IPv4 address of the app's own: with one it is on.
CONFIG=fly.toml
UDP_PORT=3478
IP="$(flyctl ips list --app "$APP" --json | python3 -c 'import json, sys
print(next((i["Address"] for i in json.load(sys.stdin) if i.get("Type") == "v4"), ""))' 2>/dev/null || true)"
if [ -n "$IP" ]; then
  CONFIG=.udp.toml
  { sed "s/^\[env\]/&\\
  HXO_UDP = \"fly-global-services:$UDP_PORT,$IP:$UDP_PORT\"/" "$DIR/fly.toml"
    printf '\n[[services]]\n  internal_port = %s\n  protocol = "udp"\n\n  [[services.ports]]\n    port = %s\n' "$UDP_PORT" "$UDP_PORT"
  } > "$DIR/$CONFIG"
  echo "UDP for remote desktops: $IP:$UDP_PORT"
fi
(cd "$DIR" && flyctl deploy --app "$APP" --config "$CONFIG" --ha=false --remote-only)
# One hub machine: a second would split computers and sessions between two
# volumes (and the second refuses to start).
flyctl scale count 1 --app "$APP" --yes >/dev/null

URL="https://$APP.fly.dev"
echo
echo "Hub: $URL (sign in there with the token in $TOKEN_FILE)"
echo "Connect a computer to it (approve it in the browser that opens):"
echo "  hxo daemon --hub $URL"
