import { PROTOCOL_QUERY_PARAM, PROTOCOL_VERSION } from "@cairn/protocol/Rpc";
import { Layer, Option, Predicate } from "effect";
import { Socket } from "effect/socket";

export const earlySocketUrl = (origin: string): string => {
  const url = new URL("/ws", origin);

  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set(PROTOCOL_QUERY_PARAM, String(PROTOCOL_VERSION));

  return url.toString();
};

const early = new Map<string, WebSocket>();

const openedUrls = new Set<string>();

export const openEarlySocket = (): void => {
  if (openedUrls.size > 0 || !("WebSocket" in globalThis)) {
    return;
  }

  const url = earlySocketUrl(location.origin);

  openedUrls.add(url);
  early.set(url, new WebSocket(url));
};

export const openedEarly = (): boolean => openedUrls.size > 0;

const CONNECTING = 0;

const OPEN = 1;

const takeEarly = (url: string): Option.Option<WebSocket> => {
  const socket = Option.fromNullishOr(early.get(url));

  early.delete(url);

  return Option.filter(
    socket,
    (candidate) =>
      candidate.readyState === CONNECTING || candidate.readyState === OPEN
  );
};

export const layerEarlyWebSocketConstructor = Layer.succeed(
  Socket.WebSocketConstructor
)((url, options) =>
  Option.getOrElse(
    takeEarly(url),
    () =>
      new globalThis.WebSocket(
        url,
        Predicate.isString(options) || Array.isArray(options)
          ? options
          : undefined
      )
  )
);
