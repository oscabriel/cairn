import { Effect, Fiber, FiberSet, Layer } from "effect";
import { Socket } from "effect/socket";

export interface BrainGate {
  readonly isOpen: () => boolean;
  readonly opened: Effect.Effect<void>;
}

type SocketListener = (event: Socket.WebSocketEvent) => void;

type SocketEventType = "open" | "message" | "error" | "close";

const CONNECTING = 0;

const OPEN = 1;

const CLOSED = 3;

const NORMAL_CLOSE = 1000;

const heldSocket = (
  dialWhenOpen: (dial: () => void) => () => void,
  dial: () => Socket.WebSocketLike
): Socket.WebSocketLike => {
  const listeners = new Map<SocketEventType, Map<SocketListener, boolean>>();
  let inner: Socket.WebSocketLike | undefined;
  let state = OPEN;

  const emit = (type: SocketEventType, event: Socket.WebSocketEvent) => {
    for (const [listener, once] of listeners.get(type) ?? []) {
      if (once) {
        listeners.get(type)?.delete(listener);
      }

      listener(event);
    }
  };

  const release = dialWhenOpen(() => {
    if (state === CLOSED) {
      return;
    }

    const socket = dial();

    inner = socket;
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
  });

  return {
    get readyState() {
      return inner === undefined || inner.readyState === CONNECTING
        ? state
        : inner.readyState;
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
      if (inner !== undefined) {
        inner.close(code, reason);

        return;
      }

      if (state === CLOSED) {
        return;
      }

      state = CLOSED;
      release();
      emit("close", {
        type: "close",
        code: code ?? NORMAL_CLOSE,
        reason: reason ?? "",
      });
    },
    send: (data) => {
      if (inner === undefined || inner.readyState !== OPEN) {
        throw new globalThis.Error(
          "the socket is held until the brain answers again"
        );
      }

      inner.send(data);
    },
  };
};

export const HeldWebSocket = (gate: BrainGate) =>
  Layer.effect(
    Socket.WebSocketConstructor,
    Effect.gen(function* () {
      const construct = yield* Socket.WebSocketConstructor;
      const run = yield* FiberSet.makeRuntime();

      const dialWhenOpen = (dial: () => void) => {
        const waiting = run(Effect.andThen(gate.opened, Effect.sync(dial)));

        return () => {
          run(Fiber.interrupt(waiting));
        };
      };

      return (url: string, options?: Socket.WebSocketConstructorOptions) =>
        gate.isOpen()
          ? construct(url, options)
          : heldSocket(dialWhenOpen, () => construct(url, options));
    })
  );
