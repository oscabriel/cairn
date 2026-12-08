import { Context, Effect, FiberSet, Layer, Option, Ref } from "effect";
import { Socket } from "effect/socket";

import type { BrainRequestFailed, BrainTarget } from "./BrainHttp.ts";
import { BrainHttp } from "./BrainHttp.ts";

export const SocketDialer = Context.Reference<
  (url: string) => Socket.WebSocketLike
>("cairn/web/queries/TicketWebSocket/SocketDialer", {
  defaultValue: () => (url) => new globalThis.WebSocket(url),
});

export const TICKET_PARAM = "ticket";

export const ABNORMAL_CLOSE = 1006;

export const UNAUTHORIZED_CLOSE = 4401;

export const isAuthRefusal = (failed: BrainRequestFailed): boolean =>
  failed.reason === "unauthenticated" || failed.reason === "forbidden";

type SocketListener = (event: Socket.WebSocketEvent) => void;

type SocketEventType = "open" | "message" | "error" | "close";

const CONNECTING = 0;

const OPEN = 1;

const CLOSED = 3;

export const ticketedUrl = (url: string, ticket: string): string => {
  const dialed = new URL(url);

  dialed.searchParams.set(TICKET_PARAM, ticket);

  return dialed.toString();
};

export const socketUrlOf = (httpUrl: string): string => {
  const url = new URL(httpUrl);

  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  return url.toString();
};

interface TicketRequest {
  readonly granted: (ticket: string) => void;
  readonly refused: (code: number, reason: string) => void;
}

const ticketedSocket = (
  url: string,
  dial: (url: string) => Socket.WebSocketLike,
  requestTicket: (request: TicketRequest) => void
): Socket.WebSocketLike => {
  const listeners = new Map<SocketEventType, Map<SocketListener, boolean>>();
  let inner: Socket.WebSocketLike | undefined;
  let state = CONNECTING;
  let closed = false;

  const emit = (type: SocketEventType, event: Socket.WebSocketEvent) => {
    for (const [listener, once] of listeners.get(type) ?? []) {
      if (once) {
        listeners.get(type)?.delete(listener);
      }

      listener(event);
    }
  };

  const refuse = (code: number, reason: string) => {
    state = CLOSED;
    emit("error", { type: "error" });
    emit("close", { type: "close", code, reason });
  };

  const open = (ticket: string) => {
    if (closed) {
      refuse(ABNORMAL_CLOSE, "closed before the ticket arrived");

      return;
    }

    const socket = dial(ticketedUrl(url, ticket));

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

  requestTicket({ granted: open, refused: refuse });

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
      closed = true;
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

export type TicketRefused = (failed: BrainRequestFailed) => Effect.Effect<void>;

const ignoreRefusal: TicketRefused = () => Effect.void;

export const TicketWebSocket = (
  target: BrainTarget,
  onRefused: TicketRefused = ignoreRefusal
) =>
  Layer.effect(
    Socket.WebSocketConstructor,
    Effect.gen(function* () {
      const http = yield* BrainHttp;
      const dial = yield* SocketDialer;
      const run = yield* FiberSet.makeRuntime();
      const revoked = yield* Ref.make<Option.Option<BrainRequestFailed>>(
        Option.none()
      );
      const ticket = Effect.gen(function* () {
        const held = yield* Ref.get(revoked);

        if (Option.isSome(held)) {
          return yield* held.value;
        }

        const issued = yield* http
          .issueWsTicket(target)
          .pipe(
            Effect.tapError((failed) =>
              isAuthRefusal(failed)
                ? Effect.andThen(
                    Ref.set(revoked, Option.some(failed)),
                    onRefused(failed)
                  )
                : onRefused(failed)
            )
          );

        return issued.ticket;
      });

      return (url: string, options?: Socket.WebSocketConstructorOptions) => {
        if (options !== undefined) {
          throw new TypeError(
            "A browser WebSocket takes no handshake headers or protocols; the brain admits it by its ticket."
          );
        }

        return ticketedSocket(url, dial, (request) => {
          run(
            ticket.pipe(
              Effect.match({
                onSuccess: request.granted,
                onFailure: (failed) => {
                  request.refused(
                    isAuthRefusal(failed) ? UNAUTHORIZED_CLOSE : ABNORMAL_CLOSE,
                    `no ticket: ${failed.reason}`
                  );
                },
              })
            )
          );
        });
      };
    })
  );
