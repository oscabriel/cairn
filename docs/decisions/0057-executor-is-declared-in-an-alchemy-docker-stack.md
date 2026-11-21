---
status: accepted
gate: the cutover. `systemctl --user disable --now executor.service`, then `pnpm exec alchemy deploy --config stacks/home.ts --detect-drift --yes`; `/health` answers 200, Cairn's Executor link reports `connected` and a `search` through it lists the same apps as before the cutover, and a second deploy plans no changes
---

# Executor is declared in an Alchemy Docker stack

Amends ADR 0005's "how" and ADR 0006's stack count. It does not move anything else into Docker.

Executor runs in Docker as it always has (ADR 0003, ADR 0005), but `stacks/home.ts` (stack `CairnHome`, the account's Cloudflare state store) declares it with `@alchemy.run/docker` in place of `ops/executor/executor.service` and its fixed `docker run` arguments. The same container name, port, volume, host entry and settings carry over; Docker's `unless-stopped` policy takes over from systemd's `Restart=on-failure`. An image bump becomes a reviewed one-line diff with a plan, rather than an edit to a unit file.

Two rules come from spike 13 (`spikes/13-alchemy-docker/NOTES.md`):

- The data volume `executor-v2-data` is mounted by name and is never a resource. `Docker.Volume`'s delete removes the volume, and a label or driver diff plans a delete-first replace.
- Every deploy passes `--detect-drift`. Without it, a container removed by hand plans as no change.

The brain and threads stay a systemd user unit on the host (ADR 0022, ADR 0005). They need the user's home, clones, skills and CLI logins, and v1's containers cut agents off from all of them. Swarm adds nothing for a single-node singleton that writes one SQLite store. Caddy stays out of this stack: it serves more than Cairn.

## Consequences

- `ops/executor/install.sh` and `executor.service` retire at the cutover. Its `setup` mode for first-run owner setup over loopback goes with it; a fresh install uses the HTTPS origin from the start (`ops/executor/NOTES.md`, "Fresh install").
- Logs move from the journal to `docker logs executor-v2`, on Docker's `local` driver.
- A `docker stop` or `docker kill` is a manual stop under `unless-stopped`: Executor stays down until the next deploy.

## Gate result

Passed on 2026-11-15. The unit was disabled and stopped and the volume backed up, then the deploy created `executor-v2` in 0.6 s. `/health` answered 200 one second later, locally and at `https://exec.gneiss.run`. Through Cairn's grant a search listed the same apps as before the cutover: GitHub, with `Cairn bridges playwright` failing with HTTP 404 both before and after. A second deploy planned no changes. The same day Executor moved from beta.25 to beta.53 by changing the digest (`ops/executor/NOTES.md`), and `github.repos.get` through Cairn's grant answered on the new image. The unit file, `ops/executor/install.sh` and `executor.service` were removed.
