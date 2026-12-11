import * as DomainEffectUI from "@alchemy.run/domain/EffectUI";
import { CairnApi } from "@cairn/domain/CairnApi";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { Query } from "effect/ui";

import type { BrainTarget } from "./BrainHttp.ts";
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
  Option.match(target.token, {
    onNone: () => ({}),
    onSome: (token) => ({ authorization: `Bearer ${Redacted.value(token)}` }),
  });

export const AuthorizedHttpClient = (target: BrainTarget) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (client) =>
      Option.match(target.token, {
        onNone: () => client,
        onSome: (token) =>
          HttpClient.mapRequest(client, HttpClientRequest.bearerToken(token)),
      })
    )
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
