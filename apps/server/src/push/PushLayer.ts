import { Layer } from "effect";

import { Notifier } from "./Notifier.ts";
import { Presence } from "./Presence.ts";
import { PushSubscriptions } from "./PushSubscriptions.ts";
import { RequestRecords } from "./RequestRecords.ts";
import { Vapid } from "./Vapid.ts";
import { WebPush } from "./WebPush.ts";

export const PushLayer = Notifier.layerNoDeps.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      WebPush.layer,
      PushSubscriptions.layerNoDeps,
      Presence.layer,
      RequestRecords.layer
    )
  ),
  Layer.provideMerge(Vapid.layerChosen)
);
