#!/bin/sh
# The access token comes from the HXO_TOKEN secret; Fly's edge terminates TLS.
# Updates (Settings -> Updates in the Web UI) are installed on the volume, in
# HXO_UPDATE_STAGE; `hxo update pick` runs that build when its signature and
# checksum hold and it is newer than the image's.
set -e
mkdir -p "$HOME/.hxo"
umask 077
printf %s "$HXO_TOKEN" > "$HOME/.hxo/token"
chown -R hxo:hxo "$HOME" /srv/w
BIN="$(runuser -u hxo -- /usr/local/bin/hxo update pick 2>/dev/null || true)"
[ -x "$BIN" ] || BIN=/usr/local/bin/hxo
exec runuser -u hxo -- "$BIN" hub --no-tls --addr 0.0.0.0:7781
