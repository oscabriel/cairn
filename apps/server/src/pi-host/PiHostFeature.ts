import { Layer } from "effect";

import type { CairnFeature } from "../brain/Feature.ts";
import { PiHost } from "./PiHost.ts";

export const PiHostFeature = {
  name: "pi-host",
  extensionSources: [PiHost.useSync((host) => host.extension)],
  extensionLayer: Layer.empty,
  documents: [],
  answered: [],
  steer: [],
  holdWakes: [],
  bootRepairs: [],
  closeHooks: [],
  reactors: [],
  keptWaits: { kinds: [], tools: [] },
  handlers: Layer.empty,
  harnessLayer: Layer.empty,
  appLayer: Layer.empty,
} satisfies CairnFeature;
