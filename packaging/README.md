# Self-hosting Cairn

Cairn is one brain per person: a Node server that keeps your threads, runs your agents and serves the web app. This folder holds everything needed to run it on your own machine. Nothing here names a particular host, user or domain; you fill those in.

| File | What it is |
| --- | --- |
| `Dockerfile` | Builds the brain image: the web app plus the server, run as a non-root user with its data in `/data`. |
| `Dockerfile.dockerignore` | Keeps tests, ops scripts and local state out of the build context. |
| `docker-compose.yml` | The brain and its Executor MCP gateway on one private network, with named volumes. |
| `.env.example` | Every setting the compose file reads, documented. Copy it to `.env`. |
| `systemd/cairn.service.template` | A user unit for Linux, the same shape `cairn server install` writes. |
| `launchd/run.cairn.brain.plist.template` | A launch agent for macOS, the same shape `cairn server install --target launchd` writes. |

## What you need

- Node 26.11 or later and pnpm 10.30 for a bare-metal install, or Docker with Compose v2.24 or later.
- For Linux outside Docker, install Python 3, make and a C++ compiler before running `pnpm install`. The terminal uses `node-pty`, which builds its native module on Linux.
- A way for your devices to reach the brain over HTTPS: Tailscale Serve, or a reverse proxy such as Caddy or nginx. Browsers only install the PWA and keep service workers on HTTPS.
- An API key or login for at least one model provider.

## Docker Compose

From the repository root:

```sh
cp packaging/.env.example packaging/.env
$EDITOR packaging/.env
docker compose -f packaging/docker-compose.yml up -d --build
docker compose -f packaging/docker-compose.yml ps
```

The brain listens on `127.0.0.1:3774` and Executor on `127.0.0.1:4400`. Both publish to loopback only; put HTTPS in front of them (see below) before opening them to other devices. The brain keeps `domain.sqlite`, `workflows.sqlite`, `brain.sqlite`, its credential vault and its backups in the `cairn-data` volume. Executor keeps its database and encryption key in `executor-data`. Back up both volumes.

The image runs with `CAIRN_AUTH_MODE=token` by default. Proxy auth works too (see [Proxy auth in Docker](#proxy-auth-in-docker)). Tailscale and local auth need a loopback bind, and mDNS does not cross the Docker bridge, so use those with a bare-metal install instead.

The brain inside the container listens on every address, so it answers only to loopback names, IP literals and the hosts you configure. Set `CAIRN_PUBLIC_URL` in `.env` to the address your devices open (your Tailscale Serve or reverse proxy URL), or the brain refuses that host name with `host_refused`.

The `cairn` command is on the image's path:

```sh
docker compose -f packaging/docker-compose.yml exec cairn-brain cairn help
```

## Linux with systemd

```sh
git clone <your fork or this repository> cairn && cd cairn
pnpm install --frozen-lockfile
pnpm --filter @cairn/web build
alias cairn="node $PWD/apps/cli/src/main.ts"

cairn init --auth-mode token --name "Home"
mkdir -p ~/.config/cairn ~/.config/systemd/user
echo "CAIRN_WEB_ROOT=$PWD/apps/web/dist" >> ~/.config/cairn/brain.env
cairn server install --env-file ~/.config/cairn/brain.env --out ~/.config/systemd/user/cairn.service
systemctl --user daemon-reload
systemctl --user enable --now cairn.service
loginctl enable-linger "$USER"
```

`cairn init` creates the data directory (`~/.local/share/cairn` by default, mode 700) and writes `brain.json` with a fresh brain id. Pass `--host`, `--port`, `--public-url`, `--owner` or the `--proxy-*` options to store those settings there; any `CAIRN_*` variable in the environment file overrides them. `cairn server install` prints the unit without `--out`. `systemd/cairn.service.template` shows its shape, with `@NODE_PATH@`, `@CAIRN_ENTRYPOINT@`, `@CAIRN_DATA_DIR@` and `@CAIRN_ENV_FILE@` to fill in by hand.

Linger keeps the user unit running after you log out.

## macOS with launchd

Install as for Linux up to `cairn init`, then:

```sh
cairn server install --target launchd --out ~/Library/LaunchAgents/run.cairn.brain.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/run.cairn.brain.plist
```

A launch agent reads no environment file, so add `CAIRN_WEB_ROOT` (the absolute path of `apps/web/dist`) to the plist's `EnvironmentVariables`, with any other `CAIRN_*` setting you want there. `cairn init` stores the host, port, public URL, owner and proxy settings in `brain.json`, but not the web root, so `CAIRN_WEB_ROOT` always comes from the environment. Logs go to `<data dir>/logs/brain.log` and `brain.err.log`, or under `--log-dir <dir>`; `cairn server install --out` creates that directory so launchd can open the logs. `launchd/run.cairn.brain.plist.template` shows the shape, with `@NODE_PATH@`, `@CAIRN_ENTRYPOINT@`, `@CAIRN_DATA_DIR@` and `@CAIRN_LOG_DIR@` to fill in.

## Reaching the brain over HTTPS

### Tailscale Serve

The simplest private setup. Keep the brain on loopback and let Tailscale terminate TLS for your tailnet:

```sh
cairn init --auth-mode tailscale --owner you@example.com --public-url https://<machine>.<tailnet>.ts.net
tailscale serve --bg 3774
```

In tailscale mode the brain admits only the tailnet login named by `--owner` (`CAIRN_OWNER`), read from the `Tailscale-User-Login` header Tailscale Serve adds, and it refuses to start on a non-loopback address. With Docker, use token mode, point `tailscale serve` at the published port and set `CAIRN_PUBLIC_URL=https://<machine>.<tailnet>.ts.net` in `.env`, so the brain answers to that host name.

### A reverse proxy

Any proxy that terminates TLS, forwards WebSockets and sets `X-Forwarded-For` works. Setting `X-Forwarded-For` is required whenever the proxy connects to the brain over loopback: without it, the brain treats the request as coming directly from the host machine. With Caddy (which sets `X-Forwarded-For` automatically):

```
cairn.example.com {
	reverse_proxy 127.0.0.1:3774
}
```

With nginx (which does not set `X-Forwarded-For` by default):

```nginx
location / {
	proxy_pass http://127.0.0.1:3774;
	proxy_http_version 1.1;
	proxy_set_header Host $host;
	proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
	proxy_set_header Upgrade $http_upgrade;
	proxy_set_header Connection "upgrade";
}
```

Set `CAIRN_PUBLIC_URL=https://cairn.example.com`. It is required: the brain answers only to the host names it knows and allows only the origins it knows, and the public URL supplies both. For token mode that is all. For proxy mode, have the proxy sign users in (forward auth, an identity-aware proxy or similar), then set `CAIRN_AUTH_MODE=proxy`, `CAIRN_TRUSTED_PROXY_HEADER` to the header it sets, `CAIRN_TRUSTED_PROXY_USER` to your login and, if the brain listens beyond loopback, `CAIRN_TRUSTED_PROXY_IPS` to the proxy's addresses. The proxy must strip that header from incoming requests.

### Proxy auth in Docker

The brain checks the peer address of each request against `CAIRN_TRUSTED_PROXY_IPS`, and inside a container that address is not the proxy's own:

- A proxy on the host that forwards to the published port (`127.0.0.1:3774`) reaches the brain from the Docker bridge gateway of the compose network. Pin that network's subnet in an override file so the gateway stays fixed, recreate the network so the subnet applies, and trust the gateway:

  ```yaml
  # packaging/docker-compose.override.yml
  networks:
    cairn:
      ipam:
        config:
          - subnet: 172.30.57.0/24
            gateway: 172.30.57.1
  ```

  ```sh
  CAIRN_TRUSTED_PROXY_IPS=172.30.57.1
  ```

  Compose ignores `docker-compose.override.yml` whenever `-f` is passed, so pass both files on every command (and run `down` first if the `cairn` network already existed):

  ```sh
  docker compose -f packaging/docker-compose.yml -f packaging/docker-compose.override.yml down
  docker compose -f packaging/docker-compose.yml -f packaging/docker-compose.override.yml up -d
  ```

  Every process on the host reaches the brain from that gateway, so keep the published port on loopback and the host to yourself.

- A proxy in a container on the same compose network reaches the brain from its container address. Give it a fixed `ipv4_address` on the `cairn` network (which needs the pinned subnet above), set `CAIRN_TRUSTED_PROXY_IPS` to that address, and have the proxy forward to `http://cairn-brain:3774`.

Either way set `CAIRN_PUBLIC_URL` to the address the proxy serves.

## Pairing your first device

Only pair devices you trust with the host account that runs the brain. Each paired device has full access, including running commands in a terminal and pairing more devices. A thread’s permission mode governs its agent. The terminal runs your own commands directly.

Browsers with Web Crypto and IndexedDB bind the device token to a signing key when they pair. An existing browser binds on its first session after upgrading. The browser renews its ten-minute access automatically. If you clear the key, revoke the old device from another paired device and pair again. The CLI and clients without a key still use a bearer token. Keep their saved credentials private.

In token mode every device pairs once with a six-character code that lasts five minutes. The brain logs one at its first boot (`pairing code ABC123`), and after that a code can only come from the brain's own machine, over loopback, or from a paired device:

```sh
cairn pair --uri --url http://127.0.0.1:3774
```

With Docker, run it inside the container:

```sh
docker compose -f packaging/docker-compose.yml exec cairn-brain cairn pair --uri --url http://127.0.0.1:3774
```

It prints a `cairn://pair` link that carries the code and the address you passed with `--url`. A link that carries `http://127.0.0.1:3774` only works on the brain's own machine. For another device, make the link again with the address that device opens, passing the code you just got so no new one is issued:

```sh
cairn pair --uri --url https://cairn.example.test --code ABC123
```

That command reads the brain's descriptor from the public address, so run it where that address resolves. Or skip the link: open the public URL on the device and enter the address and the code in the pairing form. Once one device is paired it can issue codes for the next from its settings. For the CLI on another computer, run `cairn pair --url https://cairn.example.test --code <code>`.

On an iPhone or iPad, open the public URL in Safari, pair, then use Share and Add to Home Screen. The home screen app keeps its own storage, so pair it from inside the installed app if it asks again. Web Push notifications work only from the installed app.

## Model providers

`cairn auth` talks to a brain the CLI has paired with, using the device token it saved, so pair the CLI first. On the brain's machine, issue a pairing link over loopback and redeem the `code` query parameter from that link:

```sh
cairn pair --uri --url http://127.0.0.1:3774
cairn pair --url http://127.0.0.1:3774 --code <code> --label "brain host"
cairn auth providers
cairn auth login <provider> --key-env PROVIDER_API_KEY
cairn auth status
```

With Docker, run the same commands inside the container. The CLI's saved token lives under `/data/.config/cairn` in the `cairn-data` volume, so pairing once is enough. Pass a key from your shell with `exec -e`, so it never lands in the shell history:

```sh
docker compose -f packaging/docker-compose.yml exec cairn-brain cairn pair --uri --url http://127.0.0.1:3774
docker compose -f packaging/docker-compose.yml exec cairn-brain cairn pair --url http://127.0.0.1:3774 --code <code> --label "brain container"
docker compose -f packaging/docker-compose.yml exec -e PROVIDER_API_KEY cairn-brain cairn auth login <provider> --key-env PROVIDER_API_KEY
docker compose -f packaging/docker-compose.yml exec cairn-brain cairn auth status
```

Keys go into the brain's credential vault, encrypted with the key in its data directory. They never leave the brain.

## Connecting Executor

Executor is the MCP gateway the brain reaches outside tools through. The compose file runs it beside the brain; on bare metal, run the same image with Docker or follow Executor's own install guide.

1. Open Executor at `EXECUTOR_PUBLIC_URL`, create the owner account and install the apps you want (GitHub, for example).
2. Create a connection for Cairn that allows only those apps, and grant it an access token.
3. Link the brain to it, from the web app's settings or with the CLI:

```sh
docker compose -f packaging/docker-compose.yml exec -e EXECUTOR_ACCESS_TOKEN cairn-brain cairn auth executor http://executor:4400 --token-env EXECUTOR_ACCESS_TOKEN
```

On bare metal, with the CLI paired as above:

```sh
cairn auth executor http://127.0.0.1:4400 --token-env EXECUTOR_ACCESS_TOKEN
```

Inside the compose network the brain reaches Executor at `http://executor:4400`; on bare metal use `http://127.0.0.1:4400`. The compose file starts the brain without waiting for Executor to report healthy, so a stopped or slow Executor never holds the brain back. `cairn auth status` reports whether the link is healthy and how many tools it offers.

## Upgrading

Pull the new code, then `docker compose -f packaging/docker-compose.yml up -d --build`, or on bare metal `pnpm install --frozen-lockfile`, `pnpm --filter @cairn/web build` and restart the service. A restart cuts off a running turn, so upgrade between tasks.
