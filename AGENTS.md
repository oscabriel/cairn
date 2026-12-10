# Cairn

One person's agent harness control plane: a web app and a CLI whose brain (pi-durable, with its state in an Alchemy Domain) runs on the Beelink.

## The shape today

- The brain (`apps/server`) is an event-sourced domain. Its aggregates, views, sagas and policies are in `packages/domain`, stored by `packages/domain-sqlite` in `domain.sqlite` and `workflows.sqlite`. pi-durable runs every conversation inside `packages/harness` and keeps its own `brain.sqlite`. The bridge (`packages/bridge`) is the one provider built on the Agent SDK.
- The clients are the web app (`apps/web`, built on `effect/ui`, inside `effect` from 4.2.0) and the `cairn` CLI (`apps/cli`, run as `node apps/cli/src/main.ts`). The web app's sidebar is a project rail, with one project thread per project.
- The live brain runs in token auth mode behind Caddy's plain reverse proxy at `code.gneiss.run`. A device pairs once and holds its own token. The first pairing code comes only from the Beelink itself, over loopback (`cairn pair --uri`).
- Its settings are the `CAIRN_*` variables in `~/.config/cairn/brain.env`, and its data directory is `~/.local/share/cairn`. The cutover on 2026-12-07 started it from empty stores, so no data or schema of the earlier server remains.
- Every thread's arms are the Beelink host.
- Two providers are connected on the live brain: the bridge and OpenCode Go. The bridge needs no key.
- A project thread delegates project work to subagents it spawns itself with `subagent_spawn`, with no Go, and reports their settlements to the user. The brain bounds a spawn: the parent's run is working, one level of nesting, a free live slot, and a permission mode no wider than the parent's.
- A child names its model or runs on its parent's, and a top-level thread that names none starts on the last used model. There are no role aliases.
- The brain reaches Executor through one scoped connection and one OAuth grant in its vault, which it renews by itself.
- WebKit is checked by hand on the iPhone. There is no Playwright anywhere.

## Words

`GLOSSARY.md` is the single source of truth for Cairn's vocabulary (thread, arms, brain, workflow, subagent...). Use its terms in code, UI and prose. When a new term settles or an old one shifts, update the glossary in the same change.

## The gate

`pnpm check` (format, type-aware lint, typecheck, test) is the only gate, and warnings fail it. It prints one line on success and the failing step's full output otherwise; `VERBOSE=1 pnpm check` streams every step. Nothing runs it for you: there is no git hook and no deploy gate. Run it before calling work done.

`pnpm ship` (`ops/cairn/deploy.sh`) puts this checkout on the live brain as it stands, committed or not; `ops/cairn/deploy.sh <rev>` deploys a commit. It builds the web app, restarts the brain and waits for `/health`, and it rolls back if the brain does not come up. A restart cuts off a running turn.

Check a change with `pnpm check`, and UI in a real browser. Do not add a test that polices source layout, cost ratios or goldens.

## Before using an API

- Read `node_modules/effect/AGENTS.md` before writing Effect code, then the installed source for the module you use. Effect 4 differs from what you remember.
- Read installed `node_modules` source for alchemy and the `@earendil-works/*` (pi) packages before using their APIs. For pi-durable, read section 12 ("API footguns") of its spec before writing harness code: `git -C ~/Developer/clones/github.com/earendil-works/pi show origin/main:packages/durable/docs/spec.md` (the npm package ships no `docs/`).
- Alchemy is at the catalog's pin: the stack API from `alchemy`, providers from `@alchemy.run/cloudflare` and `@alchemy.run/docker` (coding standard S50). Trust the installed source where the docs at main.alchemy.run differ.
- pi-durable 1.5 does not resend a model request that a kill cut off; it counts as a failed attempt.

## Code

- `docs/coding-standards.md` is the standard. Effect's own conventions win every conflict.
- Code drawn from another repo is a port of intent: rewrite it to our standards. t3code is pinned at `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92`, the commit of the `t3code-nightly-bin` build installed on the Beelink, which ports cite. Its sparse clone lives at `~/Developer/clones/github.com/pingdotgg/t3code`; missing paths come from `git show fe27e8e3:<path>`.
- Code carries no comments, and none are to be added (coding standard S69). Only lint disables without a reason, shebangs and the like remain; meaning lives in names, types and tests.
- Versions that move together are pinned once, in the `pnpm-workspace.yaml` catalog: `effect` with every `@effect/*` package; oxlint, oxlint-tsgolint, `@oxlint/plugins`, TypeScript and `@effect/tsgo`; the `@earendil-works/*` packages; `alchemy` with every `@alchemy.run/*` package; the Agent SDK with its bundled `claude`.
- A test's time limit is `testLimit(...)` from the package's `test/TestKit.ts`, never a raw number (lint: `no-raw-test-limit`).

## What was removed

On 2026-12-06 the user cut what nothing ran, and Cairn keeps no ADRs, phase plans, spikes or judges. The docs that stayed still cite them by number or path ("ADR 0043", "spike 13", `docs/phase-2/plan.md`). When a citation matters, read it from history:

| What | Last commit that holds it |
| --- | --- |
| `docs/decisions/` (ADRs 0001 to 0059) and `docs/phase-3/` (the plan and notes for stones) | `503898d` |
| `docs/phase-1/`, `docs/phase-2/` | `b670af9` |
| `spikes/<n>-<name>/`, each with a `NOTES.md` of measured numbers | `eba2250` |
| `judges/` | `ae256ee` |
| Porch reach (`apps/server/src/reach/`, `packages/protocol/src/Reach.ts`), the Codex login and usage probe (`apps/server/src/models/CodexLogin.ts`, `CodexAccess.ts`, `OAuthStore.ts`, `apps/server/src/usage/CodexUsage.ts`, `CodexSignals.ts`), the shelf (`apps/server/src/shell/Settlement.ts`, `packages/client-logic/src/ThreadSettled.ts`, `ThreadSort.ts`), `apps/server/src/brain/conformance/Mutations.ts`, and the porch edits in `ops/wizards/reach-edits.ts` | `cd3cb2c` |
| The stone image (`images/stone/`), its workflow (`.github/workflows/stone-image.yml`), `stacks/github.ts`, `ops/wizards/phase-3.sh` and `ops/wizards/caddy-edits.ts` | `ee0c34b` |
| The server before the Alchemy Domain re-architecture: the shell database, the owner check behind Caddy's `forward_auth`, and the schema that removed features had left behind | `659561d` |

`git ls-tree --name-only 503898d docs/decisions/` lists the ADRs, and `git show 503898d:<path>` prints one. v1's spike notes are in `~/Developer/projects/cairn-v1/spikes/*/NOTES.md`. Read a spike's notes before measuring the same thing again.

## The user's machine

- `~/.pi/agent` and `~/Developer/clones` are read-only. Read the pi clone with `git show origin/main:<path>`, because its working tree is stale.
- Never print values from `auth.json`, `mcp-auth.json`, `~/.alchemy`, `~/.codex`, `~/.config/cairn`, the brain's vault or Executor's data volume. Check a credential's kind by its prefix only.
- Docker is for Executor only. Caddy runs in Docker at `~/caddy`; back up `~/caddy/conf/Caddyfile` before editing it. There is no sudo.
- Thread stores live on the NVMe under `/home`, never the NAS.
- Loopback ports: t3code nightly holds 3773 (`t3.gneiss.run`) and Executor holds 4400. Cairn uses 3774 to 3776, and `ops/executor/grant.ts` waits for its OAuth callback on 3777.
- Steps only the user can do (logins, browser consent) go into a `wizard` script under `ops/wizards/`. `ops/wizards/executor-link.sh` gives the brain its Executor grant.

## Writing for the user

Plans and pages for the user go under `~/Developer/agent-artifacts/cairn/`, served at `https://plans.gneiss.run/cairn/`. Reports are HTML pages, not Markdown. Docs and pages use sentence-case headings and no em dashes.
