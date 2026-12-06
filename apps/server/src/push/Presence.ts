import type { ThreadId } from "@cairn/protocol/Ids";
import type { PresenceReport } from "@cairn/protocol/Push";
import { Clock, Context, Duration, Effect, Layer, Option, Ref } from "effect";

export const PRESENCE_WINDOW = Duration.seconds(30);

interface Seen {
  readonly visible: boolean;
  readonly threadId: Option.Option<ThreadId>;
  readonly at: number;
}

export class Presence extends Context.Service<
  Presence,
  {
    report(report: PresenceReport): Effect.Effect<void>;
    isWatched(threadId: ThreadId): Effect.Effect<boolean>;
  }
>()("cairn/server/push/Presence") {
  static readonly layer = Layer.effect(
    Presence,
    Effect.gen(function* () {
      const reports = yield* Ref.make(new Map<string, Seen>());
      const window = Duration.toMillis(PRESENCE_WINDOW);

      const report = Effect.fn("Presence.report")(function* (
        input: PresenceReport
      ) {
        const now = yield* Clock.currentTimeMillis;

        yield* Ref.update(reports, (current) => {
          const next = new Map<string, Seen>();

          for (const [device, seen] of current) {
            if (now - seen.at < window) {
              next.set(device, seen);
            }
          }

          next.set(input.deviceId, {
            visible: input.visible,
            threadId: input.threadId,
            at: now,
          });

          return next;
        });
      });

      const isWatched = Effect.fn("Presence.isWatched")(function* (
        threadId: ThreadId
      ) {
        const now = yield* Clock.currentTimeMillis;
        const current = yield* Ref.get(reports);

        for (const seen of current.values()) {
          if (
            seen.visible &&
            now - seen.at < window &&
            Option.contains(seen.threadId, threadId)
          ) {
            return true;
          }
        }

        return false;
      });

      return Presence.of({ report, isWatched });
    })
  );
}
