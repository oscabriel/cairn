import { Layer } from "effect";

import { DatabaseLive } from "../db/DatabaseLive.ts";
import { Git } from "../git/Git.ts";
import { ArtifactPublisher } from "./ArtifactPublisher.ts";
import { Artifacts } from "./Artifacts.ts";
import { Portals } from "./Portals.ts";
import { PortalTools } from "./PortalTools.ts";
import { ReachLister } from "./ReachLister.ts";

export const ReachServices = Layer.mergeAll(
  PortalTools.layerNoDeps,
  ReachLister.layerNoDeps
).pipe(
  Layer.provideMerge(Portals.layerNoDeps),
  Layer.provideMerge(Artifacts.layer),
  Layer.provide(ArtifactPublisher.layer),
  Layer.provide(Git.layer)
);

export const ReachLive = ReachServices.pipe(Layer.provide(DatabaseLive));
