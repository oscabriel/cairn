import {
  Conflict,
  Internal,
  InvalidInput,
  Unavailable,
} from "@cairn/protocol/Errors";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import { Effect, Layer, Option, Stream } from "effect";

import { CodexLogin } from "./CodexLogin.ts";
import { CODEX_PROVIDER } from "./CredentialStore.ts";

const notSignedInHere = (provider: string, requestId: string) =>
  new InvalidInput({
    message: `Cairn signs in only to ${CODEX_PROVIDER}, not ${provider.slice(0, 200)}. Add the provider's API key in pi instead.`,
    field: Option.some("provider"),
    requestId: Option.some(requestId),
  });

export const LoginStartHandler = CairnRpcs.toLayerHandler(
  "providers.login.start",
  Effect.gen(function* () {
    const login = yield* CodexLogin;

    return ({ provider }, { requestId }) =>
      provider === CODEX_PROVIDER
        ? login.start.pipe(
            Stream.mapError(
              (busy) =>
                new Conflict({
                  message: busy.message,
                  reason: "limit_reached",
                  requestId: Option.some(String(requestId)),
                })
            )
          )
        : Stream.fail(notSignedInHere(provider, String(requestId)));
  })
);

export const LoginCancelHandler = CairnRpcs.toLayerHandler(
  "providers.login.cancel",
  Effect.gen(function* () {
    const login = yield* CodexLogin;

    return ({ provider }) =>
      provider === CODEX_PROVIDER ? Effect.asVoid(login.cancel) : Effect.void;
  })
);

export const LogoutHandler = CairnRpcs.toLayerHandler(
  "providers.logout",
  Effect.gen(function* () {
    const login = yield* CodexLogin;

    return ({ provider }, { requestId }) =>
      provider === CODEX_PROVIDER
        ? login.logout.pipe(
            Effect.asVoid,
            Effect.mapError((failure) =>
              failure.reason === "unavailable"
                ? new Unavailable({
                    message: failure.message.slice(0, 4096),
                    requestId: Option.some(String(requestId)),
                  })
                : new Internal({
                    message: failure.message.slice(0, 4096),
                    requestId: Option.some(String(requestId)),
                  })
            )
          )
        : Effect.fail(notSignedInHere(provider, String(requestId)));
  })
);

export const LoginHandlers = Layer.mergeAll(
  LoginStartHandler,
  LoginCancelHandler,
  LogoutHandler
);
