import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Layer } from "effect";

import { UploadKeyFromFile } from "./attachments/UploadTokens.ts";
import { ServerConfig } from "./Config.ts";
import { DatabaseLive } from "./db/DatabaseLive.ts";
import { ExecutorLink } from "./executor/ExecutorLink.ts";
import { Identity } from "./http/Identity.ts";
import { MainLayer } from "./MainLayer.ts";
import {
  BridgeExtraProviders,
  BridgeProvider,
} from "./models/BridgeProvider.ts";
import { PiModelSource } from "./models/PiModelSource.ts";
import { observabilityLayer } from "./Observability.ts";
import { PiHost } from "./pi-host/PiHost.ts";
import { VapidKeyFromFile } from "./push/Vapid.ts";

const OwnerOnlyDataDir = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const fs = yield* FileSystem.FileSystem;

    yield* fs.makeDirectory(config.dataDir, { recursive: true });
    yield* fs.chmod(config.dataDir, 0o700);
  }).pipe(
    Effect.catchTag("PlatformError", (failure) =>
      Effect.logError(
        "the data directory could not be made owner-only; check its owner and permissions"
      ).pipe(
        Effect.annotateLogs({
          event: "data_dir_owner_only_failed",
          cause: failure.message,
        })
      )
    )
  )
);

const Models = PiModelSource.layer.pipe(
  Layer.provide(BridgeExtraProviders),
  Layer.provide(ServerConfig.layer),
  Layer.provide(NodeServices.layer),
  Layer.orDie
);

const Executor = ExecutorLink.layer.pipe(Layer.provide(DatabaseLive));

const PiTools = PiHost.layer;

const Deployed = MainLayer(Models).pipe(
  Layer.provide(PiTools),
  Layer.provide(BridgeProvider.layer),
  Layer.provide(Executor),
  Layer.provide(OwnerOnlyDataDir),
  Layer.provide(VapidKeyFromFile),
  Layer.provide(UploadKeyFromFile),
  Layer.provide(Identity.layer),
  Layer.provide(ServerConfig.layer),
  Layer.provide(NodeServices.layer),
  Layer.provide(
    observabilityLayer("json").pipe(Layer.provide(NodeServices.layer))
  )
);

NodeRuntime.runMain(Layer.launch(Deployed));
