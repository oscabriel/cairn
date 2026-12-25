# Cairn on Pi Roam

Cairn is a set of Pi Roam plugins. The Cairn it replaced is on the `v1` branch and still runs on the Beelink. Never deploy from `main`: `pnpm ship` and `ops/cairn/` exist only on `v1`.

Run `pnpm check` once, when the work is done. Warnings fail it. One check runs at a time on this machine, so another session's check can hold yours; leave a waiting check running instead of starting it again. Before that, run only the affected tests with `pnpm test <path>`, which fails when nothing matched. Verify UI changes in a real browser and WebKit on the iPhone. Avoid tests that enforce source layout, cost ratios or goldens.

## Code and references

- Follow `docs/coding-standards.md`, including S69 on comment-free code. Use and update `GLOSSARY.md` for terms in code, UI and prose.
- Before plugin work, read `plugins.md`, `page.md` and `testing.md` in `node_modules/@earendil-works/pi-roam/docs/`. Roam's conventions take precedence in plugins. Its source ships in the package, under `plugins/` and `src/`.
- Build on what Roam has. Add a plugin only for what no Roam plugin covers, and say in its README what it adds.
- Read `node_modules/effect/AGENTS.md` before work on `plugins/claude/bridge`, the one part written in Effect. Check installed sources for Effect, Alchemy and pi APIs.
- Pin each family together. Keep the `@earendil-works` packages on one version, with React and its types on the versions pi-roam depends on, or page tests load two copies. Keep Effect with its packages, TypeScript with Oxlint and Effect tooling, Alchemy with its providers and the Agent SDK with its bundled Claude. Oxlint moves only to a version `@effect/tsgo` supports.
- Try a change on a throwaway Pi: `CAIRN_PI=scratch CAIRN_PORT=8798 pnpm roam`. Page parts in the composer also appear inside the phone's ••• menu, so check them at phone width.

Resolve deleted references with `git show <rev>:<path>`. Check prior measurements before repeating a spike.

| Material                                            | Revision   |
| --------------------------------------------------- | ---------- |
| ADRs in `docs/decisions/` and phase 3               | `503898d`  |
| Phases 1 and 2                                      | `b670af9`  |
| `spikes/*/NOTES.md`                                 | `eba2250`  |
| Judges                                              | `ae256ee`  |
| Reach, Codex login and usage, shelf and conformance | `cd3cb2c`  |
| Stone image and deployment                          | `ee0c34b`  |
| Server before Alchemy Domain                        | `659561d`  |
| Cairn before Pi Roam, with its wizards              | `0b2d7b82` |

## Beelink

- Keep `~/.pi/agent` and `~/Developer/clones` read-only. Never print auth files, Alchemy, Codex or Cairn credentials, vault contents or Executor data. Identify credentials by prefix only.
- Keep session stores under `/home` on NVMe, off the NAS. Roam owns `~/.local/share/pi` and `~/.config/pi/server/cairn`. The Cairn on `v1` owns `~/.local/share/cairn`; leave it alone.
- Use Docker only for Executor. Back up `~/caddy/conf/Caddyfile` before editing. No sudo. Ports 3774 through 3776 belong to the Cairn on `v1` and the relay, and 3777 to Executor OAuth. Roam uses 8799, T3 uses 3773 and Executor uses 4400.
- Publish user-facing plans and reports as HTML under `~/Developer/agent-artifacts/cairn/` at `https://plans.gneiss.run/cairn/`. Use sentence case and avoid em dashes in pages and docs.
