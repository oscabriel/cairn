#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
name="${CAIRN_PI:-cairn}"
port="${CAIRN_PORT:-8799}"
config="${XDG_CONFIG_HOME:-$HOME/.config}/pi/server/$name"

if [[ ! "$name" =~ ^[a-z0-9_-]+$ ]]; then
  echo "CAIRN_PI may hold lower-case letters, digits, - and _ only." >&2
  exit 1
fi

if [[ ! "$port" =~ ^[1-9][0-9]{0,4}$ ]] || [ "$port" -gt 65535 ]; then
  echo "CAIRN_PORT is a port number, 1 to 65535." >&2
  exit 1
fi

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
  }' > "$config/pi.json.new"
  mv "$config/pi.json.new" "$config/pi.json"
  echo "Wrote $config/pi.json"
fi

if [ ! -e "$config/mcp.json" ]; then
  cp "$root/ops/roam/mcp.json" "$config/mcp.json"
  echo "Wrote $config/mcp.json"
fi

exec "$root/node_modules/.bin/pi-roam" "$@" --pi "$name"
