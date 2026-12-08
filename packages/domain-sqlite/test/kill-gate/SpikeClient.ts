import { request as httpRequest } from "node:http";

import * as DomainEffectUI from "@alchemy.run/domain/EffectUI";
import { NodeHttpClient } from "@effect/platform-node";
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Ref,
  Stream,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { Socket } from "effect/socket";
import { Query } from "effect/ui";

import {
  AuthDescriptor,
  DOMAIN_PATH,
  PairResponse,
  WsTicketResponse,
} from "./SpikeAuth.ts";
import { CairnSpikeApi } from "./SpikeModel.ts";
import type { ThreadApprovals, ThreadId } from "./SpikeModel.ts";

export const PWA_ORIGIN = "https://pwa.example.test";

export const Http = NodeHttpClient.layerUndici;

export const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(Effect.provide(Http));

export const bearer = (token: string) => ({
  authorization: `Bearer ${token}`,
  origin: PWA_ORIGIN,
});

export const SpikeUi = DomainEffectUI.make(CairnSpikeApi);

const WEBSOCKET_KEY = "dGhlIHNhbXBsZSBub25jZQ==";

export const upgradeStatus = (url: string) =>
  Effect.callback<number>((resume) => {
    const request = httpRequest(url.replace(/^ws/u, "http"), {
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": WEBSOCKET_KEY,
        origin: PWA_ORIGIN,
      },
    });

    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resume(Effect.succeed(response.statusCode ?? 101));
    });
    request.on("response", (response) => {
      response.resume();
      resume(Effect.succeed(response.statusCode ?? 0));
    });
    request.on("error", (error) => {
      resume(Effect.die(error));
    });
    request.end();

    return Effect.sync(() => {
      request.destroy();
    });
  });

export const crossOriginHttp = (token: string) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return HttpClient.mapRequest(
        client,
        HttpClientRequest.setHeaders(bearer(token))
      );
    })
  ).pipe(Layer.provide(Http));

export const issueWsTicket = (baseUrl: string, token: string) =>
  send(
    HttpClientRequest.post(`${baseUrl}/api/auth/ws-ticket`, {
      headers: bearer(token),
    })
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(WsTicketResponse))
  );

export class SocketTickets extends Context.Service<
  SocketTickets,
  Ref.Ref<ReadonlyArray<string>>
>()("cairn/domain-sqlite/kill-gate/SocketTickets") {}

type SocketListener = (event: Socket.WebSocketEvent) => void;

type SocketEventType = "open" | "message" | "error" | "close";

const CONNECTING = 0;

const OPEN = 1;

const CLOSED = 3;

const ticketedUrl = (url: string, ticket: string) => {
  const dialed = new URL(url);

  dialed.searchParams.set("ticket", ticket);

  return dialed.toString();
};

interface TicketRequest {
  readonly granted: (ticket: string) => void;
  readonly refused: (reason: string) => void;
}

const ticketedSocket = (
  url: string,
  requestTicket: (request: TicketRequest) => void
): Socket.WebSocketLike => {
  const listeners = new Map<SocketEventType, Map<SocketListener, boolean>>();
  let inner: WebSocket | undefined;
  let state = CONNECTING;
  let closing: { readonly code?: number; readonly reason?: string } | undefined;

  const emit = (type: SocketEventType, event: Socket.WebSocketEvent) => {
    for (const [listener, once] of listeners.get(type) ?? []) {
      if (once) {
        listeners.get(type)?.delete(listener);
      }

      listener(event);
    }
  };

  const refuse = (reason: string) => {
    state = CLOSED;
    emit("error", { type: "error" });
    emit("close", { type: "close", code: 1006, reason });
  };

  const dial = (granted: string) => {
    if (closing !== undefined) {
      refuse("closed before the ticket arrived");

      return;
    }

    const socket = new globalThis.WebSocket(ticketedUrl(url, granted));

    socket.binaryType = "arraybuffer";
    inner = socket;
    socket.addEventListener("open", (event) => {
      state = OPEN;
      emit("open", event);
    });
    socket.addEventListener("message", (event) => {
      emit("message", event);
    });
    socket.addEventListener("error", (event) => {
      emit("error", event);
    });
    socket.addEventListener("close", (event) => {
      state = CLOSED;
      emit("close", event);
    });
  };

  requestTicket({ granted: dial, refused: refuse });

  return {
    get readyState() {
      return inner === undefined ? state : inner.readyState;
    },
    addEventListener: (type, listener, options) => {
      const held = listeners.get(type) ?? new Map<SocketListener, boolean>();

      held.set(listener, options?.once === true);
      listeners.set(type, held);
    },
    removeEventListener: (type, listener) => {
      listeners.get(type)?.delete(listener);
    },
    close: (code, reason) => {
      closing = {
        ...(code === undefined ? {} : { code }),
        ...(reason === undefined ? {} : { reason }),
      };
      inner?.close(code, reason);
    },
    send: (data) => {
      if (inner === undefined) {
        throw new globalThis.Error("the socket is not open yet");
      }

      inner.send(data);
    },
  };
};

export const ticketWebSocket = (baseUrl: string, token: string) =>
  Layer.effect(
    Socket.WebSocketConstructor,
    Effect.gen(function* () {
      const tickets = yield* SocketTickets;
      const fork = Effect.runForkWith(yield* Effect.context());
      const granted = issueWsTicket(baseUrl, token).pipe(
        Effect.tap(({ ticket }) =>
          Ref.update(tickets, (seen) => [...seen, ticket])
        ),
        Effect.map(({ ticket }) => ticket)
      );

      return (url: string, options?: Socket.WebSocketConstructorOptions) => {
        if (options !== undefined) {
          throw new TypeError(
            "a browser WebSocket takes no handshake headers or options"
          );
        }

        return ticketedSocket(url, (request) => {
          fork(
            granted.pipe(
              Effect.matchCause({
                onSuccess: request.granted,
                onFailure: (cause) => {
                  request.refused(`no ticket: ${Cause.pretty(cause)}`);
                },
              })
            )
          );
        });
      };
    })
  ).pipe(
    Layer.provideMerge(
      Layer.effect(SocketTickets, Ref.make<ReadonlyArray<string>>([]))
    )
  );

export const uiFor = (baseUrl: string, token: string) =>
  SpikeUi.layer.pipe(
    Layer.provide(
      Layer.succeed(DomainEffectUI.CommandHeaders, {
        get: () => Effect.succeed(bearer(token)),
      })
    ),
    Layer.provideMerge(
      CairnSpikeApi.layerClientWebSocket(`${baseUrl}${DOMAIN_PATH}`)
    ),
    Layer.provideMerge(Query.layer()),
    Layer.provideMerge(
      Layer.mergeAll(crossOriginHttp(token), ticketWebSocket(baseUrl, token))
    )
  );

export const viewOf = (baseUrl: string, token: string, threadId: ThreadId) =>
  CairnSpikeApi.clientHttp(`${baseUrl}${DOMAIN_PATH}`).pipe(
    Effect.flatMap((api) => api.ThreadApprovalsView.get(threadId)),
    Effect.scoped,
    Effect.provide(crossOriginHttp(token)),
    Effect.orDie
  );

const LIVE_POLL = Duration.millis(10);

export interface LiveApprovals {
  readonly pushes: Effect.Effect<ReadonlyArray<ThreadApprovals>>;
  readonly until: (
    check: (state: ThreadApprovals) => boolean,
    what: string,
    limit: Duration.Duration
  ) => Effect.Effect<ThreadApprovals>;
}

export const watchApprovals = Effect.fnUntraced(function* (threadId: ThreadId) {
  const pushes = yield* Ref.make<ReadonlyArray<ThreadApprovals>>([]);
  const failures = yield* Ref.make<ReadonlyArray<string>>([]);

  const record = (
    result: AsyncResult.AsyncResult<
      DomainEffectUI.Snapshot<ThreadApprovals>,
      unknown
    >
  ) => {
    if (AsyncResult.isSuccess(result)) {
      return Option.match(result.value.state, {
        onNone: () => Effect.void,
        onSome: (state) => Ref.update(pushes, (seen) => [...seen, state]),
      });
    }

    if (AsyncResult.isFailure(result)) {
      return Ref.update(failures, (seen) => [
        ...seen,
        Cause.pretty(result.cause),
      ]);
    }

    return Effect.void;
  };

  yield* SpikeUi.ThreadApprovalsView.changes({ key: threadId }).pipe(
    Stream.runForEach(record),
    Effect.forkScoped
  );

  const until = Effect.fnUntraced(function* (
    check: (state: ThreadApprovals) => boolean,
    what: string,
    limit: Duration.Duration
  ) {
    const deadline =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(limit);

    for (;;) {
      const seen = (yield* Ref.get(pushes)).findLast(() => true);

      if (seen !== undefined && check(seen)) {
        return seen;
      }

      if ((yield* Clock.currentTimeMillis) > deadline) {
        return yield* Effect.die(
          `the live ThreadApprovalsView never pushed ${what} within ${Duration.format(limit)}; failures: ${(yield* Ref.get(failures)).join("\n")}`
        );
      }

      yield* Effect.sleep(LIVE_POLL);
    }
  });

  return { pushes: Ref.get(pushes), until } satisfies LiveApprovals;
});

export const pairWithCode = Effect.fnUntraced(function* (
  baseUrl: string,
  code: string
) {
  const descriptorResponse = yield* send(
    HttpClientRequest.get(`${baseUrl}/api/auth/descriptor`, {
      headers: { origin: PWA_ORIGIN },
    })
  );
  const descriptor =
    yield* HttpClientResponse.schemaBodyJson(AuthDescriptor)(
      descriptorResponse
    );
  const paired = yield* send(
    HttpClientRequest.post(`${baseUrl}/api/auth/pair`, {
      headers: { origin: PWA_ORIGIN },
    }).pipe(HttpClientRequest.bodyJsonUnsafe({ code, label: "iPhone" }))
  ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(PairResponse)));

  return { descriptor, descriptorResponse, paired };
});
