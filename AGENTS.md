# Cairn

One person's agent harness control plane: a web app whose brain (pi-durable) runs on the Beelink and whose arms reach out to Cloudflare. The brief, requirements, targets and build order live in `~/Developer/agent-artifacts/cairn/v2/KICKOFF.md`; frozen research sits beside it in `research/`. Read the kickoff before starting a phase, and the research report for an area before designing in it.

`docs/phase-1/` and `docs/phase-2/`, the plans, wave logs and area notes of the finished phases, were removed on 2026-12-06 (ADR 0059). Where this file, an ADR or a comment cites one, read it from history: `git show 1d510f0:docs/phase-2/plan.md`.

## Where the kickoff was amended

The kickoff is the brief, not the current state. Where a line below disagrees with it, this table wins.

| The kickoff says | Now | Where |
| --- | --- | --- |
| t3code pinned at `7e289ae1` | `fe27e8e3`, the installed nightly | ADR 0015 |
| The Parity target: match t3code at 1440 and 390 px | Retired at the cutover; the behaviour judges and frozen look rounds that replaced it were removed with `judges/` | ADR 0040, ADR 0059 |
| t3code's inbox sidebar, copied exactly | A project rail, and one project thread per project | ADR 0026 (amendment), ADR 0040 |
| Role aliases (`@worker`, `@judge`) | Removed: a child names its model or runs on its parent's | ADR 0043 |
| The Composer target on iOS-width WebKit; `playwright` among the MCP servers | WebKit by hand on the iPhone; no Playwright anywhere; the Chromium judges were removed with `judges/` | ADR 0044, ADR 0059 |
| Typed results on three providers, Codex the third | Two: the bridge and OpenCode Go; the Codex login is shelved | `docs/phase-2/plan.md` decisions (the user, 2026-10-29); ADR 0037 still names Codex |
| Artifacts and portals through porch | Shelved with porch (2026-10-29); stone portals get a fixed Caddy handle | `docs/phase-2/plan.md` decisions (the user, 2026-10-29); ADR 0038 still describes porch; `docs/phase-3/plan.md` decision 6 |
| Effect 4.0.5 | The catalog's pin | `pnpm-workspace.yaml` |
| Alchemy beta.83, `alchemy/Cloudflare`, one stack | The catalog's pin, `@alchemy.run/*` imports, and a second stack for CI's credentials | ADR 0006 (amended), ADR 0051 |
| pi-durable behind one Effect boundary service | A folder boundary the lint enforces | Coding standard S42 |
| Executor as a systemd user unit running `docker run` | Declared in an Alchemy Docker stack, `stacks/home.ts` | ADR 0057 |
| Bases keyed by base commit | Reused across commits (proposed) | `docs/phase-3/plan.md` section 1 |
| Frontend: Foldkit | `effect/ui`, inside `effect` from 4.2.0 | ADR 0058 |
| Each target has an outside judge that decides when a step is done | `pnpm check` is the only gate; `judges/` is deleted and nothing gates a deploy | ADR 0059 |

## Words

`GLOSSARY.md` is the single source of truth for Cairn's vocabulary (thread, stone, arms, brain, workflow, portal...). Use its terms in code, UI and prose. When a new term settles or an old one shifts, update the glossary in the same change.

## The gate

`pnpm check` (format, type-aware lint, typecheck, test) is the only gate, and warnings fail it. It prints one line on success and the failing step's full output otherwise; `VERBOSE=1 pnpm check` streams every step. Nothing runs it for you: there is no pre-push hook and no deploy gate (ADR 0059). Run it before calling work done.

`pnpm ship` (`ops/cairn/deploy.sh`) puts this checkout on the live brain as it stands, committed or not; `ops/cairn/deploy.sh <rev>` deploys a commit. It rolls back if the brain does not come up. A restart cuts off a running turn.

There is no `judges/` directory any more (ADR 0059): the hand-run judges, their registry and their records were deleted on 2026-12-06. Check a change with `pnpm check`, and UI in a real browser. Do not add a test that polices source layout, cost ratios or goldens.

## Before using an API

- Read `node_modules/effect/AGENTS.md` before writing Effect code, then the installed source for the module you use. Effect 4 differs from what you remember.
- Read installed `node_modules` source for alchemy and the `@earendil-works/*` (pi) packages before using their APIs. For pi-durable, read section 12 ("API footguns") of its spec before writing harness code: `git -C ~/Developer/clones/github.com/earendil-works/pi show origin/main:packages/durable/docs/spec.md` (the npm package ships no `docs/`).
- Alchemy is at the catalog's pin: the stack API from `alchemy`, providers from `@alchemy.run/cloudflare` and `@alchemy.run/github` (coding standard S50). Trust the installed source where the docs at main.alchemy.run differ.
- pi-durable 1.5 does not resend a model request that a kill cut off; it counts as a failed attempt.

## Code

- `docs/coding-standards.md` is the standard. Effect's own conventions win every conflict (ADR 0004).
- Code drawn from another repo is a port of intent: rewrite it to our standards, and start the file with a header naming the source repo, path and commit, plus the MIT notice when the source is MIT. t3code is pinned at `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92`, the commit of the `t3code-nightly-bin` build installed on the Beelink, which ports cite (ADR 0015); pixel parity was retired at the cutover (ADR 0040). Its sparse clone lives at `~/Developer/clones/github.com/pingdotgg/t3code`; missing paths come from `git show fe27e8e3:<path>`.
- Versions that move together are pinned once, in the `pnpm-workspace.yaml` catalog: `effect` with every `@effect/*` package; oxlint, oxlint-tsgolint, `@oxlint/plugins`, TypeScript and `@effect/tsgo`; the `@earendil-works/*` packages; the Agent SDK with its bundled `claude`.
- A test's time limit is `testLimit(...)` from `apps/server/src/EventuallyTestKit.ts`, never a raw number (lint: `no-raw-test-limit`).
- Decisions that are hard to reverse get a short ADR in `docs/decisions/`. Gated decisions stay `status: proposed` until their gate passes.

## Spikes

`spikes/` was removed on 2026-12-06 (ADR 0059). Where an ADR or a comment cites a spike, its code and its `NOTES.md` of measured numbers are in git history: `git show 62377fa:spikes/<n>-<name>/NOTES.md`. Its untracked run logs and `.env` files moved to `~/cairn-spikes/`. Read those notes, and v1's in `~/Developer/projects/cairn-v1/spikes/*/NOTES.md`, before re-measuring anything.

## The user's machine

- `~/.pi/agent` and `~/Developer/clones` are read-only. Read the pi clone with `git show origin/main:<path>`, because its working tree is stale.
- Never print values from `auth.json`, `mcp-auth.json`, `~/.alchemy`, `~/.codex` or Executor's data volume. Check a credential's kind by its prefix only.
- Docker is for Executor only (ADR 0005). Caddy runs in Docker at `~/caddy`; back up `~/caddy/conf/Caddyfile` before editing it. There is no sudo.
- Thread stores live on the NVMe under `/home`, never the NAS.
- Loopback ports: t3code nightly holds 3773 (`t3.gneiss.run`) and Executor holds 4400. Cairn uses 3774 to 3776, and `ops/executor/grant.ts` waits for its OAuth callback on 3777.
- Steps only the user can do (logins, browser consent) go into one `wizard` script per phase.

## Writing for the user

Plans and pages for the user go under `~/Developer/agent-artifacts/cairn/`, served at `https://plans.gneiss.run/cairn/`. Reports are HTML pages, not Markdown. Docs and pages use sentence-case headings and no em dashes.
