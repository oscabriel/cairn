import type { ConversationId } from "@earendil-works/pi-durable";
import { Context, Effect, Layer, PubSub, Schema, Stream } from "effect";
import type { Scope } from "effect";

export const LiveToolStatus = Schema.Literals([
  "pending",
  "running",
  "sleeping",
  "waiting",
  "done",
]);

export type LiveToolStatus = typeof LiveToolStatus.Type;

export const LiveToolSlot = Schema.Struct({
  callId: Schema.String,
  name: Schema.String,
  status: LiveToolStatus,
  argsPreview: Schema.String,
});

export type LiveToolSlot = typeof LiveToolSlot.Type;

export const BackgroundCommandStatus = Schema.Literals([
  "running",
  "exited",
  "killed",
  "timed_out",
  "stopped",
  "cut_off",
  "not_started",
]);

export type BackgroundCommandStatus = typeof BackgroundCommandStatus.Type;

export const BackgroundCommandLine = Schema.Struct({
  commandId: Schema.Int,
  command: Schema.String,
  status: BackgroundCommandStatus,
  startedAt: Schema.Finite,
  endedAt: Schema.NullOr(Schema.Finite),
  exitCode: Schema.NullOr(Schema.Int),
  signal: Schema.NullOr(Schema.String),
});

export type BackgroundCommandLine = typeof BackgroundCommandLine.Type;

export const LiveDelta = Schema.Union([
  Schema.TaggedStruct("TextDelta", { text: Schema.String }),
  Schema.TaggedStruct("ThinkingDelta", { text: Schema.String }),
  Schema.TaggedStruct("ToolOutput", {
    callId: Schema.String,
    chunk: Schema.String,
  }),
  Schema.TaggedStruct("ToolSlots", { tools: Schema.Array(LiveToolSlot) }),
  Schema.TaggedStruct("Compaction", { active: Schema.Boolean }),
  Schema.TaggedStruct("Retry", {
    attempt: Schema.Int,
    maxAttempts: Schema.Int,
    delayMs: Schema.Int,
  }),
  Schema.TaggedStruct("RetryEnded", {}),
  Schema.TaggedStruct("Context", {
    usedTokens: Schema.Int,
    windowTokens: Schema.NullOr(Schema.Int),
    compactAt: Schema.NullOr(Schema.Int),
  }),
  Schema.TaggedStruct("Background", {
    commands: Schema.Array(BackgroundCommandLine),
  }),
]);

export type LiveDelta = typeof LiveDelta.Type;

export const LIVE_DELTA_CAPACITY = 4096;

interface Channel {
  readonly pubsub: PubSub.PubSub<LiveDelta>;
  subscribers: number;
}

export class TranscriptHub extends Context.Service<
  TranscriptHub,
  {
    publish(
      conversationId: ConversationId,
      delta: LiveDelta
    ): Effect.Effect<void>;
    subscribe(
      conversationId: ConversationId
    ): Effect.Effect<Stream.Stream<LiveDelta>, never, Scope.Scope>;
    readonly openChannels: Effect.Effect<number>;
  }
>()("cairn/harness/transcript/TranscriptHub") {
  static readonly layer = Layer.effect(
    TranscriptHub,
    Effect.sync(() => {
      const channels = new Map<ConversationId, Channel>();

      const channelOf = Effect.fnUntraced(function* (
        conversationId: ConversationId
      ) {
        const known = channels.get(conversationId);

        if (known !== undefined) {
          return known;
        }

        const pubsub = yield* PubSub.sliding<LiveDelta>(LIVE_DELTA_CAPACITY);
        const created: Channel = { pubsub, subscribers: 0 };

        channels.set(conversationId, created);

        return created;
      });

      const release = Effect.fnUntraced(function* (
        conversationId: ConversationId,
        channel: Channel
      ) {
        channel.subscribers -= 1;

        if (
          channel.subscribers === 0 &&
          channels.get(conversationId) === channel
        ) {
          channels.delete(conversationId);
          yield* PubSub.shutdown(channel.pubsub);
        }
      });

      const publish = Effect.fn("TranscriptHub.publish")(function* (
        conversationId: ConversationId,
        delta: LiveDelta
      ) {
        const channel = channels.get(conversationId);

        if (channel !== undefined) {
          yield* PubSub.publish(channel.pubsub, delta);
        }
      });

      const subscribe = Effect.fn("TranscriptHub.subscribe")(function* (
        conversationId: ConversationId
      ) {
        const channel = yield* Effect.acquireRelease(
          Effect.map(channelOf(conversationId), (found) => {
            found.subscribers += 1;

            return found;
          }),
          (found) => release(conversationId, found)
        );
        const subscription = yield* PubSub.subscribe(channel.pubsub);

        return Stream.fromSubscription(subscription);
      });

      return TranscriptHub.of({
        publish,
        subscribe,
        openChannels: Effect.sync(() => channels.size),
      });
    })
  );
}
