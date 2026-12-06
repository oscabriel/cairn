import { Layer } from "effect";

import type { CairnFeature } from "../brain/Feature.ts";
import { SkillHandlers } from "./SkillHandlers.ts";
import { skillExtensionSources } from "./SkillsLayer.ts";

export const SkillsFeature = {
  name: "skills",
  extensionSources: skillExtensionSources,
  extensionLayer: Layer.empty,
  documents: [],
  answered: [],
  steer: [],
  holdWakes: [],
  bootRepairs: [],
  closeHooks: [],
  reactors: [],
  keptWaits: { kinds: [], tools: [] },
  handlers: SkillHandlers.layer,
  harnessLayer: Layer.empty,
  appLayer: Layer.empty,
} satisfies CairnFeature;
