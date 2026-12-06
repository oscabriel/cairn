#!/usr/bin/env bash
set -euo pipefail

main() {
	local check=0
	case ${1:-} in
	--check) check=1 ;;
	"") ;;
	*)
		echo "usage: install.sh [--check]" >&2
		exit 2
		;;
	esac

	local here repo
	here=$(cd "$(dirname "$0")" && pwd)
	repo=$(git -C "$here" rev-parse --show-toplevel)
	local live=$HOME/Developer/projects/cairn-live
	local config_dir=$HOME/.config/cairn
	local config=$config_dir/cairn.json
	local unit_link=$HOME/.config/systemd/user/cairn.service
	local dirs=("$config_dir" "$HOME/.local/share/cairn" "$HOME/.local/state/cairn" "$HOME/.cache/cairn/node")
	say() { if [[ $check -eq 1 ]]; then echo "would: $*"; else echo "$*"; fi; }

	local dir
	for dir in "${dirs[@]}"; do
		if [[ -d $dir ]]; then
			echo "ok: $dir exists"
		else
			say "create $dir (0700)"
			[[ $check -eq 1 ]] || install -d -m 0700 "$dir"
		fi
	done

	if [[ -f $config ]]; then
		echo "ok: $config exists, owner $(owner_of "$config")"
	else
		local owner
		owner=$(own_login)
		say "write $config with owner $owner, host code.gneiss.run"
		if [[ $check -eq 0 ]]; then
			(
				umask 077
				printf '{\n  "owner": "%s",\n  "host": "code.gneiss.run",\n  "origin": "https://code.gneiss.run"\n}\n' "$owner" >"$config"
			)
		fi
	fi

	if [[ -d $live ]]; then
		echo "ok: live worktree $live at $(git -C "$live" log --oneline -1)"
	else
		say "add the live worktree $live detached at $(git -C "$repo" log --oneline -1)"
		[[ $check -eq 1 ]] || git -C "$repo" worktree add --detach "$live" HEAD >/dev/null
	fi

	local unit_file=$live/ops/cairn/cairn.service
	[[ -f $unit_file ]] || unit_file=$here/cairn.service
	systemd-analyze --user verify "$unit_file"
	echo "ok: systemd-analyze --user verify $unit_file"

	if [[ $(readlink "$unit_link" 2>/dev/null || true) == "$live/ops/cairn/cairn.service" ]]; then
		echo "ok: $unit_link links the live worktree's unit"
	else
		say "link $unit_link -> $live/ops/cairn/cairn.service"
		if [[ $check -eq 0 ]]; then
			mkdir -p "$(dirname "$unit_link")"
			ln -sfn "$live/ops/cairn/cairn.service" "$unit_link"
			systemctl --user daemon-reload
		fi
	fi

	if systemctl --user is-enabled --quiet cairn.service 2>/dev/null; then
		echo "ok: cairn.service is enabled"
	else
		say "enable cairn.service (not started; ops/cairn/deploy.sh starts it)"
		[[ $check -eq 1 ]] || systemctl --user enable cairn.service >/dev/null
	fi

	local env_file=$config_dir/brain.env login_path
	login_path=$("${SHELL:-/bin/bash}" -lc 'printf %s "$PATH"' | awk -v RS=: -v ORS=: 'NF && !seen[$0]++' | sed 's/:$//')
	if [[ -f $env_file ]] && grep -qxF "PATH=$login_path" "$env_file"; then
		echo "ok: $env_file holds the login PATH"
	else
		say "write the login PATH ($(tr ':' '\n' <<<"$login_path" | wc -l) directories) to $env_file"
		if [[ $check -eq 0 ]]; then
			(
				umask 077
				{ [[ -f $env_file ]] && grep -v '^PATH=' "$env_file" || true; } >"$env_file.new"
				printf 'PATH=%s\n' "$login_path" >>"$env_file.new"
				mv "$env_file.new" "$env_file"
			)
		fi
	fi

	[[ $check -eq 1 ]] && echo "check done; nothing changed" || echo "installed; next: ops/cairn/caddy-route.sh, then ops/cairn/deploy.sh"
}

own_login() {
	local ip
	ip=$(tailscale ip -4 | head -1)
	tailscale whois --json "$ip" | node --input-type=module -e '
		let text = "";
		for await (const chunk of process.stdin) text += chunk;
		const whois = JSON.parse(text);
		const tags = whois.Node?.Tags ?? [];
		const login = whois.UserProfile?.LoginName ?? "";
		if (tags.length > 0 || login === "" || login.includes("@") === false) {
			console.error(`own node is tagged or has no login (tags ${tags.length})`);
			process.exit(1);
		}
		console.log(login);
	'
}

owner_of() {
	node --input-type=module -e '
		import { readFileSync } from "node:fs";
		console.log(JSON.parse(readFileSync(process.argv[1], "utf-8")).owner ?? "(none)");
	' "$1"
}

main "$@"
