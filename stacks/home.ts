import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Docker from "@alchemy.run/docker";
import * as Alchemy from "alchemy";
import { Effect } from "effect";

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
      restart: "unless-stopped",
      stopTimeout: "30 seconds",
      logDriver: "local",
      ports: [{ external: "127.0.0.1:4400", internal: 4400 }],
      volumes: [{ hostPath: "executor-v2-data", containerPath: "/app/data" }],
      extraHosts: ["host.docker.internal:host-gateway"],
      environment: {
        BETTER_AUTH_URL: "https://exec.gneiss.run",
        DO_NOT_TRACK: "1",
        EXECUTOR_NO_UPDATE_CHECK: "1",
        EXECUTOR_APPS_ALLOW_PRIVATE_FETCH: "true",
        EXECUTOR_URL_ALLOW_HTTP_ORIGINS: '["http://host.docker.internal:3776"]',
        EXECUTOR_CATALOG_URL: "https://catalog.executor.sh/index.json",
      },
    });

    return { executor: executor.name, ports: executor.ports };
  })
);
