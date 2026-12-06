---
status: accepted
gate: none (the user's decision, 2026-12-06)
---

# Changes ship without gates

Cairn has no users yet, its owner included, and the machinery around a change had grown heavier than the changes. On 2026-12-06 one deploy took about 100 minutes: three full runs of the pre-deploy judge set (30 minutes each, 38 judges in series), each failing on a different flaky judge, before the commit went out with `--override`. The set had gated one deploy of five since ADR 0054 accepted it; the other four went past it. The nightly had failed 10 of 26 nights. The mutation checks and drift goldens took 60% of the test run's CPU.

## Decisions

1. **Nothing gates a deploy.** `ops/cairn/deploy.sh` (`pnpm ship`) puts this checkout on the live brain as it stands, committed or not, or a named commit. It installs only when a manifest or the lockfile changed, builds the web app, restarts the unit and waits up to 20 seconds for `GET /_cairn/health` to report ready. If a step fails it puts the previous commit back. The judge set, the idle guard, the pi pin guard and `--override` are gone; a restart cuts off a running turn.
2. **`judges/` is deleted.** Every hand-run judge, the registry, the records, the browser driver, the look tool and its frozen rounds, the nightly's units and failure push, and the judge brain's entry point (`judge-main.ts`). This retires ADR 0054 whole, and the judge-run gates other ADRs name can no longer be run. The two fixture folders app tests read moved: `apps/server/src/skills/fixtures/pi-home` and `packages/client-logic/fixtures/transcripts`. The phase 1 and phase 2 wizards, whose stages ran judges, went with it.
3. **Tests that held changes back without judging behaviour are removed.** The conformance mutation checks and drift goldens, the source scans (import graph, footguns, composition and boundary greps), the lint probes, the bundle budget, the cost ratios, the schema and thread-state goldens, and the tests of the removed machinery. What stays judges behaviour.
4. **Nothing runs `pnpm check` for you.** lefthook is gone, so no hook runs on commit or push. `pnpm check` is still the gate to run before calling work done.
5. **What nothing ran is removed.** `spikes/` (its code and notes are at `62377fa`, its untracked run logs and `.env` files in `~/cairn-spikes/`), `docs/phase-1/` and `docs/phase-2/` (at `1d510f0`), the vendored anti-slop lint rules, `tools/t3code-upstream.ts`, and the empty root stack `alchemy.run.ts` with the `deploy`, `plan` and `destroy` scripts that ran it. The phase 0 wizard stays, because the brain's Executor grant errors send the user to its stage 9, and so does the phase 3 wizard with `reach-edits.ts`, which it calls.

## Consequences

- A broken change can reach `code.gneiss.run`. The deploy's health check catches a brain that does not boot or answer a hello, and nothing else.
- Kill windows, the real browser and the look are no longer checked by anything but a person. That is accepted while Cairn has no users.
- Fault points the kill judges planted (`SubagentCrashes`, `ArtifactFaults`, `BriefFaults`, portal faults) are still in the server, some with no caller.
- Comments and ADRs still cite spikes and the phase 1 and 2 docs by path; those paths resolve only in history, at the commits decision 5 names.
- The coding standard's rules that the anti-slop plugin enforced are now enforced by nobody.
- When Cairn has a user, revisit: the removed pieces are in git history before this ADR's commit.
