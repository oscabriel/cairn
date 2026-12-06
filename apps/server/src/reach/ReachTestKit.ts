import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Duration, Effect, FileSystem, Layer } from "effect";

import { ServerConfig } from "../Config.ts";
import { Database } from "../db/Database.ts";
import { migrations } from "../db/Migrations.ts";
import { ArtifactPublisher } from "./ArtifactPublisher.ts";
import { Artifacts } from "./Artifacts.ts";
import { FakePorchLayer } from "./FakePorch.ts";
import { FakePortalUnitsLayer } from "./FakePortalUnits.ts";
import { PortalSettings } from "./Portals.ts";
import { PortalUnits } from "./PortalUnits.ts";
import { ReachServices } from "./ReachLayer.ts";

export const ReachMachine = {
  layerTest: Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "cairn-reach-test-",
      });

      return Layer.merge(
        FakePorchLayer({ domain: "example.test", artifacts: root }),
        FakePortalUnitsLayer
      );
    })
  ).pipe(Layer.provide(NodeServices.layer), Layer.orDie),

  layerFakePorch: Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "cairn-reach-porch-",
      });

      return Layer.merge(
        FakePorchLayer({ domain: "example.test", artifacts: root }),
        PortalUnits.layer
      );
    })
  ).pipe(Layer.provide(NodeServices.layer), Layer.orDie),
};

export const judgePortalSettings = (
  prefix: string,
  offset: number,
  unitPath: string
) =>
  Layer.succeed(PortalSettings, {
    unitPrefix: prefix,
    firstPort: 38_100 + offset,
    lastPort: 38_199 + offset,
    openingGrace: Duration.minutes(3),
    sweepEvery: Duration.minutes(1),
    probeEvery: Duration.millis(250),
    env: { PATH: unitPath },
  });

export const ReachServicesTest = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    const root = yield* fs.makeTempDirectoryScoped({
      prefix: "cairn-reach-data-",
    });

    return ReachServices.pipe(
      Layer.provideMerge(ReachMachine.layerTest),
      Layer.provide(Database.layerTest(migrations)),
      Layer.provide(
        ServerConfig.layerWith({ dataDir: path.join(root, "data") })
      )
    );
  })
).pipe(Layer.provide(NodeServices.layer), Layer.orDie);

export const ArtifactsTest = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    const root = yield* fs.makeTempDirectoryScoped({
      prefix: "cairn-artifacts-test-",
    });

    const artifacts = path.join(root, "artifacts");
    yield* fs.makeDirectory(artifacts);

    return Artifacts.layer.pipe(
      Layer.provide(ArtifactPublisher.layer),
      Layer.provide(FakePorchLayer({ domain: "example.test", artifacts })),
      Layer.provide(Database.layerTest(migrations)),
      Layer.provide(
        ServerConfig.layerWith({ dataDir: path.join(root, "data") })
      )
    );
  })
).pipe(Layer.provide(NodeServices.layer), Layer.orDie);
