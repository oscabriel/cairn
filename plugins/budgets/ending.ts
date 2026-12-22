import type { AfterToolsDecision } from "@earendil-works/pi-roam/v1/worker";
import { defineTask } from "@earendil-works/pi-roam/v1/worker";

import { budgetsPlugin } from "./plugin.ts";

export const StopRun = defineTask<null, { phase: "stop" }, AfterToolsDecision>({
  name: budgetsPlugin.id("stop-run"),
  version: 1,
  initial: () => ({ phase: "stop" }),
  phases: {
    stop: async (_task, runtime, context) =>
      runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "completed", result: { terminate: true } },
        }),
        context
      ),
  },
  abort: async (_task, runtime, context) =>
    runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context
    ),
});
