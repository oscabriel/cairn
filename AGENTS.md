# Cairn

Run `pnpm check` once, when the work is done. Warnings fail it. One check runs at a time on this machine, so another session's check can hold yours; leave a waiting check running instead of starting it again. Before that, run only the affected tests with `pnpm test <path>` and confirm the test count, because a path that matches nothing also passes. Verify UI changes in a real browser and WebKit on the iPhone. Avoid tests that enforce source layout, cost ratios or goldens.

`pnpm ship` deploys the live checkout including uncommitted changes and interrupts running turns. Use `ops/cairn/deploy.sh <rev>` for a specific commit.

## Code and references

- Follow `docs/coding-standards.md`, including S69 on comment-free code. Use and update `GLOSSARY.md` for terms in code, UI and prose.
- Read `node_modules/effect/AGENTS.md` before Effect work. Effect conventions take precedence. Check installed sources for Effect, Alchemy and pi APIs.
- Before harness changes, read section 12 of `git -C ~/Developer/clones/github.com/earendil-works/pi show origin/main:packages/durable/docs/spec.md`. The checkout is stale and npm omits the spec. An interrupted model request counts as a failed attempt.
- Pin each family together in the workspace catalog. Keep Effect with its packages, TypeScript with Oxlint and Effect tooling, Alchemy with its providers, pi packages together and the Agent SDK with its bundled Claude.
- Adapt ports to Cairn's conventions. Cite T3 ports against `fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92` in the sparse clone at `~/Developer/clones/github.com/pingdotgg/t3code`.

Resolve deleted references with `git show <rev>:<path>`. Check prior measurements before repeating a spike.

| Material                                            | Revision  |
| --------------------------------------------------- | --------- |
| ADRs in `docs/decisions/` and phase 3               | `503898d` |
| Phases 1 and 2                                      | `b670af9` |
| `spikes/*/NOTES.md`                                 | `eba2250` |
| Judges                                              | `ae256ee` |
| Reach, Codex login and usage, shelf and conformance | `cd3cb2c` |
| Stone image and deployment                          | `ee0c34b` |
| Server before Alchemy Domain                        | `659561d` |

## Beelink

- Keep `~/.pi/agent` and `~/Developer/clones` read-only. Never print auth files, Alchemy, Codex or Cairn credentials, vault contents or Executor data. Identify credentials by prefix only.
- Keep thread stores under `/home` on NVMe, off the NAS. The domain owns `domain.sqlite` and `workflows.sqlite`. pi-durable owns `brain.sqlite` in `~/.local/share/cairn`.
- Use Docker only for Executor. Back up `~/caddy/conf/Caddyfile` before editing. No sudo. Reserve ports 3774 through 3776 for Cairn and 3777 for Executor OAuth. T3 uses 3773 and Executor uses 4400.
- Put login and consent steps in `ops/wizards/`. Pair initially over Beelink loopback with `cairn pair --uri`. Use `ops/wizards/executor-link.sh` for the Executor grant.
- Publish user-facing plans and reports as HTML under `~/Developer/agent-artifacts/cairn/` at `https://plans.gneiss.run/cairn/`. Use sentence case and avoid em dashes in pages and docs.
