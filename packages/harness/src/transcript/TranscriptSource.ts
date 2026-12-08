import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { Context } from "effect";
import type { Effect, Scope, Stream } from "effect";

import type { PiDurableError } from "../pi/Durable.ts";
import type { LiveDelta } from "./TranscriptHub.ts";

export class TranscriptSource extends Context.Service<
  TranscriptSource,
  {
    activeEntries(
      conversationId: ConversationId
    ): Effect.Effect<ReadonlyArray<EntryRecord>, PiDurableError>;
    appended(
      conversationId: ConversationId
    ): Effect.Effect<Stream.Stream<EntryRecord>, never, Scope.Scope>;
    liveTokens(
      conversationId: ConversationId
    ): Effect.Effect<Stream.Stream<LiveDelta>, PiDurableError, Scope.Scope>;
  }
>()("cairn/harness/transcript/TranscriptSource") {}
