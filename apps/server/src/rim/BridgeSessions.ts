import type { ThreadId } from "@cairn/domain/Ids";
import { Clock, Context, Effect, Layer, Option, Predicate, Ref } from "effect";

export const PROVIDER_DOC_KIND = "pi.provider";

export interface ProviderSessionChange {
  readonly type: string;
  readonly kind?: string;
  readonly record?: { readonly kind: string };
  readonly conversationId?: number | undefined;
  readonly value?: unknown;
}

export const providerSessionOf = (
  change: ProviderSessionChange
): Option.Option<{
  readonly conversationId: number;
  readonly sessionId: string;
}> => {
  if (
    change.type !== "document" ||
    change.kind !== "change" ||
    change.record?.kind !== PROVIDER_DOC_KIND ||
    change.conversationId === undefined
  ) {
    return Option.none();
  }

  const { value } = change;

  return Predicate.isObject(value) &&
    "sessionId" in value &&
    Predicate.isString(value.sessionId)
    ? Option.some({
        conversationId: change.conversationId,
        sessionId: value.sessionId,
      })
    : Option.none();
};

export class BridgeSessions extends Context.Service<
  BridgeSessions,
  {
    note(threadId: ThreadId, sessionId: string): Effect.Effect<void>;
    sessionsOf(threadId: ThreadId): Effect.Effect<ReadonlyArray<string>>;
  }
>()("cairn/server/rim/BridgeSessions") {
  static readonly layer = Layer.effect(
    BridgeSessions,
    Effect.map(
      Ref.make<ReadonlyMap<ThreadId, ReadonlySet<string>>>(new Map()),
      (sessions) =>
        BridgeSessions.of({
          note: (threadId, sessionId) =>
            Ref.update(sessions, (all) => {
              const known = all.get(threadId) ?? new Set<string>();

              if (known.has(sessionId)) {
                return all;
              }

              const next = new Map(all);

              next.set(threadId, new Set([...known, sessionId]));

              return next;
            }),
          sessionsOf: (threadId) =>
            Effect.map(Ref.get(sessions), (all) => [
              ...(all.get(threadId) ?? []),
            ]),
        })
    )
  );
}

export const abortBridgeSessions =
  (
    sessions: BridgeSessions["Service"],
    abort: (sessionId: string, stoppedAt: number) => Effect.Effect<void>
  ) =>
  (threadId: ThreadId): Effect.Effect<void> =>
    Effect.gen(function* () {
      const known = yield* sessions.sessionsOf(threadId);
      const stoppedAt = yield* Clock.currentTimeMillis;

      yield* Effect.forEach(known, (sessionId) => abort(sessionId, stoppedAt), {
        discard: true,
      });
    });
