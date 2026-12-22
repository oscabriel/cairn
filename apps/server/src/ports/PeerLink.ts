import { BRAIN_KEY } from "@cairn/domain/Ids";
import type { BrainId } from "@cairn/domain/Ids";
import { SettingsView } from "@cairn/domain/views/SettingsView";
import { AuthDescriptor } from "@cairn/domain/wire/Access";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import { peerToken } from "../auth/Tokens.ts";
import { BrainConfig } from "../config/BrainConfig.ts";
import { DomainAccess } from "../model/DomainAccess.ts";

export const PeerLinkFailure = Schema.Literals([
  "not_linked",
  "no_secret",
  "unreachable",
  "unauthorized",
  "bad_response",
]);

export type PeerLinkFailure = typeof PeerLinkFailure.Type;

export class PeerLinkError extends Schema.TaggedError<PeerLinkError>()(
  "PeerLinkError",
  {
    message: Schema.String,
    reason: PeerLinkFailure,
    retryable: Schema.Boolean,
  }
) {}

export interface PeerTarget {
  readonly brainId: BrainId;
  readonly baseUrl: string;
  readonly token: Redacted.Redacted;
}

export const DOMAIN_PATH = "/api/domain";

export const trimBase = (baseUrl: string): string =>
  baseUrl.replace(/\/+$/u, "");

const unreachable = (what: string) => (cause: unknown) =>
  new PeerLinkError({
    message: `The peer brain could not be reached while ${what}: ${String(cause)}. Check its URL and that it is running.`,
    reason: "unreachable",
    retryable: true,
  });

export const bearerClient = (token: Redacted.Redacted) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    return HttpClient.mapRequest(
      client,
      HttpClientRequest.bearerToken(Redacted.value(token))
    );
  });

export const httpWithBearer = (token: Redacted.Redacted) =>
  Layer.effect(HttpClient.HttpClient, bearerClient(token)).pipe(
    Layer.provide(FetchHttpClient.layer)
  );

const statusFailure = (status: number, what: string) =>
  new PeerLinkError({
    message: `The peer brain answered ${String(status)} while ${what}. Link the peer again if its credentials changed.`,
    reason: status === 401 || status === 403 ? "unauthorized" : "bad_response",
    retryable: status >= 500,
  });

export const probeDescriptor = Effect.fn("PeerLink.probeDescriptor")(function* (
  baseUrl: string
) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .execute(HttpClientRequest.get(`${trimBase(baseUrl)}/api/auth/descriptor`))
    .pipe(Effect.mapError(unreachable("reading its descriptor")));

  if (response.status !== 200) {
    return yield* statusFailure(response.status, "reading its descriptor");
  }

  return yield* HttpClientResponse.schemaBodyJson(AuthDescriptor)(
    response
  ).pipe(
    Effect.mapError(
      () =>
        new PeerLinkError({
          message:
            "The peer brain's descriptor was not a Cairn descriptor. Check the URL points at a Cairn brain.",
          reason: "bad_response",
          retryable: false,
        })
    )
  );
});

export const postJson = Effect.fn("PeerLink.postJson")(function* (
  url: string,
  body: unknown,
  token: Option.Option<Redacted.Redacted>,
  what: string
) {
  const client = yield* HttpClient.HttpClient;
  const request = HttpClientRequest.post(url).pipe(
    HttpClientRequest.bodyJsonUnsafe(body),
    (built) =>
      Option.match(token, {
        onNone: () => built,
        onSome: (secret) =>
          HttpClientRequest.bearerToken(built, Redacted.value(secret)),
      })
  );
  const response = yield* client
    .execute(request)
    .pipe(Effect.mapError(unreachable(what)));

  if (response.status < 200 || response.status >= 300) {
    return yield* statusFailure(response.status, what);
  }

  return yield* response.json.pipe(
    Effect.mapError(
      () =>
        new PeerLinkError({
          message: `The peer brain sent a body that was not JSON while ${what}.`,
          reason: "bad_response",
          retryable: false,
        })
    )
  );
});

export class PeerLink extends Context.Service<
  PeerLink,
  {
    target(brainId: BrainId): Effect.Effect<PeerTarget, PeerLinkError>;
    tokenFor(secret: string): Redacted.Redacted;
  }
>()("cairn/server/ports/PeerLink") {
  static readonly layer = Layer.effect(
    PeerLink,
    Effect.gen(function* () {
      const config = yield* BrainConfig;
      const vault = yield* CredentialVault;
      const access = yield* DomainAccess;

      const tokenFor = (secret: string) =>
        Redacted.make(peerToken(config.brainId, secret));

      const target = Effect.fn("PeerLink.target")(function* (brainId: BrainId) {
        const settings = yield* access
          .run(
            Effect.gen(function* () {
              const view = yield* SettingsView;

              return yield* view.get(BRAIN_KEY);
            })
          )
          .pipe(Effect.mapError(unreachable("reading the peer list")));
        const linked = Option.flatMap(settings, (current) =>
          Option.fromUndefinedOr(
            current.peers.find(
              (line) => line.brainId === brainId && line.peer._tag === "Linked"
            )
          )
        );

        if (Option.isNone(linked) || linked.value.peer._tag !== "Linked") {
          return yield* new PeerLinkError({
            message: `Brain ${brainId} is not a linked peer. Link it from Settings first.`,
            reason: "not_linked",
            retryable: false,
          });
        }

        const secret = yield* vault.peer(brainId);

        if (Option.isNone(secret)) {
          return yield* new PeerLinkError({
            message: `This brain holds no secret for peer ${brainId}. Link the peer again.`,
            reason: "no_secret",
            retryable: false,
          });
        }

        return {
          brainId,
          baseUrl: trimBase(linked.value.peer.baseUrl),
          token: tokenFor(Redacted.value(secret.value.bearerToken)),
        };
      });

      return PeerLink.of({ target, tokenFor });
    })
  );
}

export const WhoAmIResponse = Schema.Struct({
  brainId: Schema.String,
  name: Schema.String,
  actor: Schema.Struct({
    _tag: Schema.String,
    brainId: Schema.optionalKey(Schema.String),
  }),
});

export const probePeer = Effect.fn("PeerLink.probePeer")(function* (
  baseUrl: string,
  token: Option.Option<Redacted.Redacted>
) {
  const descriptor = yield* probeDescriptor(baseUrl);

  if (Option.isNone(token)) {
    return { descriptor, actor: Option.none<typeof WhoAmIResponse.Type>() };
  }

  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .execute(
      HttpClientRequest.get(`${trimBase(baseUrl)}/api/auth/whoami`).pipe(
        HttpClientRequest.bearerToken(Redacted.value(token.value))
      )
    )
    .pipe(Effect.mapError(unreachable("checking the peer token")));

  if (response.status !== 200) {
    return yield* statusFailure(response.status, "checking the peer token");
  }

  const actor = yield* HttpClientResponse.schemaBodyJson(WhoAmIResponse)(
    response
  ).pipe(
    Effect.mapError(
      () =>
        new PeerLinkError({
          message: "The peer brain's whoami answer was not understood.",
          reason: "bad_response",
          retryable: false,
        })
    )
  );

  return { descriptor, actor: Option.some(actor) };
});
