import { parseArgs } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Layer } from "effect";

import { AppLayer, PiDurableBrain } from "./AppLayer.ts";
import { ServerConfig } from "./Config.ts";
import { DevDemo } from "./DevDemo.ts";
import { ScriptedBrain } from "./DevLayer.ts";
import { FakeExecutorLink } from "./executor/FakeExecutor.ts";
import { Identity } from "./http/Identity.ts";
import { ModelHealthLive } from "./models/ModelHealth.ts";
import { PiModelSource } from "./models/PiModelSource.ts";
import { SettingsLive } from "./models/SettingsStore.ts";
import { observabilityLayer } from "./Observability.ts";
import { PiHost } from "./pi-host/PiHost.ts";
import { ReachLive } from "./reach/ReachLayer.ts";
import { judgePortalSettings, ReachMachine } from "./reach/ReachTestKit.ts";

const { values } = parseArgs({
  options: { models: { type: "string", default: "scripted" } },
});

const App =
  values.models === "real"
    ? AppLayer.pipe(
        Layer.provide(
          PiDurableBrain({
            models: PiModelSource.layer.pipe(
              Layer.provide(ServerConfig.layerLocal),
              Layer.provide(NodeServices.layer),
              Layer.orDie
            ),
          })
        )
      )
    : DevDemo.pipe(
        Layer.provideMerge(AppLayer),
        Layer.provideMerge(ScriptedBrain)
      );

const DevLayer = App.pipe(
  Layer.provide(PiHost.layerEmpty),
  Layer.provide(ModelHealthLive),
  Layer.provide(SettingsLive),
  Layer.provide(ReachLive),
  Layer.provide(ReachMachine.layerFakePorch),
  Layer.provide(
    judgePortalSettings(
      "cairn-dev-portal-",
      100,
      process.env.PATH ?? "/usr/bin:/bin"
    )
  ),
  Layer.provide(FakeExecutorLink),
  Layer.provide(Identity.layerLoopbackOwner),
  Layer.provide(ServerConfig.layerLocal),
  Layer.provide(NodeServices.layer),
  Layer.provide(
    observabilityLayer("pretty").pipe(Layer.provide(NodeServices.layer))
  )
);

NodeRuntime.runMain(Layer.launch(DevLayer));
