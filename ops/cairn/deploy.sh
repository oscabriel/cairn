#!/usr/bin/env bash
# deploy.sh [rev]: put code on the live brain. `pnpm ship` runs it.
#
#   ops/cairn/deploy.sh         this checkout as it stands, committed or not
#   ops/cairn/deploy.sh <rev>   that commit
#
# With no rev it deploys a snapshot of the working tree: every tracked and untracked file that
# .gitignore does not exclude, as a commit on no branch. The checkout, its index and its branch are
# not touched. It works from any worktree of this repository, since they share one object store.
#
# The brain runs from its own worktree, ~/Developer/projects/cairn-live (ops/cairn/install.sh makes
# it once), so editing this checkout never changes the running brain. A deploy checks the commit out
# there, installs dependencies only when a manifest or the lockfile changed, builds the web app,
# restarts cairn.service and waits up to 20 s for the brain's own `GET /_cairn/health` to say it is
# ready. If any step fails, the previous commit and its web build are put back and the brain
# restarted on them.
#
# There are no guards (2026-12-06, the user): a deploy does not wait for judges, tests or idle
# threads, and a restart cuts off any turn that is running. Nothing here prints a secret. No sudo.
set -euo pipefail

# Everything runs inside main, so bash has read the whole script before the checkout replaces it
# (this script may be the live worktree's own copy).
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

# A commit holding the working tree of <repo> as it stands: HEAD itself when nothing differs from
# it, else a new commit on no branch whose parent is HEAD. Built in a scratch index, so the real
# index is never written.
snapshot() { # <repo>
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

# Moves the live worktree from <from> to <to> and restarts the brain on it; fails if any step does.
ship() { # <live> <from> <to>
	local live=$1 from=$2 to=$3

	git -C "$live" checkout --quiet --detach "$to" || return 1

	if [[ ! -d $live/node_modules ]] ||
		! git -C "$live" diff --quiet "$from" "$to" -- pnpm-lock.yaml pnpm-workspace.yaml package.json '*/package.json'; then
		(cd "$live" && pnpm install --frozen-lockfile) || return 1
	fi

	# Built beside the served folder and swapped in with one rename: the brain reads dist per request,
	# so it serves the old build or the new, never half of one.
	rm -rf "$live/apps/web/dist.next"
	(cd "$live" && pnpm --filter @cairn/web exec vite build --logLevel warn --outDir dist.next --emptyOutDir) || return 1
	if [[ -d $live/apps/web/dist ]]; then
		mv --exchange --no-target-directory "$live/apps/web/dist.next" "$live/apps/web/dist" || return 1
		rm -rf "$live/apps/web/dist.next"
	else
		mv --no-target-directory "$live/apps/web/dist.next" "$live/apps/web/dist" || return 1
	fi

	# The unit file ships with the commit.
	systemctl --user daemon-reload || return 1
	systemctl --user restart cairn.service || return 1
	# Ready means boot finished and /ws takes sockets. The restart has already stopped the old
	# process, so an answer can only come from the new one.
	local _
	for _ in $(seq 1 80); do
		if curl -fsS --max-time 2 "http://127.0.0.1:${CAIRN_PORT:-3774}/_cairn/health" 2>/dev/null | grep -q '"ready":true'; then
			return 0
		fi
		sleep 0.25
	done
	echo "the brain did not report ready within 20 s; see journalctl --user -u cairn" >&2
	return 1
}

main "$@"
