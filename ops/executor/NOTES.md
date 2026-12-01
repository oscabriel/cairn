# Executor operations notes

Executor 2.0.0-beta.79 (`ghcr.io/usefulsoftwareco/executor-selfhost@sha256:a985a591…`), declared in `stacks/home.ts` (ADR 0057) since 2026-11-15. Installed 2026-10-21 on beta.25 by the phase 0 wizard and a systemd unit, which retired at the cutover. Organization "Cairn", slug `executor`.

## Deploying

`pnpm exec alchemy deploy --config stacks/home.ts --detect-drift --yes`. Always with `--detect-drift`: without it a container removed by hand plans as no change. Logs: `docker logs executor-v2`. Restart: `docker restart executor-v2`; a `docker stop` or `docker kill` keeps it down until the next deploy.

Before changing the image: `docker stop -t 30 executor-v2`, then back up the stopped container's volume (`(umask 077; docker cp executor-v2:/app/data - > ~/.local/state/cairn/executor-backups/<date>-<version>.tar)`; the tar holds the encryption key, so never print or move it off the NVMe). Then change the digest and deploy. Drift detection sees the stopped container and starts the old image for a second before the replace; the backup taken before that is the restore point. Restore: stop, then `docker cp` the tar back into a container created on the volume.

Checked 2026-10-31: 2.0 is still in beta (beta.34 that day; the stable line is v1.6.11). The unit matches the self-host docs of beta.34. Upgrading is not needed for anything Cairn uses. The betas since 25 change the app authoring API (`mcpRouter` takes an `account` in place of `accountId`, which the bridges app in `spikes/5-stdio-bridges/executor-app` already passes; accounts are saved only through an app's connection request), so an upgrade is its own step: back up the volume, then re-check the bridges app, its account and the hand fixes below.

Upgraded 2026-11-15 from beta.25 to beta.53 (tagged that day; still no 2.0 stable), after backing up the volume. Every setting carried over, the first boot was ready in 2 s, and through Cairn's grant a search listed the same apps as before (GitHub; `Cairn bridges playwright` was already failing with HTTP 404 before the upgrade) and `github.repos.get` on `oscabriel/cairn` answered. The token-dies-with-its-session behaviour below is unchanged, so signing out after consent still applies. What beta.53 changed for Cairn:

- **The consent page preselects "Automatic" approvals** for the plain `/mcp` URL (`preselectedApprovalMode`). Existing grants keep model mode. Cairn's own ledger approves every call before it reaches Executor (`GatedCall.ts`) and accepts Executor's `approval-required` at once, so automatic mode would skip a round trip but also the `apr_` ids `ExecutorSweep.ts` declines at boot. Pick "Through your agent" at the next consent until Cairn decides otherwise.
- **Images and audio arrive as MCP image and audio blocks**, not base64 text, with a `{type, mimeType, contentIndex}` placeholder in the JSON. `parseReply` passes images to the model after the JSON text; audio is dropped, since a pi tool result has no audio content. Scripts see only the placeholder.
- `execute` and `call` return results of any size (the 100 kB cut is gone), and a remote MCP result with `isError: true` is listed as a failure in `toolCalls`.
- The image's health check now allows 30 s a probe and 120 s to start.
- Optional: `EXECUTOR_TRUSTED_PROXIES`. Caddy runs with host networking, so it reaches the container from the docker0 gateway, which every host process shares; listing it would trust them all. Not worth it for one user.

Upgraded 2026-11-20 from beta.53 to beta.66 (tagged that day; still no 2.0 stable), after backing up the volume (`20261120-214543-beta53-pre-upgrade.tar`). The deploy replaced the container in 2.5 s, `/health` answered 200 a second later, locally and at `https://exec.gneiss.run`, and a second plan showed no changes. The startup log's idle grant sweep counted 2 live agent grants. No database migrations in the range, and the four settings Cairn sets are unchanged. What the range changed for Cairn:

- **Files a tool returns now arrive as their own MCP blocks** (beta.54), with a `{type: "resource", resource: {uri, mimeType}, contentIndex}` placeholder in the JSON. `parseReply` keeps only images, so the model never sees a file's bytes.
- **A daily update check to npm** (beta.61). `EXECUTOR_NO_UPDATE_CHECK=1` in `stacks/home.ts` turns it off: the digest is what moves the container.
- **A stall watchdog** (beta.61) logs a stuck host and does nothing more by default (`action log only` at startup). Left as is: `unless-stopped` is the restart policy it expects.
- **Executor adds `User-Agent: Executor` to every app request that lacks one** (since beta.37), so the GitHub health check fix below should no longer be needed. Not checked live.
- Grants are unchanged: `packages/mcp-auth` has no diff in the range, so signing out after consent still applies.
- Apps built on `apps` 0.0.1-beta.143 or later return results sooner and stop telling their server a finished call was cancelled (beta.63). The bridges app gets this only with its `apps` version bumped in a full-tree commit.

Upgraded 2026-11-30 from beta.66 to beta.79 (matching CLI `v2.0.0-beta.79`), after backing up the volume (`20261130-151609-beta66-pre-upgrade.tar`, 113 MB). The Alchemy deploy replaced the container in 2.5 s, Executor booted in 1 s, `/health` answered 200 locally and at `https://exec.gneiss.run`, a second plan showed no changes, and the idle grant sweep counted 11 live grants. Verified `tools.convex.status` (on `nouveau/packages/backend`) and `tools.github.users.getAuthenticated` (`oscabriel`) both succeed. The built-in `Executor` app's `Default` account still returns HTTP 401 ("Access was restored" loop, likely its beta.25 OAuth account tied to an expired browser session) and needs reconnecting or switching to a managed API key / PAT in the dashboard.

## Fixes applied by hand

Installed apps are copies: reinstalling one from the catalog or regenerating it loses these.

- **Built-in Executor app repointed at `https://exec.gneiss.run`.** Owner setup ran over loopback (so nobody on the tailnet could race it), and Executor generated its built-in app then from `http://localhost:4400/openapi.json`. That address was baked into `index.ts`, `openapi.json` and `provider.ts`, and apps may reach only public addresses, so every call failed with `NetworkRefused (private_address)`. Fixed with commit `aaab95f` (every `http://localhost:4400` replaced) through `POST /apps/{app}/commits` and `/deploy`. The provider's OAuth `discover` URL changed with it, so the setup-time account no longer fit and was reconnected in the dashboard.
- **GitHub app health check sends `User-Agent: Executor`.** `@executor.sh/github`'s `health` fetches `https://api.github.com/user` without a User-Agent, and GitHub refuses such requests with 403, so the account shows "check failed" although its tools work (their OpenAPI path sends one). Same bug v1 hit on beta.23. Fixed with commit `7d1ee5e`. Not reported upstream yet.

## Settings for the stdio relay

The unit sets two settings for spike 5's stdio relay (ADR 0014, `spikes/5-stdio-bridges/NOTES.md`):

- `EXECUTOR_APPS_ALLOW_PRIVATE_FETCH=true` lets apps reach private, loopback and LAN addresses. It is instance-wide: there is no per-app or per-host allowance.
- `EXECUTOR_URL_ALLOW_HTTP_ORIGINS=["http://host.docker.internal:3776"]` lets an app's MCP URL use plain HTTP to the relay's origin.

The container reaches the host through ufw's rule `allow in on docker0 to 172.17.0.1 port 3776` (stage 8 of `ops/wizards/phase-0.sh`); without it requests time out.

## Cairn's grant

Cairn reaches Executor through one scoped connection named Cairn (GitHub and Convex, Executor's own app off; Cairn bridges until 2026-11-20), with one OAuth grant on it. Stage 9 of `ops/wizards/phase-0.sh` has the user create the connection in the UI (`mcp-connections` refuses the setup token) and runs `ops/executor/grant.ts`, which registers a public client by DCR, waits for consent on `127.0.0.1:3777/callback` (not 3774, the brain's port) and keeps the grant in `~/.config/cairn/executor-grant.json` (mode 600) until Cairn has a database.

- Access tokens last an hour. A 401 makes the client refresh by itself, and every refresh rotates the refresh token, so only one process may hold the grant. Checked 2026-10-21 by spoiling the stored access token.
- **Tokens die with the browser session that approved them.** Executor ties every token of a grant to the dashboard session that gave consent, carries it through each refresh, and refuses the token at `/mcp` once that session expires (Better Auth's default: 7 days after its last use). A refresh still succeeds and hands out new tokens, which are refused too, so the grant looks alive and is not. Signing out ends the session differently: Better Auth revokes its access tokens and detaches its `offline_access` refresh tokens, which then keep working. Source: `usableGrants` in `packages/mcp-auth/src/implementation/oauth.ts` and the session check in `apps/hosted/server/src/implementation/bearer-access.ts`, unchanged from beta.25 to beta.34. Found 2026-10-31: the grant consented on 2026-10-22 was refused from about 2026-10-29, while refreshes kept working; Cairn showed it as unreachable until `ExecutorLink` learned that a 401 after the refresh means sign-in.
- **So after every consent, sign out of Executor in the browser that gave it.** The refresh token detaches from the session and the grant lasts until it is revoked or idle for 30 days (`expireIdleMcpGrants`). The brain's next call gets a 401 on the revoked access token and refreshes into a detached one (the `executor` CLI does not; see below).
- A refreshed-away access token still works until it expires: refreshing does not revoke it.
- The revocation endpoint needs client authentication, which a public client lacks, so Cairn cannot revoke its own grant. Ending it from the UI is untested.
- Search through the connection lists only the apps the connection allows (checked: Cairn bridges and GitHub, no Executor).

## Other clients: Claude Code, OpenCode and pi

Added 2026-11-20 at user scope, each with the plain `https://exec.gneiss.run/mcp` URL and its own OAuth grant, separate from Cairn's. None of them touches Cairn's grant, and Cairn's brain does not read pi's `mcp.json` (`apps/server/src/models/PiConfig.ts`).

| Client | Config | Sign in |
| --- | --- | --- |
| T3 Code (all agents: Antigravity, Claude, Codex, OpenCode) | `executor` stdio (`executor mcp --host https://exec.gneiss.run`) in `~/.t3/userdata/settings.json` via `t3_mcp_server_update` (replaced the separate `~/.claude.json` and `~/.config/opencode/opencode.json` entries on 2026-11-30) | `executor login --host https://exec.gneiss.run` (then sign out in browser) |
| Claude Code and OpenCode in a plain terminal | the same stdio command, added 2026-11-30 with `claude mcp add --scope user executor -- …` (`~/.claude.json`) and `opencode mcp add --global executor -- …` (`~/.config/opencode/opencode.json`, OpenCode v2's `mcp.servers`) | none of their own: every `executor mcp` reads the CLI's keyring sign-in |
| pi 1.5 (built-in MCP, no adapter) | `executor` in `~/.pi/agent/mcp.json`, from `pi mcp add --url` | `pi mcp login executor` |

- The consent page picks the access (all apps, or a connection, made there with New connection) and the approval mode. These clients run with their own permission prompts, so Automatic fits them; Through your agent shows each call first.
- Several instances of one client may share a grant: Executor answers a sibling's refresh of a just-rotated token with the same response for an hour (`refreshTokenReuseInterval`) and refuses a day-old copy without revoking the grant (`refreshTokenSupersededInterval`, `packages/mcp-auth/src/implementation/oauth.ts`). Cairn's one-holder rule is about its own refresh loop.
- The same session rule as Cairn's grant applies: do all the consents in one browser session, then sign out of Executor in it.
- **The `executor` CLI (beta.79) does not refresh after a 401.** It refreshes only when the stored token is within a minute of `expiresAt` (`refreshDue` in `packages/app-management/src/implementation/node-auth.ts`) and turns a 401 into `NotSignedIn` (`packages/app-management/src/implementation/tools-client.ts`). So for up to an hour after the sign-out, `executor whoami`, `executor apps list` and `executor mcp` report "not signed in" (MCP: "Executor refused this CLI's sign-in"), though the detached refresh token is fine. Wait out the hour, or set `expiresAt` to 0 in the keyring entries (`secret-tool`, service `Executor Tools` for tool commands and MCP, `Executor Registry` for app commands, username the host) and run `executor whoami` and `executor apps list`: each refreshes and stores the new tokens. An `executor mcp` that failed this way at startup stays failed until it is restarted. Hit and fixed this way 2026-11-30, after moving the T3 Code login to the `T3 Code` connection (GitHub, Convex, Firecrawl; Executor's own app off).
- The callback is a loopback port on the machine running the client, so the browser that approves must run there too.
- **Convex reaches these clients through Executor only.** The direct `convex mcp start` in pi's `mcp.json` was removed on 2026-11-20 (and a stale `convex` enable in `offworld-v1`'s Claude settings), as was OpenCode's Exa server. Each call names its `projectDir`, and the relay runs as the user, so it uses the CLI login in `~/.convex/config.json`. A project the login cannot see (ristretto's) fails the same way through Executor as it does directly.

## The Convex app

Convex is its own app (slug `convex`, `tools.convex.*`), made on 2026-11-20 from `ops/executor/apps/convex/` by `ops/executor/convex-app.sh <token-file>`. Before that it was a router inside Cairn bridges (`tools["cairn-bridges"].convex.*`), the spike 5 app, so the Apps list never showed it.

- It mounts the stdio relay's `/convex` bridge (`ops/relay/gateway.template.json`) with `mcpRouter`, on `apps` 0.0.1-beta.143, the version beta.66 reports at `/framework/release`. The script refuses to deploy when the two differ.
- Its one app-scoped account (requirement `relay`, method `apiKey`) holds `~/.config/cairn/bridges.key`. The script sends the key and the account token only in request bodies and a header file, and prints neither.
- Tools the server marks `destructiveHint` ask for approval, as the bridges app's did.
- `ops/executor/apps/` is outside the typecheck and the lint: Executor builds it against its own `apps` package, which the workspace does not install.
- The script needs an Executor account token (Account settings, Tokens). Make it short-lived and delete it afterwards.
- Checked from a fresh Claude Code: `tools.convex.status` on `nouveau/packages/backend` answered and `tools.convex.tables` listed 19, with no approval asked.

Cutover, 2026-11-20: the Cairn connection now allows Convex and GitHub (Cairn bridges off), and the Cairn bridges app was deleted from the dashboard (Settings, Delete app; its saved account stays). Apps lists Convex, GitHub and Executor. The account token the script used was revoked and answers 401.

- `judges/tools.ts` against the brain after the cutover: the link is `connected`, and Cairn's model called `tools.convex.status` and `tools.github.repos.get` through the grant, but all three turns failed for reasons outside Executor. The judge's scratch project has no GitHub remote, so Cairn's own rule refuses GitHub before sending ("This project has no GitHub repo"). It has no Convex project either, so Convex answers "No CONVEX_DEPLOYMENT set" and there is nothing to quote. The judge needs a scratch project with a GitHub remote and a Convex project before it can pass again.
- The brain had shown `unreachable` since the reboot of 2026-11-19 17:12: it booted 7 s after the machine and checked Executor before the container answered ("fetch failed"). Nothing checks again until a call is made, and the judge refuses to start one while the link is not connected. `cairn.service` still names `After=executor.service`, the unit retired at the cutover (ADR 0057), so nothing orders it after Docker. A restart of the brain cleared it. Fixed the same day: while Executor is unreachable the link opens a session every 30 s (`RECHECK_INTERVAL` in `ExecutorLink.ts`) and connects once it answers, and the unit no longer names `executor.service` (a user unit cannot be ordered after Docker's system unit).

## Gotcha: quick add refuses keyed MCP servers

`POST /apps/import` with `{source: {kind: "mcp", name, url}}` refuses a server that answers 401 with a bearer challenge and no OAuth metadata (`agent_setup_required`). Write the app by hand with `mcpRouter` and an API-key provider. An app's own account connects over the HTTP API without the browser: `POST /apps/{app}/accounts/app/{requirement}/connections` returns a `con_` id, then `POST /connections/{con}/submit` with `{method, label, fields}`. Send secrets this way, never as MCP tool arguments, which Executor's traces may record.

## Gotcha: commits replace the whole tree

`POST /apps/{app}/commits` takes the complete file list. Sending only the changed file deletes the rest (it reports them under `removed`). Always send every file from `GET /apps/{app}/workspace`.

## Fresh install

Stages 1 and 2 of `ops/wizards/phase-0.sh`: deploy the stack, add the Caddy route, then finish owner setup at `https://exec.gneiss.run`, which only the tailnet reaches. Since beta.53 the built-in app calls its own origin without the network, so the built-in app fix above is not needed on a fresh install. Run `ops/executor/convex-app.sh` with an account token before stage 9, so the Convex app exists when the Cairn connection is made.
