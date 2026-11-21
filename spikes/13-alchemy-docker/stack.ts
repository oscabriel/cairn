// Spike 13: does @alchemy.run/docker hold Executor the way ops/executor/executor.service does?
//
// A trial Executor beside the live one: its own container (executor-trial), its own port
// (127.0.0.1:4401), its own scratch volume (executor-trial-data). The volume is created outside
// Alchemy and mounted by name, the design proposed for the real stack, so a destroy or a replace
// can never take the data with it. Local state, so the trial never touches the account's state
// store. TRIAL_VARIANT=b changes one env var, to see what a config change does to the volume.
//
//   docker volume create executor-trial-data
//   pnpm exec alchemy deploy --config stack.ts --stage trial --yes
//   TRIAL_VARIANT=b pnpm exec alchemy deploy --config stack.ts --stage trial --yes
//   pnpm exec alchemy destroy --config stack.ts --stage trial --yes

import * as Docker from "@alchemy.run/docker";
import * as Alchemy from "alchemy";
import { Effect } from "effect";

// executor-selfhost 2.0.0-beta.53, the multi-arch index digest (same as `:beta` on 2026-11-15).
const image =
  "ghcr.io/usefulsoftwareco/executor-selfhost@sha256:bd3256d2d82dbd03f2add9b402137045c5e88f0a831087c11c1a8570173f5b86";

const variant = process.env.TRIAL_VARIANT ?? "a";

export default Alchemy.Stack(
  "CairnHomeTrial",
  {
    providers: Docker.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const executor = yield* Docker.Container("ExecutorTrial", {
      name: "executor-trial",
      image,
      init: true,
      restart: "unless-stopped",
      start: true,
      stopTimeout: "30 seconds",
      ports: [{ external: "127.0.0.1:4401", internal: 4400 }],
      volumes: [{ hostPath: "executor-trial-data", containerPath: "/app/data" }],
      extraHosts: ["host.docker.internal:host-gateway"],
      environment: {
        BETTER_AUTH_URL: "http://localhost:4401",
        DO_NOT_TRACK: "1",
        EXECUTOR_APPS_ALLOW_PRIVATE_FETCH: "true",
        EXECUTOR_URL_ALLOW_HTTP_ORIGINS: '["http://host.docker.internal:3776"]',
        EXECUTOR_CATALOG_URL: "https://catalog.executor.sh/index.json",
        EXECUTOR_ENVIRONMENT: variant === "a" ? "self-host" : "self-host-trial-b",
      },
    });
    return { name: executor.name, status: executor.status, ports: executor.ports };
  })
);
