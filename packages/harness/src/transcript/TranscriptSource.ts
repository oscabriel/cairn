import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { Context } from "effect";
import type { Effect, Scope, Stream } from "effect";

import type { PiDurableError } from "../pi/Durable.ts";
import type { LiveDelta } from "./TranscriptHub.ts";
import type { QueuedRow } from "./TranscriptQueue.ts";

export interface LiveJoin {
  readonly caughtUp: ReadonlyArray<LiveDelta>;
  readonly deltas: Stream.Stream<LiveDelta>;
}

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
    ): Effect.Effect<LiveJoin, PiDurableError, Scope.Scope>;
    queue(
      conversationId: ConversationId
    ): Effect.Effect<
      Stream.Stream<ReadonlyArray<QueuedRow>>,
      PiDurableError,
      Scope.Scope
    >;
  }
>()("cairn/harness/transcript/TranscriptSource") {}
