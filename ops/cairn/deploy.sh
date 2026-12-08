#!/usr/bin/env bash
set -euo pipefail

main() {
	if [[ $# -gt 1 || ${1:-} == -* ]]; then
		echo "usage: deploy.sh [rev]" >&2
		exit 2
	fi

	local here repo live commit prev
	here=$(cd "$(dirname "$0")" && pwd)
	repo=$(git -C "$here" rev-parse --show-toplevel)
	live=${CAIRN_LIVE_WORKTREE:-$HOME/Developer/projects/cairn-live}
	[[ -d $live ]] || {
		echo "live worktree $live is missing; run ops/cairn/install.sh first" >&2
		exit 1
	}

	if [[ $# -eq 1 ]]; then
		commit=$(git -C "$repo" rev-parse --verify "$1^{commit}")
	else
		commit=$(snapshot "$repo")
	fi
	prev=$(git -C "$live" rev-parse HEAD)

	local started=$SECONDS
	echo "deploying $(git -C "$repo" log --format='%h %s' -1 "$commit")"

	if ship "$live" "$prev" "$commit"; then
		echo "deployed in $((SECONDS - started)) s"
		return 0
	fi

	echo "deploy failed; putting back $(git -C "$live" log --format='%h %s' -1 "$prev")" >&2
	if ship "$live" "$commit" "$prev"; then
		echo "the brain is back on the previous commit" >&2
	else
		echo "the previous commit did not come back either; see journalctl --user -u cairn" >&2
	fi
	exit 1
}

snapshot() {
	local repo=$1 index tree
	index=$(mktemp)
	cp "$(git -C "$repo" rev-parse --path-format=absolute --git-path index)" "$index"
	GIT_INDEX_FILE=$index git -C "$repo" add --all
	tree=$(GIT_INDEX_FILE=$index git -C "$repo" write-tree)
	rm -f "$index"

	if [[ $tree == "$(git -C "$repo" rev-parse 'HEAD^{tree}')" ]]; then
		git -C "$repo" rev-parse HEAD
	else
		git -C "$repo" commit-tree "$tree" -p HEAD \
			-m "Working tree of $(git -C "$repo" rev-parse --short HEAD), deployed uncommitted"
	fi
}

ship() {
	local live=$1 from=$2 to=$3

	git -C "$live" checkout --quiet --detach "$to" || return 1

	if [[ ! -d $live/node_modules ]] ||
		! git -C "$live" diff --quiet "$from" "$to" -- pnpm-lock.yaml pnpm-workspace.yaml package.json '*/package.json'; then
		(cd "$live" && pnpm install --frozen-lockfile) || return 1
	fi

	rm -rf "$live/apps/web/dist.next"
	(cd "$live" && pnpm --filter @cairn/web exec vite build --logLevel warn --outDir dist.next --emptyOutDir) || return 1
	if [[ -d $live/apps/web/dist ]]; then
		mv --exchange --no-target-directory "$live/apps/web/dist.next" "$live/apps/web/dist" || return 1
		rm -rf "$live/apps/web/dist.next"
	else
		mv --no-target-directory "$live/apps/web/dist.next" "$live/apps/web/dist" || return 1
	fi

	systemctl --user daemon-reload || return 1
	systemctl --user restart cairn.service || return 1
	local _
	for _ in $(seq 1 80); do
		if healthy; then
			return 0
		fi
		sleep 0.25
	done
	echo "the brain did not report ready within 20 s; see journalctl --user -u cairn" >&2
	return 1
}

healthy() {
	local base="http://127.0.0.1:${CAIRN_PORT:-3774}"
	curl -fsS --max-time 2 "$base/health" 2>/dev/null | grep -q '"ok":true' ||
		curl -fsS --max-time 2 "$base/_cairn/health" 2>/dev/null | grep -q '"ready":true'
}

main "$@"
