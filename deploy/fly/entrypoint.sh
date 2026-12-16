#!/bin/sh
# The access token comes from the HXO_TOKEN secret; Fly's edge terminates TLS.
set -e
mkdir -p "$HOME/.hxo"
umask 077
printf %s "$HXO_TOKEN" > "$HOME/.hxo/token"
exec hxo daemon --user --no-tls --addr 0.0.0.0:7781
