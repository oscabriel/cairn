import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Docker from "@alchemy.run/docker";
import * as Alchemy from "alchemy";
import { Effect } from "effect";

// What runs in Docker on the Beelink for Cairn, as code (ADR 0057, spike 13). Today that
// is Executor alone (ADR 0005). It replaces ops/executor/executor.service: the same container
// name, port, volume, host entry and settings, with Docker's restart policy in place of systemd's.
//
//   pnpm exec alchemy plan --config stacks/home.ts
//   pnpm exec alchemy deploy --config stacks/home.ts --detect-drift --yes
//
// Always deploy with --detect-drift: the plan reads Alchemy's state, not the engine, so a container
// removed by hand plans as "no changes" without it (spike 13).
//
// The data volume is not a resource. `Docker.Volume`'s delete runs `docker volume rm`, and a label
// or driver diff plans a delete-first replace, so owning it would put Executor's database, apps
// and encryption keys one destroy away from gone. The container mounts it by name, and the volume
// outlives anything this stack does. Stop the container and back up the volume before changing
// `image` (ops/executor/NOTES.md).

// executor-selfhost 2.0.0-beta.79, the multi-arch index digest (`:beta` on 2026-11-30). Stop the
// container and back up the volume before changing it (ops/executor/NOTES.md).
const image =
  "ghcr.io/usefulsoftwareco/executor-selfhost@sha256:a985a591b8e29997a23b37136bcafa12b36ce3ebee5a012778e7e727864d19eb";

export default Alchemy.Stack(
  "CairnHome",
  {
    providers: Docker.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const executor = yield* Docker.Container("Executor", {
      name: "executor-v2",
      image,
      init: true,
      start: true,
      // Restarts after a crash and after a reboot (docker.service is enabled). A `docker stop` or
      // `docker kill` counts as a manual stop and stays stopped until the next deploy.
      restart: "unless-stopped",
      stopTimeout: "30 seconds",
      // The `local` driver rotates; json-file, Docker's default, grows without bound.
      logDriver: "local",
      ports: [{ external: "127.0.0.1:4400", internal: 4400 }],
      volumes: [{ hostPath: "executor-v2-data", containerPath: "/app/data" }],
      // The stdio MCP relays listen on the host (ADR 0014); ufw lets docker0 reach port 3776.
      extraHosts: ["host.docker.internal:host-gateway"],
      environment: {
        // Must match the origin the browser uses.
        BETTER_AUTH_URL: "https://exec.gneiss.run",
        DO_NOT_TRACK: "1",
        // Since beta.61 Executor asks npm for its newest version once a day. The digest above is
        // what moves this container, so the answer is never acted on.
        EXECUTOR_NO_UPDATE_CHECK: "1",
        // Instance-wide: every app may reach loopback and LAN addresses, so the bridges app can
        // reach the relays. Their origin speaks plain HTTP and is allowed by name.
        EXECUTOR_APPS_ALLOW_PRIVATE_FETCH: "true",
        EXECUTOR_URL_ALLOW_HTTP_ORIGINS: '["http://host.docker.internal:3776"]',
        EXECUTOR_CATALOG_URL: "https://catalog.executor.sh/index.json",
      },
    });

    return { executor: executor.name, ports: executor.ports };
  })
);
