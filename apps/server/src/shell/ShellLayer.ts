import { Layer } from "effect";

import { EventSink } from "./EventSink.ts";
import { ReconciledEnds } from "./ReconciledEnds.ts";
import { ShellSnapshot } from "./ShellSnapshot.ts";
import { ShellStream } from "./ShellStream.ts";

export const ShellStoreLayer = ShellStream.layerNoDeps.pipe(
  Layer.provideMerge(ShellSnapshot.layerNoDeps),
  Layer.provideMerge(EventSink.layer)
);

export const ShellLayer = ShellStoreLayer.pipe(
  Layer.provideMerge(ReconciledEnds.layer)
);
