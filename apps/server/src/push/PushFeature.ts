import { Layer } from "effect";

import type { CairnFeature } from "../brain/Feature.ts";
import { ExecutorSignInPush } from "./ExecutorSignInPush.ts";
import { PushHandlers } from "./PushHandlers.ts";

export const PushFeature = {
  name: "push",
  extensionSources: [],
  extensionLayer: Layer.empty,
  documents: [],
  answered: [],
  steer: [],
  holdWakes: [],
  bootRepairs: [],
  closeHooks: [],
  reactors: [],
  keptWaits: { kinds: [], tools: [] },
  handlers: PushHandlers,
  harnessLayer: Layer.empty,
  appLayer: ExecutorSignInPush,
} satisfies CairnFeature;
