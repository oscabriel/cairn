import { CairnRpcs } from "@cairn/protocol/Rpc";

import { UsageFeed } from "./UsageFeed.ts";

export const UsageHandlers = CairnRpcs.toLayerHandler(
  "usage.subscribe",
  UsageFeed.useSync((feed) => () => feed.snapshots)
);
