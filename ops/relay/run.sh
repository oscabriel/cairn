#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
state=$HOME/.local/state/cairn
mkdir -p "$state/relay"

config=$state/relay/gateway.json
sed -e "s|@HOME@|$HOME|g" -e "s|@RELAY@|$here|g" "$here/gateway.template.json" >"$config.tmp"
mv "$config.tmp" "$config"

exec "$here/node_modules/.bin/supergateway" --config "$config"
