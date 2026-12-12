import { ThreadId } from "@cairn/domain/Ids";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import { Command } from "effect/ui";

import { Navigation } from "../../domain/Navigation.ts";
import { brainOfRoute, parseRoute } from "../../domain/Route.ts";
import { ThreadCache } from "../../domain/ThreadCache.ts";
import { BrainAccess } from "../../queries/BrainAccess.ts";
import { BrainHttp } from "../../queries/BrainHttp.ts";
import {
  applySnapshot,
  emptyTranscript,
} from "../../queries/TranscriptState.ts";

export const INTENT_DELAY = Duration.millis(150);

export const DeviceNetwork = Schema.Struct({
  online: Schema.Boolean,
  saveData: Schema.Boolean,
  metered: Schema.Boolean,
});

export type DeviceNetwork = typeof DeviceNetwork.Type;

const NetworkHints = Schema.Struct({
  saveData: Schema.OptionFromOptionalKey(Schema.Boolean),
  type: Schema.OptionFromOptionalKey(Schema.String),
});

const decodeNetworkHints = Schema.decodeUnknownOption(NetworkHints);

const readDeviceNetwork = Effect.sync((): DeviceNetwork => {
  const { navigator } = globalThis;
  const hints = decodeNetworkHints(
    Predicate.hasProperty(navigator, "connection")
      ? navigator.connection
      : undefined
  );

  return {
    online: navigator.onLine,
    saveData: Option.exists(hints, (shown) =>
      Option.getOrElse(shown.saveData, () => false)
    ),
    metered: Option.exists(hints, (shown) =>
      Option.contains(shown.type, "cellular")
    ),
  };
});

export const DeviceNetworkReader = Context.Reference<
  Effect.Effect<DeviceNetwork>
>("cairn/web/features/shell/ThreadPrefetch/DeviceNetworkReader", {
  defaultValue: () => readDeviceNetwork,
});

export const allowsPrefetch = (network: DeviceNetwork): boolean =>
  network.online && !network.saveData && !network.metered;

export const makePrefetchThread = Effect.gen(function* () {
  const access = yield* BrainAccess;
  const http = yield* BrainHttp;
  const cache = yield* ThreadCache;
  const navigation = yield* Navigation;

  return Effect.fn("PrefetchThread.run")(
    function* ({ threadId }: { readonly threadId: ThreadId }) {
      const network = yield* yield* DeviceNetworkReader;
      const brainId = brainOfRoute(parseRoute(yield* navigation.current));

      if (!allowsPrefetch(network) || Option.isNone(brainId)) {
        return;
      }

      const key = { brainId: brainId.value, threadId };
      const target = yield* access.targetOf(key.brainId);
      const window = yield* http.fetchTranscriptHistory(target, key.threadId, {
        beforeOffset: Option.none(),
        limit: Option.none(),
        through: Option.none(),
      });

      if (window.items.length === 0) {
        return;
      }

      const held = yield* cache.window(key);

      yield* cache.keep(
        applySnapshot(
          Option.getOrElse(held, () => emptyTranscript(key)),
          window
        )
      );
    },
    (effect, { threadId }) =>
      effect.pipe(
        Effect.catchTags({
          BrainUnavailable: (unavailable) =>
            Effect.logDebug(
              `PrefetchThread: ${threadId} was not prefetched; the brain is ${unavailable.reason}`
            ),
          BrainRequestFailed: (failed) =>
            Effect.logDebug(
              `PrefetchThread: ${threadId} was not prefetched (${failed.reason})`
            ),
        })
      )
  );
});

export class PrefetchThread extends Command.Service<PrefetchThread>()(
  "cairn/web/PrefetchThread",
  { args: { threadId: ThreadId } }
) {
  static readonly layerNoDeps = this.toLayer(makePrefetchThread);

  static readonly layer = PrefetchThread.layerNoDeps.pipe(
    Layer.provide(ThreadCache.layer)
  );
}
