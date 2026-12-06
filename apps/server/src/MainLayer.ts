import { Layer } from "effect";

import { AppLayer, PiDurableBrain } from "./AppLayer.ts";
import type { ModelSource } from "./brain/ModelSource.ts";
import { ModelHealthLive } from "./models/ModelHealth.ts";
import { SettingsLive } from "./models/SettingsStore.ts";
import { ReachLive } from "./reach/ReachLayer.ts";

export const MainLayer = <Models>(models: Layer.Layer<ModelSource | Models>) =>
  AppLayer.pipe(
    Layer.provide(PiDurableBrain({ models })),
    Layer.provide(ModelHealthLive),
    Layer.provide(SettingsLive),
    Layer.provide(ReachLive)
  );
