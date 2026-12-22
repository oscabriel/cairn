# Cairn

One person's agent harness, built on [Pi Roam](https://earendil.com/posts/pi-roam/). Roam runs the server, the sessions and the page. Cairn is a set of six plugins for it, plus how this machine runs them.

This branch replaces the Cairn on `main`, which had its own server, web app and CLI. It shares no data with it: threads there stay there, and both can run at once.

## What Cairn adds

| Plugin | What it does |
| --- | --- |
| [`plugins/claude`](plugins/claude/README.md) | Claude models through the `claude` program and the plan it is signed in to |
| [`plugins/permissions`](plugins/permissions/README.md) | Four modes for what agents do alone and what waits for your yes |
| [`plugins/budgets`](plugins/budgets/README.md) | Dollar and token limits per session, with a question at the limit |
| [`plugins/goals`](plugins/goals/README.md) | A goal you accept, with criteria the agent cannot call met |
| [`plugins/schedules`](plugins/schedules/README.md) | Prompts sent at a time, at an interval or once |
| [`plugins/push`](plugins/push/README.md) | Notifications on your phone when a session needs you or ends |

Everything else is Roam's: sessions and subagents, projects, files, diffs, terminals, search, attachments, secrets, sharing, other model providers, MCP servers and other computers over SSH.

## Running it

Node 26.15.1 or later, pnpm (the version in `package.json`) and `jq`.

```sh
pnpm install
pnpm roam            # starts the server on 127.0.0.1:8799 and prints a sign-in link
pnpm roam status     # or stop, restart, plugin list; --help has the rest
pnpm check           # the gate: format, lint, types, plugin check and tests
```

`pnpm roam` runs `pi-roam` on a Pi named `cairn`, whose settings are in `~/.config/pi/server/cairn/`. It writes `pi.json` (this checkout's `plugins/` and the port) and `mcp.json` (Executor) only when they are missing, so change them there. `CAIRN_PORT` picks another port for the first run, and `CAIRN_PI` another name. After an edit to a plugin, `pnpm roam apply` loads it into the running server.

Then, in the page:

1. Add Claude under Settings, Model providers. It needs `claude auth login` on this computer.
2. Sign in to Executor under MCP servers, if you use it.
3. Turn on Notifications in Your settings, on each device.

A phone needs an HTTPS address, for notifications and to reach the server at all. Put the server behind a proxy with a certificate and add its host name under Public address in Settings, or Roam refuses the request.

## What to know first

- A new Pi starts at Full access. Change the mode under Permissions before you give agents work you would not run yourself.
- Permission modes are a check on agents, not a sandbox.
- Roam has its own Anthropic provider, which signs in to a Claude plan directly. Cairn's rule is to reach a plan only through the `claude` program. A Pi's own settings cannot forbid a provider. Only the computer's policy in `/etc/pi/pi.json` can, so on this branch the rule is a habit and not a lock.

## Where to read

- `AGENTS.md`: the rules every change follows.
- `GLOSSARY.md`: Cairn's words.
- `docs/coding-standards.md`: the standard.
- `ops/executor/NOTES.md`: running and upgrading Executor.
- `node_modules/@earendil-works/pi-roam/docs/`: Roam's own documentation, `plugins.md` first.
