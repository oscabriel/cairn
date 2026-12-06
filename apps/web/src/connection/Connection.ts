import { Internal } from "@cairn/protocol/Errors";
import {
  CairnRpcs,
  PROTOCOL_QUERY_PARAM,
  PROTOCOL_VERSION,
} from "@cairn/protocol/Rpc";
import {
  Cause,
  Context,
  Effect,
  Layer,
  Option,
  Ref,
  Schedule,
  Schema,
} from "effect";
import type { Scope } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import type { RpcClientError } from "effect/rpc";
import { Socket } from "effect/socket";

import { layerEarlyWebSocketConstructor } from "../load/EarlySocket.ts";

export type CairnClient = RpcClient.FromGroup<
  typeof CairnRpcs,
  RpcClientError.RpcClientError
>;

export class ConnectionUnavailable extends Schema.TaggedError<ConnectionUnavailable>()(
  "ConnectionUnavailable",
  {}
) {}

interface ActiveConnection {
  readonly epoch: number;
  readonly client: CairnClient;
}

export class CairnConnection extends Context.Service<
  CairnConnection,
  {
    readonly get: Effect.Effect<CairnClient, ConnectionUnavailable>;
    readonly acquire: Effect.Effect<
      CairnClient,
      ConnectionUnavailable,
      Scope.Scope
    >;
    readonly set: (epoch: number, client: CairnClient) => Effect.Effect<void>;
    readonly clear: (epoch: number) => Effect.Effect<void>;
  }
>()("cairn/web/CairnConnection") {
  static readonly get: Effect.Effect<
    CairnClient,
    ConnectionUnavailable,
    CairnConnection
  > = CairnConnection.use((service) => service.get);

  static readonly layer: Layer.Layer<CairnConnection> = Layer.effect(
    CairnConnection,
    Effect.map(
      Ref.make<Option.Option<ActiveConnection>>(Option.none()),
      (ref) =>
        CairnConnection.of({
          acquire: Effect.suspend(() => acquireClient),
          get: Effect.flatMap(Ref.get(ref), (current) =>
            Option.match(current, {
              onNone: () => Effect.fail(new ConnectionUnavailable()),
              onSome: ({ client }) => Effect.succeed(client),
            })
          ),
          set: (epoch, client) =>
            Ref.update(ref, (current) =>
              Option.exists(current, (active) => active.epoch > epoch)
                ? current
                : Option.some({ epoch, client })
            ),
          clear: (epoch) =>
            Ref.update(ref, (current) =>
              Option.exists(current, (active) => active.epoch === epoch)
                ? Option.none()
                : current
            ),
        })
    )
  );

  static readonly layerWith = (
    client: CairnClient
  ): Layer.Layer<CairnConnection> =>
    Layer.succeed(
      CairnConnection,
      CairnConnection.of({
        acquire: Effect.succeed(client),
        get: Effect.succeed(client),
        set: () => Effect.void,
        clear: () => Effect.void,
      })
    );

  static readonly layerDisconnected: Layer.Layer<CairnConnection> =
    Layer.succeed(
      CairnConnection,
      CairnConnection.of({
        acquire: Effect.fail(new ConnectionUnavailable()),
        get: Effect.fail(new ConnectionUnavailable()),
        set: () => Effect.void,
        clear: () => Effect.void,
      })
    );
}

export const socketUrl = (origin: string): string => {
  const url = new URL("/ws", origin);

  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set(PROTOCOL_QUERY_PARAM, String(PROTOCOL_VERSION));

  return url.toString();
};

const ProtocolLive = RpcClient.layerProtocolSocket({
  retryPolicy: Schedule.recurs(0),
  pingInterval: "3 seconds",
  pingTimeout: "8 seconds",
}).pipe(
  Layer.provide(
    Socket.layerWebSocket(Effect.sync(() => socketUrl(location.origin)))
  ),
  Layer.provide(layerEarlyWebSocketConstructor),
  Layer.provide(RpcSerialization.layerJson)
);

export const BRAIN_INTERNAL_TEXT =
  "The brain answered with an internal error. Reload if it keeps happening.";

export const CUT_OFF_TEXT =
  "The connection dropped before Cairn answered. Try again once it is back.";

export class CutOff extends Schema.TaggedError<CutOff>()("CutOff", {
  message: Schema.String,
}) {}

export const withBoundary = <A, E, R>(
  call: Effect.Effect<A, E, R>
): Effect.Effect<A, E | Internal | CutOff, R> =>
  call.pipe(
    Effect.catchDefect(() =>
      Effect.fail(new Internal({ message: BRAIN_INTERNAL_TEXT }))
    ),
    Effect.catchCauseIf(Cause.hasInterruptsOnly, () =>
      Effect.fail(new CutOff({ message: CUT_OFF_TEXT }))
    )
  );

const acquireClient = Effect.gen(function* () {
  const context = yield* Layer.build(ProtocolLive);

  return yield* RpcClient.make(CairnRpcs).pipe(Effect.provide(context));
});
