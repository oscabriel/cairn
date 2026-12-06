import { Layer } from "effect";

import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnFeature } from "../brain/Feature.ts";
import { BridgeCwd } from "./BridgeCwdExtension.ts";
import { bridgeClosingHook } from "./BridgeProvider.ts";
import { CodexLogin } from "./CodexLogin.ts";
import { LoginHandlers } from "./LoginHandlers.ts";
import { ModelCheckHandlers } from "./ModelCheckHandlers.ts";
import { ModelHandlers } from "./ModelHandlers.ts";
import { ModelHealthFeed } from "./ModelHealthExtension.ts";
import { ModelsTool } from "./ModelsExtension.ts";
import { ModelSpecs } from "./ModelSpecs.ts";
import { ResultTool } from "./ResultTool.ts";

export const ModelsFeature = {
  name: "models",
  extensionSources: [
    BridgeCwd.useSync((bridgeCwd) => bridgeCwd.extension),
    ModelHealthFeed.useSync((feed) => feed.extension),
    ModelsTool.useSync((models) => models.extension),
    ResultTool.useSync((results) => results.extension),
  ],
  extensionLayer: Layer.mergeAll(
    BridgeCwd.layer,
    ModelHealthFeed.layer,
    ModelsTool.layerAt(ExtensionOrder.models).pipe(
      Layer.provide(ModelSpecs.layerNoDeps)
    ),
    ResultTool.layer
  ),
  documents: [],
  answered: [],
  steer: [],
  holdWakes: [],
  bootRepairs: [],
  closeHooks: [bridgeClosingHook],
  reactors: [],
  keptWaits: { kinds: [], tools: [] },
  handlers: Layer.mergeAll(
    ModelHandlers,
    ModelCheckHandlers.pipe(Layer.provide(ModelSpecs.layerNoDeps)),
    LoginHandlers.pipe(Layer.provide(CodexLogin.layer))
  ),
  harnessLayer: Layer.empty,
  appLayer: Layer.empty,
} satisfies CairnFeature;
