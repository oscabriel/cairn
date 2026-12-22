#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
name="${CAIRN_PI:-cairn}"
port="${CAIRN_PORT:-8799}"
config="${XDG_CONFIG_HOME:-$HOME/.config}/pi/server/$name"

if [ ! -d "$root/node_modules/@earendil-works/pi-roam" ]; then
  echo "Run pnpm install in $root first." >&2
  exit 1
fi

if [ ! -e "$config/pi.json" ]; then
  mkdir -p "$config"
  jq -n --arg plugins "$root/plugins" --argjson port "$port" '{
    "$schema": "https://pi.dev/schemas/pi-roam.schema.json",
    port: $port,
    plugins: { sources: [$plugins] }
  }' > "$config/pi.json"
  echo "Wrote $config/pi.json"
fi

if [ ! -e "$config/mcp.json" ]; then
  cp "$root/ops/roam/mcp.json" "$config/mcp.json"
  echo "Wrote $config/mcp.json"
fi

exec "$root/node_modules/.bin/pi-roam" "$@" --pi "$name"
