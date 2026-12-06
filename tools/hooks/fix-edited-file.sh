#!/bin/sh
input=$(cat)
file=$(printf '%s' "$input" | jq -r '.tool_input.file_path // empty')
case "$file" in
  '' | */.claude/* | */.agents/* | */pnpm-lock.yaml) exit 0 ;;
esac
printf '%s' "$input" | pnpm exec ultracite fix --hook
