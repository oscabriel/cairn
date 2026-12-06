import { Layer } from "effect";

import { SettingsStore } from "../models/SettingsStore.ts";
import { EventSink } from "./EventSink.ts";
import { ReconciledEnds } from "./ReconciledEnds.ts";
import { Settlement } from "./Settlement.ts";
import { ShellSnapshot } from "./ShellSnapshot.ts";
import { ShellStream } from "./ShellStream.ts";

export const ShellStoreLayer = ShellStream.layerNoDeps.pipe(
  Layer.provideMerge(ShellSnapshot.layerNoDeps),
  Layer.provideMerge(EventSink.layer)
);

export const ShellLayer = Settlement.layerNoDeps.pipe(
  Layer.provide(SettingsStore.layerNoDeps),
  Layer.provideMerge(ShellStoreLayer),
  Layer.provideMerge(ReconciledEnds.layer)
);
