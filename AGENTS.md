# Cairn

One person's agent harness control plane: a web app whose brain (pi-durable) runs on the Beelink and whose arms reach out to Cloudflare. The brief, requirements, targets and build order live in `~/Developer/agent-artifacts/cairn/v2/KICKOFF.md`; frozen research sits beside it in `research/`. Read the kickoff before starting a phase, and the research report for an area before designing in it.

## Where the kickoff was amended

The kickoff is the brief, not the current state. Where a line below disagrees with it, this table wins.

| The kickoff says | Now |
| --- | --- |
| t3code pinned at `7e289ae1` | `fe27e8e3`, the installed nightly |
| The Parity target: match t3code at 1440 and 390 px | Retired at the cutover; nothing replaced it |
| t3code's inbox sidebar, copied exactly | A project rail, and one project thread per project; the inbox shelf (settle, snooze, pin) was fenced at the cutover, then removed; its `threads` columns, the fields in stored rows and the stored `autoSettleDays` setting stay, unused |
| Role aliases (`@worker`, `@judge`) | Removed: a child names its model or runs on its parent's |
| The Composer target on iOS-width WebKit; `playwright` among the MCP servers | WebKit by hand on the iPhone; no Playwright anywhere |
| Typed results on three providers, Codex the third | Two: the bridge and OpenCode Go; the Codex login was shelved (the user, 2026-10-29), then removed; its `oauth_credentials` table and `model_health.reset_at` stay, unused |
| Artifacts and portals through porch | Shelved with porch (the user, 2026-10-29), then removed; their tables stay, unused |
| Effect 4.0.5 | The catalog's pin, in `pnpm-workspace.yaml` |
| Alchemy beta.83, `alchemy/Cloudflare`, one stack | The catalog's pin, `@alchemy.run/*` imports, and two stacks under `stacks/` with no root stack |
| pi-durable behind one Effect boundary service | A folder boundary the lint enforces (coding standard S42) |
| Executor as a systemd user unit running `docker run` | Declared in an Alchemy Docker stack, `stacks/home.ts` |
| Frontend: Foldkit | `effect/ui`, inside `effect` from 4.2.0 |
| Each target has an outside judge that decides when a step is done | `pnpm check` is the only gate, and nothing gates a deploy |

## Words

`GLOSSARY.md` is the single source of truth for Cairn's vocabulary (thread, stone, arms, brain, workflow, subagent...). Use its terms in code, UI and prose. When a new term settles or an old one shifts, update the glossary in the same change.

## The gate

`pnpm check` (format, type-aware lint, typecheck, test) is the only gate, and warnings fail it. It prints one line on success and the failing step's full output otherwise; `VERBOSE=1 pnpm check` streams every step. Nothing runs it for you: there is no git hook and no deploy gate. Run it before calling work done.

`pnpm ship` (`ops/cairn/deploy.sh`) puts this checkout on the live brain as it stands, committed or not; `ops/cairn/deploy.sh <rev>` deploys a commit. It rolls back if the brain does not come up. A restart cuts off a running turn.

Check a change with `pnpm check`, and UI in a real browser. Do not add a test that polices source layout, cost ratios or goldens.

## Before using an API

- Read `node_modules/effect/AGENTS.md` before writing Effect code, then the installed source for the module you use. Effect 4 differs from what you remember.
- Read installed `node_modules` source for alchemy and the `@earendil-works/*` (pi) packages before using their APIs. For pi-durable, read section 12 ("API footguns") of its spec before writing harness code: `git -C ~/Developer/clones/github.com/earendil-works/pi show origin/main:packages/durable/docs/spec.md` (the npm package ships no `docs/`).
- Alchemy is at the catalog's pin: the stack API from `alchemy`, providers from `@alchemy.run/cloudflare` and `@alchemy.run/github` (coding standard S50). Trust the installed source where the docs at main.alchemy.run differ.
- pi-durable 1.5 does not resend a model request that a kill cut off; it counts as a failed attempt.

## Code

- `docs/coding-standards.md` is the standard. Effect's own conventions win every conflict.
- Code drawn from another repo is a port of intent: rewrite it to our standards, and record it in `THIRD_PARTY_NOTICES.md` at the repo root: the source repo, path and commit, plus the MIT notice when the source is MIT. t3code is pinned at `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92`, the commit of the `t3code-nightly-bin` build installed on the Beelink, which ports cite. Its sparse clone lives at `~/Developer/clones/github.com/pingdotgg/t3code`; missing paths come from `git show fe27e8e3:<path>`.
- Code carries no comments, and none are to be added (coding standard S69). Only lint disables without a reason, shebangs and the like remain; meaning lives in names, types and tests.
- Versions that move together are pinned once, in the `pnpm-workspace.yaml` catalog: `effect` with every `@effect/*` package; oxlint, oxlint-tsgolint, `@oxlint/plugins`, TypeScript and `@effect/tsgo`; the `@earendil-works/*` packages; the Agent SDK with its bundled `claude`.
- A test's time limit is `testLimit(...)` from `apps/server/src/EventuallyTestKit.ts`, never a raw number (lint: `no-raw-test-limit`).

## What was removed

On 2026-12-06 the user cut what nothing ran, and Cairn keeps no ADRs, phase plans, spikes or judges. The docs that stayed still cite them by number or path ("ADR 0043", "spike 13", `docs/phase-2/plan.md`). When a citation matters, read it from history:

| What | Last commit that holds it |
| --- | --- |
| `docs/decisions/` (ADRs 0001 to 0059) and `docs/phase-3/` (the plan and notes for stones) | `18d8a33` |
| `docs/phase-1/`, `docs/phase-2/` | `1d510f0` |
| `spikes/<n>-<name>/`, each with a `NOTES.md` of measured numbers | `62377fa` |
| `judges/` | `5d3ea48` |
| Porch reach (`apps/server/src/reach/`, `packages/protocol/src/Reach.ts`), the Codex login and usage probe (`apps/server/src/models/CodexLogin.ts`, `CodexAccess.ts`, `OAuthStore.ts`, `apps/server/src/usage/CodexUsage.ts`, `CodexSignals.ts`), the shelf (`apps/server/src/shell/Settlement.ts`, `packages/client-logic/src/ThreadSettled.ts`, `ThreadSort.ts`), `apps/server/src/brain/conformance/Mutations.ts`, and the porch edits in `ops/wizards/reach-edits.ts` (now `caddy-edits.ts`) | `c43314d` |

`git ls-tree --name-only 18d8a33 docs/decisions/` lists the ADRs, and `git show 18d8a33:<path>` prints one. Spike 11's `.env` and `.alchemy` folder are kept in `~/cairn-spikes/11-bases/`, because its Cloudflare stack `CairnS11` may still be deployed and they are what destroys it; the other spikes' untracked files were deleted. v1's spike notes are in `~/Developer/projects/cairn-v1/spikes/*/NOTES.md`. Read a spike's notes before measuring the same thing again.

## The user's machine

- `~/.pi/agent` and `~/Developer/clones` are read-only. Read the pi clone with `git show origin/main:<path>`, because its working tree is stale.
- Never print values from `auth.json`, `mcp-auth.json`, `~/.alchemy`, `~/.codex` or Executor's data volume. Check a credential's kind by its prefix only.
- Docker is for Executor only. Caddy runs in Docker at `~/caddy`; back up `~/caddy/conf/Caddyfile` before editing it. There is no sudo.
- Thread stores live on the NVMe under `/home`, never the NAS.
- Loopback ports: t3code nightly holds 3773 (`t3.gneiss.run`) and Executor holds 4400. Cairn uses 3774 to 3776, and `ops/executor/grant.ts` waits for its OAuth callback on 3777.
- Steps only the user can do (logins, browser consent) go into a `wizard` script under `ops/wizards/`.

## Writing for the user

Plans and pages for the user go under `~/Developer/agent-artifacts/cairn/`, served at `https://plans.gneiss.run/cairn/`. Reports are HTML pages, not Markdown. Docs and pages use sentence-case headings and no em dashes.
