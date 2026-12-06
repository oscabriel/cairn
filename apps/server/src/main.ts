import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Layer } from "effect";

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
import { OAuthStore } from "./models/OAuthStore.ts";
import { PiModelSource } from "./models/PiModelSource.ts";
import { observabilityLayer } from "./Observability.ts";
import { PiHost } from "./pi-host/PiHost.ts";
import { VapidKeyFromFile } from "./push/Vapid.ts";
import { PorchClient } from "./reach/PorchClient.ts";
import { portalSettingsLayer } from "./reach/Portals.ts";
import { PortalUnits } from "./reach/PortalUnits.ts";

const OAuth = OAuthStore.layer.pipe(Layer.provide(DatabaseLive));

const Models = PiModelSource.layer.pipe(
  Layer.provide(BridgeExtraProviders),
  Layer.provide(OAuth),
  Layer.provide(ServerConfig.layer),
  Layer.provide(NodeServices.layer),
  Layer.orDie
);

const Executor = ExecutorLink.layer.pipe(Layer.provide(DatabaseLive));

const PiTools = PiHost.layer;

const Deployed = MainLayer(Models).pipe(
  Layer.provide(PorchClient.layer),
  Layer.provide(PortalUnits.layer),
  Layer.provide(portalSettingsLayer(process.env)),
  Layer.provide(PiTools),
  Layer.provide(BridgeProvider.layer),
  Layer.provide(Executor),
  Layer.provide(OAuth),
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
