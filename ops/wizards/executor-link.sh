#!/usr/bin/env bash

set -euo pipefail

if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && [[ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]]; then
  BOLD=$(tput bold); DIM=$(tput dim); RESET=$(tput sgr0)
  BLUE=$(tput setaf 4); GREEN=$(tput setaf 2); YELLOW=$(tput setaf 3); RED=$(tput setaf 1)
else
  BOLD=""; DIM=""; RESET=""; BLUE=""; GREEN=""; YELLOW=""; RED=""
fi

TOTAL_STAGES=0

_STAGE_INDEX=0
ENV_FILE="${ENV_FILE:-.env}"
WRITTEN_ENV=()
WRITTEN_SECRET=()
SKIPPED=()

_clear() {
  [[ -t 1 ]] || return 0
  if command -v tput >/dev/null 2>&1; then tput clear; else printf '\033[2J\033[3J\033[H'; fi
}

banner() {
  _clear
  printf '\n%s%s  %s%s\n' "$BOLD" "$BLUE" "$1" "$RESET"
  printf '%s  %s stages%s\n\n' "$DIM" "$TOTAL_STAGES" "$RESET"
  printf '%s  You drive the browser; this wizard tells you exactly what to do and\n' "$DIM"
  printf '  captures the values you copy back. Stop any time with Ctrl-C and re-run\n'
  printf '  later, since it remembers values already saved.%s\n' "$RESET"
  pause "Ready to start?"
}

stage() {
  _clear
  _STAGE_INDEX=$((_STAGE_INDEX + 1))
  printf '\n%s%s▸ Stage %s/%s · %s%s\n' \
    "$BOLD" "$BLUE" "$_STAGE_INDEX" "$TOTAL_STAGES" "$1" "$RESET"
}

say()  { printf '  %s\n' "$1"; }
step() { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }

open_url() {
  local url="$1" opener="" c
  printf '  %s↗ opening%s %s\n' "$GREEN" "$RESET" "$url"
  for c in wslview explorer.exe xdg-open open; do
    command -v "$c" >/dev/null 2>&1 && { opener=$c; break; }
  done
  if [[ -z "$opener" || ( "$opener" == xdg-open && -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ) ]]; then
    warn "couldn't open a browser; visit it manually: $url"
    return 0
  fi
  ( "$opener" "$url" </dev/null >/dev/null 2>&1 & )
  note "if no tab opened, visit it manually"
}

pause() {
  printf '  %s%s%s ' "$DIM" "${1:-Press Enter to continue}" "$RESET"
  read -r _ || true
}

confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  read -r reply || true
  [[ "$reply" =~ ^[Yy] ]]
}

_existing() {
  [[ -f "$ENV_FILE" ]] || return 1
  local line; line=$(grep -E "^${1}=" "$ENV_FILE" | tail -n1) || return 1
  printf '%s' "${line#*=}"
}

ask() {
  local key="$1" prompt="$2" current input
  current=$(_existing "$key" || true)
  if [[ -n "$current" ]]; then
    printf '  %s%s%s %s[Enter keeps current]%s ' "$BOLD" "$prompt" "$RESET" "$DIM" "$RESET"
  else
    printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  fi
  read -r input || true
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

ask_secret() {
  local key="$1" prompt="$2" current input
  current=$(_existing "$key" || true)
  if [[ -n "$current" ]]; then
    printf '  %s%s%s %s[Enter keeps current]%s ' "$BOLD" "$prompt" "$RESET" "$DIM" "$RESET"
  else
    printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  fi
  read -rs input || true
  printf '\n'
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

write_env() {
  local key="$1" value="$2" tmp
  touch "$ENV_FILE"
  tmp=$(mktemp)
  grep -vE "^${key}=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  mv "$tmp" "$ENV_FILE"
  WRITTEN_ENV+=("$key")
  printf '  %s✓ wrote%s %s → %s\n' "$GREEN" "$RESET" "$key" "$ENV_FILE"
}

set_secret() {
  local name="$1" value="$2"
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    if printf '%s' "$value" | gh secret set "$name" >/dev/null 2>&1; then
      WRITTEN_SECRET+=("$name")
      printf '  %s✓ set%s GitHub secret %s\n' "$GREEN" "$RESET" "$name"
      return
    fi
  fi
  SKIPPED+=("GitHub secret $name (set it manually: gh secret set $name)")
  warn "skipped GitHub secret $name: gh not ready; set it later"
}

set_var() {
  local name="$1" value="$2"
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    if gh variable set "$name" --body "$value" >/dev/null 2>&1; then
      printf '  %s✓ set%s GitHub variable %s\n' "$GREEN" "$RESET" "$name"
      return
    fi
  fi
  SKIPPED+=("GitHub variable $name")
  warn "skipped GitHub variable $name, gh not ready; set it later"
}

finish() {
  _clear
  printf '\n%s%s  ✓ Setup complete%s\n' "$BOLD" "$GREEN" "$RESET"
  (( ${#WRITTEN_ENV[@]} ))    && note "wrote ${#WRITTEN_ENV[@]} value(s) to $ENV_FILE: ${WRITTEN_ENV[*]}"
  (( ${#WRITTEN_SECRET[@]} )) && note "set ${#WRITTEN_SECRET[@]} GitHub secret(s): ${WRITTEN_SECRET[*]}"
  if (( ${#SKIPPED[@]} )); then
    printf '\n'; warn "still to do by hand:"
    for s in "${SKIPPED[@]}"; do note "  - $s"; done
  fi
  printf '\n'
}

TOTAL_STAGES=3

REPO=$(cd "$(dirname "$0")/../.." && pwd)
cd "$REPO"
mkdir -p ~/.config/cairn && chmod 700 ~/.config/cairn
ENV_FILE=~/.config/cairn/phase-0.env
touch "$ENV_FILE" && chmod 600 "$ENV_FILE"
GRANT_FILE=~/.config/cairn/executor-grant.json
EXECUTOR_URL=https://exec.gneiss.run
FROM_STAGE=${1:-1}
want() { (( $1 >= FROM_STAGE )) || { _STAGE_INDEX=$((_STAGE_INDEX + 1)); return 1; }; }
cairn() { node "$REPO/apps/cli/src/main.ts" "$@"; }

banner "Cairn: link Executor to the brain"

if want 1; then
  stage "Executor: consent to Cairn's grant"
  say "The brain reaches Executor through the scoped connection named Cairn and one"
  say "OAuth grant on it. Only a signed-in browser can give that grant."
  EXECUTOR_CONNECTION=$(_existing EXECUTOR_CONNECTION || true)
  if [[ -z "$EXECUTOR_CONNECTION" ]]; then
    EXECUTOR_ORG=$(_existing EXECUTOR_ORG || true)
    open_url "$EXECUTOR_URL/org/${EXECUTOR_ORG:-executor}/connect"
    step "Open the scoped connection ${BOLD}Cairn${RESET} and copy its MCP URL under Connect your agent."
    ask EXECUTOR_CONNECTION_URL "Paste the connection URL:"
    EXECUTOR_CONNECTION=$(sed -n 's/.*[?&]connection=\([A-Za-z0-9_-]*\).*/\1/p' <<<"$EXECUTOR_CONNECTION_URL")
    [[ -n "$EXECUTOR_CONNECTION" ]] || EXECUTOR_CONNECTION=$EXECUTOR_CONNECTION_URL
    write_env EXECUTOR_CONNECTION "$EXECUTOR_CONNECTION"
  fi
  say ""
  say "Executor sends your browser back to http://127.0.0.1:3777 on the Beelink. From"
  say "another machine, first open a tunnel in a second terminal and leave it running:"
  say "    ${BOLD}ssh -N -L 3777:127.0.0.1:3777 beelink${RESET}"
  step "Open the link printed below and sign in to Executor if it asks."
  step "Choose ${BOLD}Through your agent${RESET}, approve ${BOLD}Cairn${RESET}, and wait for the tool list here."
  pause "Press Enter to start"
  if [[ -f "$GRANT_FILE" ]] && confirm "An earlier grant file exists. Discard it and consent afresh?"; then
    rm -f "$GRANT_FILE"
  fi
  EXECUTOR_CONNECTION=$EXECUTOR_CONNECTION node ops/executor/grant.ts ||
    SKIPPED+=("stage 1: EXECUTOR_CONNECTION=$EXECUTOR_CONNECTION node ops/executor/grant.ts")
  pause
fi

if want 2; then
  stage "Brain: take the grant"
  say "The brain keeps the grant in its vault and renews it by itself. Only one holder"
  say "may renew a grant, so the file the consent wrote is removed once the brain has it."
  if [[ ! -f "$GRANT_FILE" ]]; then
    warn "No grant at $GRANT_FILE. Run stage 1 first: $0 1"
    SKIPPED+=("stage 2: hand the grant to the brain")
  else
    EXECUTOR_CONNECTION=$(_existing EXECUTOR_CONNECTION || true)
    {
      read -r CAIRN_EXECUTOR_ACCESS || true
      read -r CAIRN_EXECUTOR_REFRESH || true
      read -r GRANT_EXPIRES_AT || true
      read -r GRANT_CLIENT_ID || true
    } < <(node -e '
      const grant = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      console.log(grant.tokens?.access_token ?? "");
      console.log(grant.tokens?.refresh_token ?? "");
      console.log(Math.trunc(grant.tokensExpireAt ?? 0));
      console.log(grant.clientInformation?.client_id ?? "");
    ' "$GRANT_FILE")
    export CAIRN_EXECUTOR_ACCESS CAIRN_EXECUTOR_REFRESH
    LINK_ARGS=(--token-env CAIRN_EXECUTOR_ACCESS --client-id "$GRANT_CLIENT_ID" --connection "$EXECUTOR_CONNECTION")
    [[ -n "$CAIRN_EXECUTOR_REFRESH" ]] && LINK_ARGS+=(--refresh-token-env CAIRN_EXECUTOR_REFRESH)
    (( ${GRANT_EXPIRES_AT:-0} > 0 )) && LINK_ARGS+=(--expires-at "$GRANT_EXPIRES_AT")
    if [[ -z "$CAIRN_EXECUTOR_ACCESS" || -z "$GRANT_CLIENT_ID" ]]; then
      warn "The grant file holds no tokens. Run stage 1 again: $0 1"
      SKIPPED+=("stage 2: hand the grant to the brain")
    elif [[ -z "$CAIRN_EXECUTOR_REFRESH" ]]; then
      warn "The grant has no refresh token, so the brain could not renew it. Consent again: $0 1"
      SKIPPED+=("stage 2: hand the grant to the brain")
    else
      LINKED=$(cairn auth executor "$EXECUTOR_URL" "${LINK_ARGS[@]}") || LINKED="failed"
      say "$LINKED"
      if [[ "$LINKED" == "executor connected"* ]]; then
        rm -f "$GRANT_FILE"
        note "Removed $GRANT_FILE: the brain holds the grant now."
      else
        warn "The brain did not reach Executor with this grant, so the file stays."
        SKIPPED+=("stage 2: cairn auth executor $EXECUTOR_URL (see the line above)")
      fi
    fi
    unset CAIRN_EXECUTOR_ACCESS CAIRN_EXECUTOR_REFRESH
  fi
  pause
fi

if want 3; then
  stage "Executor: sign out, then check the renewal"
  say "Executor ties a grant's tokens to the browser session that approved it, and"
  say "refuses them when that session expires. Signing out detaches the grant, which"
  say "then lasts until it is revoked or idle for 30 days."
  open_url "$EXECUTOR_URL"
  step "In the browser that approved Cairn: avatar menu → ${BOLD}Sign out${RESET}."
  pause "Press Enter once you are signed out"
  say "Signing out revoked the access token the brain holds. A restart makes the brain"
  say "connect again, which has it renew the grant. A restart cuts off a running turn."
  if confirm "Restart the brain now and check Executor?"; then
    systemctl --user restart cairn.service
    for _ in $(seq 1 40); do
      curl -fsS --max-time 2 http://127.0.0.1:3774/health >/dev/null 2>&1 && break
      sleep 0.5
    done
    STATUS=$(cairn auth status | tail -n 1) || STATUS="failed"
    say "$STATUS"
    if [[ "$STATUS" == "executor connected"* ]]; then
      note "The brain renewed the grant after the sign-out."
    else
      warn "The brain could not renew the grant. Run this wizard again from stage 1."
      SKIPPED+=("stage 3: the brain's Executor status was: $STATUS")
    fi
  else
    SKIPPED+=("stage 3: systemctl --user restart cairn.service, then node apps/cli/src/main.ts auth status")
  fi
  pause
fi

finish
