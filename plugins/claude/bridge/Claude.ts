import { realpath } from "node:fs/promises";

import type { Message, Provider } from "@earendil-works/pi-ai";
import {
  Cause,
  Clock,
  Context,
  Effect,
  FiberSet,
  Layer,
  Option,
  PubSub,
  RcMap,
  Ref,
  Stream,
} from "effect";

import { ClaudeAccount } from "./ClaudeAccount.ts";
import { openConversation } from "./ClaudeConversation.ts";
import type { RateLimitInfo } from "./ClaudeEvents.ts";
import {
  ABORTED_TEXT,
  BRIDGE_FAILED_TEXT,
  CAPACITY_TEXT,
  realAbortOf,
} from "./ClaudeGuards.ts";
import { claudeModels } from "./ClaudeModels.ts";
import { ClaudeOneShot } from "./ClaudeOneShot.ts";
import { placeQuestion, readPlace } from "./ClaudePlace.ts";
import type { ClaudeCall } from "./ClaudeProvider.ts";
import { claudeProvider } from "./ClaudeProvider.ts";
import { ClaudeSdk } from "./ClaudeSdk.ts";
import { ClaudeSettings } from "./ClaudeSettings.ts";
import { ClaudeSlots } from "./ClaudeSlots.ts";
import { emptyUsage } from "./ClaudeTokens.ts";

export const PLACES_KEPT = 500;

const RELEASED_KEPT = 500;

export interface ConversationNote {
  readonly cwd: string;
  readonly threadId: Option.Option<string>;
}

export interface OfferedSlot {
  readonly sessionId: string;
  readonly threadId: Option.Option<string>;
  readonly waiting: boolean;
}

export class Claude extends Context.Service<
  Claude,
  {
    readonly provider: Provider;
    noteConversation(
      sessionId: string,
      note: ConversationNote
    ): Effect.Effect<void>;
    abortConversation(
      sessionId: string,
      stoppedAt: number
    ): Effect.Effect<void>;
    readonly beginClosing: Effect.Effect<void>;
    readonly rateLimits: Stream.Stream<RateLimitInfo>;
    readonly offered: Stream.Stream<OfferedSlot>;
    hasChild(sessionId: string): Effect.Effect<boolean>;
  }
>()("cairn/bridge/Claude") {
  static readonly layerNoDeps = Layer.effect(
    Claude,
    Effect.gen(function* () {
      const slots = yield* ClaudeSlots;
      const account = yield* ClaudeAccount;
      const oneShot = yield* ClaudeOneShot;
      const settings = yield* ClaudeSettings;
      const clock = yield* Clock.Clock;

      const places = yield* Ref.make<ReadonlyMap<string, ConversationNote>>(
        new Map()
      );

      const released = yield* Ref.make<ReadonlySet<string>>(new Set());

      const closing = yield* Ref.make(false);
      const readings = yield* PubSub.unbounded<RateLimitInfo>();
      const run = yield* FiberSet.makeRuntime();
      const services = yield* Effect.context();

      const placeOf = (sessionId: string) =>
        Effect.map(Ref.get(places), (all) => ({
          cwd: Option.getOrElse(
            Option.fromNullishOr(all.get(sessionId)?.cwd),
            () => settings.fallbackCwd
          ),
        }));

      const noteConversation = Effect.fn("Claude.noteConversation")(function* (
        sessionId: string,
        note: ConversationNote
      ) {
        const cwd = yield* Effect.tryPromise(
          async () => await realpath(note.cwd)
        ).pipe(Effect.orElseSucceed(() => note.cwd));

        yield* Ref.update(places, (all) => {
          const next = new Map(all);

          next.delete(sessionId);
          next.set(sessionId, { cwd, threadId: note.threadId });

          for (const key of next.keys()) {
            if (next.size <= PLACES_KEPT) {
              break;
            }

            next.delete(key);
          }

          return next;
        });
      });

      const forgetPlace = (sessionId: string) =>
        Ref.update(
          places,
          (all) => new Map([...all].filter(([key]) => key !== sessionId))
        );

      const conversations = yield* RcMap.make({
        lookup: (sessionId: string) =>
          openConversation({
            piSessionId: sessionId,
            place: placeOf(sessionId),
            closing: Ref.get(closing),
            onRateLimit: (info) =>
              Effect.asVoid(PubSub.publish(readings, info)),
            runCallback: (effect) => {
              run(effect);
            },
            release: (toolUseIds) =>
              Ref.update(released, (all) => {
                const next = [...all, ...toolUseIds];

                return new Set(next.slice(-RELEASED_KEPT));
              }),
            released: Ref.get(released),
          }),
        idleTimeToLive: settings.idleTimeToLive,
        capacity: settings.liveChildren,
      });

      const usage = yield* Ref.make(
        new Map<string, { readonly inFlight: number; readonly at: number }>()
      );

      const touch = (sessionId: string, delta: number) =>
        Effect.gen(function* () {
          const live = new Set(yield* RcMap.keys(conversations));

          yield* Ref.update(usage, (all) => {
            const next = new Map<
              string,
              { readonly inFlight: number; readonly at: number }
            >();

            for (const [key, entry] of all) {
              if (entry.inFlight > 0 || live.has(key)) {
                next.set(key, entry);
              }
            }

            next.set(sessionId, {
              inFlight: (all.get(sessionId)?.inFlight ?? 0) + delta,
              at: clock.currentTimeMillisUnsafe(),
            });

            return next;
          });
        });

      const evictIdle = Effect.gen(function* () {
        const all = yield* Ref.get(usage);
        const keys = [...(yield* RcMap.keys(conversations))];

        const idle = keys
          .filter((key) => (all.get(key)?.inFlight ?? 0) === 0)
          .toSorted((a, b) => (all.get(a)?.at ?? 0) - (all.get(b)?.at ?? 0));

        const oldest = idle.at(0);

        if (oldest === undefined) {
          return false;
        }

        yield* RcMap.invalidate(conversations, oldest);
        yield* Ref.update(usage, (current) => {
          const next = new Map(current);

          next.delete(oldest);

          return next;
        });

        return true;
      });

      const failSink = (
        sink: Parameters<ClaudeCall>[3],
        model: Parameters<ClaudeCall>[0],
        text: string
      ) =>
        Effect.sync(() => {
          sink.push({
            type: "error",
            reason: "error",
            error: {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: emptyUsage(),
              stopReason: "error",
              errorMessage: text,
              timestamp: clock.currentTimeMillisUnsafe(),
            },
          });
          sink.end();
        });

      const abortedSink = (
        sink: Parameters<ClaudeCall>[3],
        model: Parameters<ClaudeCall>[0]
      ) =>
        Effect.sync(() => {
          sink.push({
            type: "error",
            reason: "aborted",
            error: {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: emptyUsage(),
              stopReason: "aborted",
              errorMessage: ABORTED_TEXT,
              timestamp: clock.currentTimeMillisUnsafe(),
            },
          });
          sink.end();
        });

      const handle = (
        ...[model, context, options, sink]: Parameters<ClaudeCall>
      ) =>
        Effect.gen(function* () {
          const messages: ReadonlyArray<Message> = context.messages;
          const reasoning = Option.fromNullishOr(options?.reasoning);
          const signal = Option.fromNullishOr(options?.signal);

          const sessionId = options?.sessionId;

          if (sessionId !== undefined) {
            const answered = yield* Effect.promise(
              async () =>
                await options?.onPayload?.(placeQuestion(sessionId), model)
            );

            yield* Option.match(readPlace(answered), {
              onNone: () => Effect.void,
              onSome: ({ cwd }) =>
                cwd === null
                  ? forgetPlace(sessionId)
                  : noteConversation(sessionId, {
                      cwd,
                      threadId: Option.none(),
                    }),
            });
          }

          if (options?.cacheRetention === "none" || sessionId === undefined) {
            const place = yield* placeOf(sessionId ?? "");

            yield* Effect.scoped(
              Effect.gen(function* () {
                const permitted = yield* Effect.raceFirst(
                  Effect.as(slots.takeOneShot, true),
                  Effect.as(realAbortOf(signal), false)
                );

                if (!permitted) {
                  yield* abortedSink(sink, model);

                  return;
                }

                yield* oneShot.run(
                  {
                    model,
                    messages,
                    reasoning,
                    signal,
                    cwd: place.cwd,
                    startedAt: clock.currentTimeMillisUnsafe(),
                  },
                  sink
                );
              })
            );

            return;
          }

          const converse = Effect.acquireUseRelease(
            touch(sessionId, 1),
            () =>
              Effect.scoped(
                Effect.gen(function* () {
                  const conversation = yield* RcMap.get(
                    conversations,
                    sessionId
                  );

                  yield* conversation.call({
                    model,
                    messages,
                    reasoning,
                    signal,
                    sink,
                  });
                })
              ),
            () => touch(sessionId, -1)
          );

          yield* converse.pipe(
            Effect.catchIf(Cause.isExceededCapacityError, (error) =>
              Effect.flatMap(evictIdle, (freed) =>
                freed ? converse : Effect.fail(error)
              )
            ),
            Effect.catchIf(Cause.isExceededCapacityError, () =>
              failSink(sink, model, CAPACITY_TEXT)
            )
          );
        });

      const call: ClaudeCall = (model, context, options, sink) => {
        run(
          handle(model, context, options, sink).pipe(
            Effect.onError((cause) =>
              Effect.andThen(
                Cause.hasInterruptsOnly(cause)
                  ? Effect.void
                  : Effect.logError("claude call failed").pipe(
                      Effect.annotateLogs({ cause: Cause.pretty(cause) })
                    ),
                failSink(sink, model, BRIDGE_FAILED_TEXT)
              )
            )
          )
        );
      };

      const abortConversation = Effect.fn("Claude.abortConversation")(
        function* (sessionId: string, stoppedAt: number) {
          const known = yield* RcMap.has(conversations, sessionId);

          if (known) {
            yield* Effect.scoped(
              Effect.flatMap(
                RcMap.get(conversations, sessionId),
                (conversation) => conversation.stop(stoppedAt)
              )
            ).pipe(Effect.ignore);
          }
        }
      );

      const hasChild = Effect.fn("Claude.hasChild")(function* (
        sessionId: string
      ) {
        const known = yield* RcMap.has(conversations, sessionId);

        if (!known) {
          return false;
        }

        return yield* Effect.scoped(
          Effect.flatMap(
            RcMap.get(conversations, sessionId),
            (conversation) => conversation.alive
          )
        ).pipe(Effect.orElseSucceed(() => false));
      });

      const provider = claudeProvider(
        claudeModels(settings.catalog, settings.longContext),
        call,
        async () => await Effect.runPromiseWith(services)(account.login)
      );

      yield* Effect.logInfo("claude bridge ready").pipe(
        Effect.annotateLogs({ slots: yield* slots.size })
      );

      return Claude.of({
        provider,
        noteConversation,
        abortConversation,
        beginClosing: Ref.set(closing, true),
        rateLimits: Stream.fromPubSub(readings),
        offered: slots.waits.pipe(
          Stream.mapEffect((wait) =>
            Effect.map(Ref.get(places), (all) => ({
              sessionId: wait.sessionId,
              threadId: Option.flatMap(
                Option.fromNullishOr(all.get(wait.sessionId)),
                (note) => note.threadId
              ),
              waiting: wait.waiting,
            }))
          )
        ),
        hasChild,
      });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide([
      ClaudeSdk.layer,
      ClaudeSlots.layer,
      ClaudeAccount.layer,
      ClaudeOneShot.layer,
    ])
  );

  static readonly layerTest = this.layerNoDeps.pipe(
    Layer.provide([
      ClaudeSdk.layerTest,
      ClaudeSlots.layer,
      ClaudeAccount.layer,
      ClaudeOneShot.layer,
    ])
  );
}
