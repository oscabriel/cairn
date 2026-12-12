import * as DomainEffectUI from "@alchemy.run/domain/EffectUI";
import { CairnApi } from "@cairn/domain/CairnApi";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { HttpClient } from "effect/http";
import { Query } from "effect/ui";

import type { BrainTarget } from "./BrainHttp.ts";
import { deviceIdOfToken } from "./DeviceKeys.ts";
import { DeviceSessions } from "./DeviceSessions.ts";
import { OptimisticSettings } from "./OptimisticSettings.ts";
import { ProvideSecret } from "./SecretCommands.ts";
import { TicketWebSocket } from "./TicketWebSocket.ts";
import type { TicketRefused } from "./TicketWebSocket.ts";

export const DOMAIN_PATH = "/api/domain";

export const CairnUi = DomainEffectUI.make(CairnApi, {
  commands: OptimisticSettings,
});

export const BrainApiTransport = Context.Reference<
  (target: BrainTarget) => ReturnType<typeof CairnApi.layerClientWebSocket>
>("cairn/web/queries/CairnUi/BrainApiTransport", {
  defaultValue: () => (target) =>
    CairnApi.layerClientWebSocket(`${target.baseUrl}${DOMAIN_PATH}`),
});

const apiClientOf = (target: BrainTarget) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const transport = yield* BrainApiTransport;

      return transport(target);
    })
  );

export const authorizationOf = (
  target: BrainTarget
): Readonly<Record<string, string>> =>
  Option.match(
    Option.filter(target.token, (token) =>
      Option.isNone(deviceIdOfToken(Redacted.value(token)))
    ),
    {
      onNone: () => ({}),
      onSome: (token) => ({
        authorization: `Bearer ${Redacted.value(token)}`,
      }),
    }
  );

export const AuthorizedHttpClient = (target: BrainTarget) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const sessions = yield* DeviceSessions;

      return sessions.client(target, client);
    })
  );

export const mountBrainUi = (
  target: BrainTarget,
  onRefused: TicketRefused = () => Effect.void
) =>
  Layer.merge(CairnUi.layer, ProvideSecret.layerFor(target)).pipe(
    Layer.provide(
      Layer.succeed(DomainEffectUI.CommandHeaders, {
        get: () => Effect.succeed(authorizationOf(target)),
      })
    ),
    Layer.provideMerge(apiClientOf(target)),
    Layer.provideMerge(Query.layer()),
    Layer.provideMerge(
      Layer.mergeAll(
        AuthorizedHttpClient(target),
        TicketWebSocket(target, onRefused)
      )
    )
  );

export type BrainServices = Layer.Success<ReturnType<typeof mountBrainUi>>;
