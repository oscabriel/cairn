#!/usr/bin/env bash
set -euo pipefail
server=${1:?usage: hold.sh <server> [port] [host]}
port=${2:-3776}
host=${3:-172.17.0.1}
url=http://$host:$port/$server/mcp
key_header() { printf 'Authorization: Bearer %s\n' "$(tr -d '[:space:]' <"$HOME/.config/cairn/bridges.key")"; }
post() {
	key_header | curl -sS -m 30 -H @- -H 'Content-Type: application/json' \
		-H 'Accept: application/json, text/event-stream' "$@" "$url"
}

session=$(post -D - -o /dev/null -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"cairn-relay-hold","version":"0"}}}' |
	tr -d '\r' | awk -F': ' 'tolower($1) == "mcp-session-id" { print $2 }')
[[ -n $session ]] || {
	echo "no session from $url" >&2
	exit 1
}
post -o /dev/null -H "Mcp-Session-Id: $session" -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'
post -o /dev/null -H "Mcp-Session-Id: $session" -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
echo "$session"
