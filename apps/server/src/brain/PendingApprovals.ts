import type { ConversationId } from "@earendil-works/pi-durable";
import type { Effect } from "effect";
import { Context } from "effect";

import type { HarnessError } from "./HarnessSeam.ts";

export class PendingApprovals extends Context.Service<
  PendingApprovals,
  {
    readonly conversations: Effect.Effect<
      ReadonlySet<ConversationId>,
      HarnessError
    >;
  }
>()("cairn/server/brain/PendingApprovals") {}
