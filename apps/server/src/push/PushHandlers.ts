import { InvalidInput, Unavailable } from "@cairn/protocol/Errors";
import { CairnRpcs, Viewer } from "@cairn/protocol/Rpc";
import { Effect, Layer, Option } from "effect";

import { SessionHello } from "../rpc/SessionHandlers.ts";
import { Presence } from "./Presence.ts";
import { PushSubscriptions } from "./PushSubscriptions.ts";
import type {
  PushEndpointRefused,
  PushStoreError,
} from "./PushSubscriptions.ts";
import { Vapid } from "./Vapid.ts";

const unavailable = (requestId: string) => (failure: PushStoreError) =>
  new Unavailable({
    message: failure.message,
    requestId: Option.some(requestId),
  });

const refused = (requestId: string) => (failure: PushEndpointRefused) =>
  new InvalidInput({
    message: failure.message,
    field: Option.some("endpoint"),
    requestId: Option.some(requestId),
  });

export const PushSubscribeHandler = CairnRpcs.toLayerHandler(
  "push.subscribe",
  Effect.gen(function* () {
    const subscriptions = yield* PushSubscriptions;

    return (input, { requestId }) =>
      Effect.gen(function* () {
        const viewer = yield* Viewer;

        yield* subscriptions.upsert(viewer.login, input);
      }).pipe(
        Effect.catchTags({
          PushEndpointRefused: (failure) =>
            Effect.fail(refused(String(requestId))(failure)),
          PushStoreError: (failure) =>
            Effect.fail(unavailable(String(requestId))(failure)),
        })
      );
  })
);

export const PushUnsubscribeHandler = CairnRpcs.toLayerHandler(
  "push.unsubscribe",
  Effect.gen(function* () {
    const subscriptions = yield* PushSubscriptions;

    return (input, { requestId }) =>
      subscriptions
        .remove(input.endpoint)
        .pipe(Effect.mapError(unavailable(String(requestId))));
  })
);

export const PresenceReportHandler = CairnRpcs.toLayerHandler(
  "presence.report",
  Effect.gen(function* () {
    const presence = yield* Presence;

    return (report) => presence.report(report);
  })
);

export const PushHandlers = Layer.mergeAll(
  PushSubscribeHandler,
  PushUnsubscribeHandler,
  PresenceReportHandler
);

export const SessionHelloWithPush = Layer.effect(
  SessionHello,
  Effect.gen(function* () {
    const base = yield* SessionHello;
    const vapid = yield* Vapid;

    return SessionHello.of({
      ...base,
      vapidPublicKey: Effect.succeedSome(vapid.keys.publicKey),
    });
  })
);
