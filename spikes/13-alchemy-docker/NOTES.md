# Spike 13: Executor under @alchemy.run/docker

Result: **the provider can hold Executor, with two rules**: the stack never owns the data volume, and every deploy passes `--detect-drift`. Run on 2026-11-15 from the Beelink with `@alchemy.run/docker` 2.0.0-beta.85 (already in the store as a dependency of `@alchemy.run/cloudflare`, now a direct one from the catalog). `stack.ts` deployed a trial Executor, `executor-trial` on `127.0.0.1:4401` with the scratch volume `executor-trial-data`, beside the live `executor-v2`, which was not touched (still healthy, up since 2026-11-07). Local state; everything was destroyed and the scratch volume removed the same day.

The trial ran executor-selfhost 2.0.0-beta.53 (`sha256:bd3256d2…`, the `:beta` index that day), so it also showed that beta.53 boots fresh with our settings.

| Check | Result |
| --- | --- |
| Create, from the image digest with `init`, `extraHosts`, a loopback port, env and `restart: unless-stopped` | 5.3 s including the pull; `/health` 200 one second later. `docker inspect` matched every flag the systemd unit passes |
| Redeploy with no change | `Plan: no changes`, 3 ms |
| Change one env var | `replace`, delete-first, 1.0 s; healthy 3 s later. `encryption.key` and `auth-secret.key` hashes unchanged (`9b2cc94c86ee`, `7fdeb371ab46`) |
| Container removed by hand, then `deploy` | **`Plan: no changes`.** The plan reads Alchemy's state, not the engine |
| Same, then `deploy --detect-drift --yes` | Drift found, container recreated in 0.4 s |
| `docker kill` | Stays exited, 0 restarts: Docker counts a kill as a manual stop |
| A real crash (OOM, `--memory 40m`) | Restarted 7 times in 20 s under `unless-stopped` |
| `destroy` | Container deleted in 15 ms; the volume, mounted by name, survived |
| Real stack (`stacks/home.ts`), `plan` against the live engine | `OwnedBySomeoneElse` for `executor-v2`: Alchemy will not take over the systemd unit's container without `--adopt` |

## What decided the design

- **The volume is not a resource.** `Docker.Volume`'s `delete` runs `docker volume rm`, and a changed label, driver or option plans a delete-first replace. Executor's database, app builds and both keys live in that volume. Mounting it by name keeps it out of every plan.
- **`--detect-drift` on every deploy.** Without it, a missing container plans as nothing to do.
- **No `--adopt` at cutover.** An adopted container carries no config-hash label, so the next reconcile recreates it anyway, and the systemd unit would still be fighting for the name (`ExecStartPre=docker rm -f`). Stop and disable the unit, which removes its `--rm` container, then deploy.
- **What systemd gave that Docker now gives**: restart after a crash and after a reboot (`docker.service` is enabled). What it gave that nothing replaces: `systemctl --user status executor` and the journal. Logs move to `docker logs executor-v2`, on the `local` driver because json-file never rotates.
- The image declares `VOLUME /app/data`, so a container started without that mount gets an anonymous volume. The OOM test left one behind; it was removed.
