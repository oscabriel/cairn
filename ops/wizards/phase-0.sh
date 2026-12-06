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

TOTAL_STAGES=11

REPO=$(cd "$(dirname "$0")/../.." && pwd)
cd "$REPO"
mkdir -p ~/.config/cairn && chmod 700 ~/.config/cairn
ENV_FILE=~/.config/cairn/phase-0.env
touch "$ENV_FILE" && chmod 600 "$ENV_FILE"
FROM_STAGE=${1:-1}
want() { (( $1 >= FROM_STAGE )) || { _STAGE_INDEX=$((_STAGE_INDEX + 1)); return 1; }; }
EXECUTOR_ORG=$(_existing EXECUTOR_ORG || true)

banner "Cairn phase 0: Executor and GitHub Actions"

if want 1; then
  stage "Executor: start it at https://exec.gneiss.run"
  say "Executor is declared in stacks/home.ts (ADR 0057). This step:"
  step "deploys that stack: the executor-v2 container on 127.0.0.1:4400, data in the executor-v2-data volume"
  step "backs up ~/caddy/conf/Caddyfile, adds the exec.gneiss.run route, validates and reloads Caddy"
  if confirm "Go ahead?"; then
    pnpm exec alchemy deploy --config stacks/home.ts --detect-drift --yes
    ./ops/executor/caddy-route.sh
  else
    SKIPPED+=("stage 1: run pnpm exec alchemy deploy --config stacks/home.ts --detect-drift --yes && ./ops/executor/caddy-route.sh")
  fi
  pause
fi

if want 2; then
  stage "Executor: become its owner"
  say "exec.gneiss.run is reachable only from your tailnet. The first person to finish"
  say "setup owns Executor, so do it now."
  step "Open https://exec.gneiss.run"
  step "Create the first administrator: your email and a new password (save it in your password manager)."
  step "Name the organization ${BOLD}Cairn${RESET}."
  note "Already done in an earlier run? Just press Enter."
  pause "Press Enter once the dashboard loaded"
fi

if want 3; then
  stage "Executor: sign in at its real address"
  open_url "https://exec.gneiss.run"
  step "Sign in with the owner account from stage 1 (on the MacBook or the phone)."
  step "Look at the address bar after sign-in: https://exec.gneiss.run/org/${BOLD}<slug>${RESET}/apps"
  ask EXECUTOR_ORG "Type just the slug (the part between /org/ and the next /):"
  EXECUTOR_ORG=${EXECUTOR_ORG%%/*}
  write_env EXECUTOR_ORG "$EXECUTOR_ORG"
  pause
fi

if want 4; then
  stage "Executor: a setup token for Claude"
  say "Claude imports your MCP servers and registers the stdio relay with a"
  say "short-lived token, so you don't have to click through each one. Cairn's own"
  say "agents never use this token; they get a scoped OAuth grant later."
  open_url "https://exec.gneiss.run/account/tokens"
  step "Avatar menu → Account settings → Tokens → Create token."
  step "Name: ${BOLD}cairn phase 0 setup${RESET}. Scope: your one organization only (named Cairn, slug ${BOLD}$EXECUTOR_ORG${RESET}). Expiry: 7 days."
  step "Copy the token. It is shown only once."
  ask_secret EXECUTOR_SETUP_TOKEN "Paste the token (hidden):"
  write_env EXECUTOR_SETUP_TOKEN "$EXECUTOR_SETUP_TOKEN"
  note "Stored in $ENV_FILE (mode 600). Revoke it at the end of phase 0."
  pause
fi

if want 5; then
  stage "Executor: connect GitHub"
  say "First make a fine-grained GitHub token, which is narrower than the OAuth sign-in."
  open_url "https://github.com/settings/personal-access-tokens/new"
  step "Name: ${BOLD}executor (beelink)${RESET}. Resource owner: you. Repository access: All repositories."
  step "Permissions: grant what you want agents to do (for example Contents, Issues,"
  say "    Pull requests and Actions: Read and write; Metadata: Read). Generate and copy it."
  open_url "https://exec.gneiss.run"
  step "In Executor: Add app → GitHub (the @executor.sh/github catalog app) → install."
  step "On the app's Accounts tab: Connect new account. The dialog opens on OAuth; switch"
  say "    the sign-in method to the token, paste it, and connect."
  note "In v1 (beta.23) the account's health check failed with a 403 because it sent no"
  note "User-Agent, but the account saved and its tools worked. Tell Claude if you see it."
  pause "Press Enter once GitHub shows as connected"
fi

if want 6; then
  stage "Alchemy: an admin profile that can mint CI tokens"
  say "GitHub Actions needs its own Cloudflare token. Alchemy mints it for you from"
  say "stacks/github.ts, but minting tokens needs a credential OAuth can't provide."
  say "This profile is root for your Cloudflare account: it's used only for that one stack."
  open_url "https://dash.cloudflare.com/profile/api-tokens"
  step "Under API Keys → Global API Key → View. Keep the page open."
  step "Next, Alchemy asks how to sign in to Cloudflare: choose ${BOLD}API Token or API Key${RESET},"
  say "    then the Global API Key, and paste the key and your Cloudflare email when asked."
  step "Then it adds GitHub: choose ${BOLD}GitHub CLI${RESET} (gh is already logged in)."
  pause "Press Enter to start Alchemy's prompts"
  pnpm exec alchemy profile create admin 2>/dev/null || note "profile admin already exists; editing it"
  pnpm exec alchemy profile edit --profile admin --add Cloudflare --add GitHub
  pause
fi

if want 7; then
  stage "Alchemy: write the CI secrets to oscabriel/cairn"
  say "This deploys stacks/github.ts under the admin profile. It mints a Cloudflare"
  say "token named cairn-ci (Workers Containers write, nothing else; ADR 0051) and"
  say "saves it, with your account id, as the CLOUDFLARE_API_TOKEN and"
  say "CLOUDFLARE_ACCOUNT_ID secrets on oscabriel/cairn."
  say "The token value never appears on screen. Alchemy shows its plan and asks first."
  if confirm "Deploy stacks/github.ts now?"; then
    trap 'pnpm exec alchemy profile delete admin --yes >/dev/null 2>&1 \
      && warn "deleted the admin Alchemy profile (Global API Key) on the way out" \
      || warn "the admin Alchemy profile may still hold the Global API Key: pnpm exec alchemy profile delete admin --yes"' EXIT
    pnpm exec alchemy deploy --config stacks/github.ts --profile admin
    gh secret list --repo oscabriel/cairn
    pnpm exec alchemy profile delete admin --yes
    trap - EXIT
  else
    SKIPPED+=("stage 7: pnpm exec alchemy deploy --config stacks/github.ts --profile admin, then pnpm exec alchemy profile delete admin --yes (it holds the Global API Key)")
  fi
  pause
fi

if want 8; then
  stage "Firewall: let Executor reach the stdio relay"
  say "The stdio MCP server (convex) runs behind the stdio relay on the docker bridge,"
  say "172.17.0.1:3776. ufw drops incoming traffic by default, so the Executor container"
  say "can't reach it until one rule allows that port from docker0 only. It needs sudo."
  step "Run this, or let the wizard run it:"
  say "    ${BOLD}sudo ufw allow in on docker0 to 172.17.0.1 port 3776 proto tcp comment 'Cairn stdio relay for Executor'${RESET}"
  if confirm "Run it now?"; then
    sudo ufw allow in on docker0 to 172.17.0.1 port 3776 proto tcp comment 'Cairn stdio relay for Executor'
  else
    SKIPPED+=("stage 8: sudo ufw allow in on docker0 to 172.17.0.1 port 3776 proto tcp")
  fi
  pause
fi

if want 9; then
  stage "Executor: Cairn's own scoped connection and grant"
  say "Cairn reaches Executor through one scoped connection and one OAuth grant that"
  say "nothing else uses. Cairn narrows it per project itself, so this is the only time."
  open_url "https://exec.gneiss.run/org/${EXECUTOR_ORG:-executor}/connect"
  step "Create a scoped connection (or New scoped connection). Name it ${BOLD}Cairn${RESET}."
  step "Turn on ${BOLD}GitHub${RESET} and ${BOLD}Convex${RESET}, each with All tools. Leave the"
  say "    ${BOLD}Executor${RESET} app off: it manages Executor itself, and Cairn's agents never get it."
  step "Save, then copy the connection's MCP URL under Connect your agent."
  ask EXECUTOR_CONNECTION_URL "Paste the connection URL:"
  EXECUTOR_CONNECTION=$(sed -n 's/.*[?&]connection=\([A-Za-z0-9_-]*\).*/\1/p' <<<"$EXECUTOR_CONNECTION_URL")
  [[ -n "$EXECUTOR_CONNECTION" ]] || EXECUTOR_CONNECTION=$EXECUTOR_CONNECTION_URL
  write_env EXECUTOR_CONNECTION "$EXECUTOR_CONNECTION"
  say ""
  say "Next, the consent. Executor sends your browser back to http://127.0.0.1:3777 on"
  say "the Beelink. On the MacBook, first open a tunnel in another terminal and leave it:"
  say "    ${BOLD}ssh -N -L 3777:127.0.0.1:3777 beelink${RESET}"
  step "Open the link printed below, approve Cairn, and wait for the tool list here."
  pause "Press Enter to start"
  EXECUTOR_CONNECTION=$EXECUTOR_CONNECTION node ops/executor/grant.ts ||
    SKIPPED+=("stage 9: EXECUTOR_CONNECTION=$EXECUTOR_CONNECTION node ops/executor/grant.ts")
  pause
fi

if want 10; then _STAGE_INDEX=$((_STAGE_INDEX + 1)); fi

if want 11; then
  stage "End of phase 0: revoke the setup token"
  say "Claude's 7-day Executor setup token (stage 4) is no longer needed: Cairn reaches"
  say "Executor through its own scoped grant (stage 9). A token can't revoke itself, and"
  say "Executor's key management takes only a signed-in browser, so this one is yours."
  open_url "https://exec.gneiss.run/account/tokens"
  step "Avatar menu → Account settings → Tokens. Delete ${BOLD}cairn phase 0 setup${RESET}."
  pause "Press Enter once it's deleted"
  EXECUTOR_SETUP_TOKEN=$(_existing EXECUTOR_SETUP_TOKEN || true)
  EXECUTOR_ORG=$(_existing EXECUTOR_ORG || true)
  if [[ -n "$EXECUTOR_SETUP_TOKEN" && -z "$EXECUTOR_ORG" ]]; then
    warn "EXECUTOR_ORG is not in $ENV_FILE, so the token's revocation cannot be checked."
    SKIPPED+=("stage 11: check the Executor setup token is revoked (set EXECUTOR_ORG in $ENV_FILE, then ops/wizards/phase-0.sh 11)")
  elif [[ -n "$EXECUTOR_SETUP_TOKEN" ]]; then
    header=$(umask 077 && mktemp)
    printf 'Authorization: Bearer %s\n' "$EXECUTOR_SETUP_TOKEN" >"$header"
    code=$(curl -s -o /dev/null -w '%{http_code}' -H @"$header" "http://127.0.0.1:4400/api/organizations/$EXECUTOR_ORG/apps")
    rm -f "$header"
    if [[ $code == 401 || $code == 403 ]]; then
      tmp=$(mktemp) && grep -v '^EXECUTOR_SETUP_TOKEN=' "$ENV_FILE" >"$tmp" && mv "$tmp" "$ENV_FILE" && chmod 600 "$ENV_FILE"
      printf '  %s✓ revoked%s Executor answers %s, and the token is gone from %s\n' "$GREEN" "$RESET" "$code" "$ENV_FILE"
    else
      warn "Executor still accepts the token (HTTP $code on organization $EXECUTOR_ORG). Check the Tokens page and run stage 11 again."
      SKIPPED+=("stage 11: revoke the Executor setup token (ops/wizards/phase-0.sh 11)")
    fi
  else
    note "No setup token in $ENV_FILE: nothing left to check."
  fi
  pause
fi

finish
say "Tell Claude the wizard is done."
printf '\n'
