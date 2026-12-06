#!/usr/bin/env bash
set -euo pipefail

token_file=${1:?usage: ops/executor/convex-app.sh <token-file>}
here=$(cd "$(dirname "$0")" && pwd)
src=$here/apps/convex
org=$(grep '^EXECUTOR_ORG=' "$HOME/.config/cairn/phase-0.env" | cut -d= -f2-)
base=https://exec.gneiss.run/api/organizations/$org

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
chmod 700 "$work"
printf 'Authorization: Bearer %s\nContent-Type: application/json\n' "$(tr -d '\n' <"$token_file")" >"$work/headers"

call() {
  local args=(-sS -o "$work/body" -w '%{http_code}' -X "$1" -H @"$work/headers")
  [[ $# -ge 3 ]] && args+=(--data-binary @"$3")
  local code
  code=$(curl "${args[@]}" "$base$2")
  printf '%s %s: %s\n' "$1" "$(sed -E 's/con_[A-Za-z0-9_-]+/con_.../' <<<"$2")" "$code" >&2
  if [[ $code != 2* ]]; then
    head -c 800 "$work/body" >&2
    printf '\n' >&2
    return 1
  fi
  cat "$work/body"
}

want=$(call GET /framework/release | jq -r .version)
have=$(jq -r .dependencies.apps "$src/package.json")
if [[ $want != "$have" ]]; then
  printf 'Executor runs apps %s; %s/package.json declares %s. Update it first.\n' "$want" "$src" "$have" >&2
  exit 1
fi

jq -n --rawfile index "$src/index.ts" --rawfile provider "$src/provider.ts" --rawfile package "$src/package.json" \
  '{files: [{path: "index.ts", content: $index}, {path: "provider.ts", content: $provider}, {path: "package.json", content: $package}]}' \
  >"$work/files.json"

app=$(call GET /apps | jq -r '[.[] | select(.name == "Convex")][0].id // empty')
if [[ -z $app ]]; then
  jq '{name: "Convex", files}' "$work/files.json" >"$work/create.json"
  app=$(call POST /apps "$work/create.json" | jq -r '.id // .app.id')
  printf 'created %s\n' "$app" >&2
fi
call POST "/apps/$app/deploy" "$work/files.json" | jq -c '{app: (.app.id // .app.slug), version: (.version.id // .version)}'

if call GET "/apps/$app/accounts/app" | jq -e 'length > 0' >/dev/null; then
  printf 'account already connected\n' >&2
  exit 0
fi
printf '{}' >"$work/empty.json"
con=$(call POST "/apps/$app/accounts/app/relay/connections" "$work/empty.json" | jq -r '.connection // .id // (tostring | capture("(?<c>con_[A-Za-z0-9_-]+)").c)')
jq -n --rawfile key "$HOME/.config/cairn/bridges.key" \
  '{method: "apiKey", label: "Relay key", fields: {token: ($key | rtrimstr("\n"))}}' >"$work/submit.json"
call POST "/connections/$con/submit" "$work/submit.json" | jq -c '{account: .id}'
