import { BrainId, DeviceId } from "@cairn/domain/Ids";
import { Effect, Layer, Option, Queue, Redacted } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import type { Socket } from "effect/socket";

import { BrainCatalog, brainUrlOf } from "../src/domain/BrainCatalog.ts";
import type { BrainDraft, BrainUrl } from "../src/domain/BrainCatalog.ts";
import { BrainHttp } from "../src/queries/BrainHttp.ts";
import { SocketDialer } from "../src/queries/TicketWebSocket.ts";

export const TICKET_EXPIRES_AT = 1_900_000_000_000;

export interface FakeServer {
  readonly host: string;
  readonly brainId: BrainId;
  readonly name: string;
  servedBrainId: BrainId;
  token: string;
  pairingCode: string;
  reachable: boolean;
  tickets: number;
  readonly history: Array<unknown>;
}

export interface SeenRequest {
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly authorization: Option.Option<string>;
  readonly body: Option.Option<string>;
}

export interface Dial {
  readonly url: URL;
  readonly argumentCount: number;
  readonly socket: FakeSocket;
}

export const serverOf = (host: string, name: string, token: string) => {
  const brainId = BrainId.make(`brain-${name.toLowerCase()}`);
  const server: FakeServer = {
    host,
    brainId,
    name,
    servedBrainId: brainId,
    token,
    pairingCode: `${name.toUpperCase()}-1`,
    reachable: true,
    tickets: 0,
    history: [],
  };

  return server;
};

export const urlOf = (raw: string): BrainUrl =>
  Option.getOrThrow(brainUrlOf(raw));

export const draftOf = (server: FakeServer): BrainDraft => ({
  brainId: server.brainId,
  name: server.name,
  url: urlOf(`http://${server.host}`),
  deviceId: Option.some(DeviceId.make("device-1")),
  authMode: "device",
  sameOrigin: false,
});

const json = (status: number, body: unknown) => Response.json(body, { status });

const UNAUTHENTICATED = json(401, { code: "unauthenticated" });

const answer = (server: FakeServer, request: SeenRequest): Response => {
  const admitted = Option.contains(
    request.authorization,
    `Bearer ${server.token}`
  );

  if (request.method === "GET" && request.path === "/api/auth/descriptor") {
    return json(200, {
      brainId: server.servedBrainId,
      name: server.name,
      protocolVersion: 3,
      authMode: "device",
      authModes: ["device"],
      pairingEnabled: true,
      version: "0.0.0-test",
    });
  }

  if (request.method === "GET" && request.path === "/health") {
    return json(200, {
      ok: true,
      brainId: server.servedBrainId,
      name: server.name,
      version: "0.0.0-test",
      protocolVersion: 3,
    });
  }

  if (request.method === "POST" && request.path === "/api/auth/pair") {
    return Option.exists(request.body, (body) =>
      body.includes(`"code":"${server.pairingCode}"`)
    )
      ? json(200, {
          deviceId: `device-${server.name.toLowerCase()}`,
          token: server.token,
          brainId: server.servedBrainId,
          name: server.name,
        })
      : json(401, { code: "invalid_code" });
  }

  if (!admitted) {
    return UNAUTHENTICATED.clone();
  }

  if (request.method === "GET" && request.path === "/api/auth/whoami") {
    return json(200, {
      brainId: server.brainId,
      name: server.name,
      actor: { _tag: "Device", deviceId: "device-1" },
    });
  }

  if (request.method === "POST" && request.path === "/api/auth/ws-ticket") {
    server.tickets += 1;

    return json(200, {
      ticket: `${server.name.toLowerCase()}-ticket-${String(server.tickets)}`,
      expiresAt: TICKET_EXPIRES_AT,
    });
  }

  if (request.method === "GET" && request.path.endsWith("/history")) {
    const page = server.history.shift();

    return page === undefined
      ? json(404, { code: "not_found" })
      : json(200, page);
  }

  return json(404, { code: "not_found" });
};

export const fakeHttpClient = (
  servers: ReadonlyArray<FakeServer>,
  seen: Array<SeenRequest>
) =>
  HttpClient.make((request, url) => {
    const seenRequest: SeenRequest = {
      host: url.host,
      method: request.method,
      path: url.pathname,
      search: url.search,
      authorization: Option.fromUndefinedOr(request.headers.authorization),
      body:
        request.body._tag === "Uint8Array"
          ? Option.some(new TextDecoder().decode(request.body.body))
          : Option.none(),
    };
    const server = servers.find((known) => known.host === url.host);

    seen.push(seenRequest);

    if (server === undefined || !server.reachable) {
      return Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            description: "connection refused",
          }),
        })
      );
    }

    return Effect.succeed(
      HttpClientResponse.fromWeb(request, answer(server, seenRequest))
    );
  });

type SocketListener = (event: Socket.WebSocketEvent) => void;

type SocketEventType = "open" | "message" | "error" | "close";

export class FakeSocket implements Socket.WebSocketLike {
  readyState = 0;
  readonly sent: Array<string | Uint8Array> = [];
  private readonly listeners = new Map<SocketEventType, Set<SocketListener>>();

  addEventListener(type: SocketEventType, listener: SocketListener): void {
    const held = this.listeners.get(type) ?? new Set<SocketListener>();

    held.add(listener);
    this.listeners.set(type, held);
  }

  removeEventListener(type: SocketEventType, listener: SocketListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(code?: number, reason = ""): void {
    if (this.readyState === 3) {
      return;
    }

    this.readyState = 3;
    this.emit("close", { type: "close", code: code ?? 1000, reason });
  }

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", { type: "open" });
  }

  message(data: unknown): void {
    this.emit("message", { type: "message", data: JSON.stringify(data) });
  }

  drop(): void {
    this.readyState = 3;
    this.emit("close", { type: "close", code: 1006, reason: "dropped" });
  }

  private emit(type: SocketEventType, event: Socket.WebSocketEvent): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

export const fakeDialer =
  (dials: Queue.Queue<Dial>, opensItself: boolean) =>
  (...args: ReadonlyArray<string>): Socket.WebSocketLike => {
    const socket = new FakeSocket();

    Queue.offerUnsafe(dials, {
      url: new URL(args[0] ?? ""),
      argumentCount: args.length,
      socket,
    });

    if (opensItself) {
      queueMicrotask(() => {
        socket.open();
      });
    }

    return socket;
  };

export const fakeBrainsLayer = (
  servers: ReadonlyArray<FakeServer>,
  seen: Array<SeenRequest>,
  dials: Queue.Queue<Dial>,
  opensItself: boolean
) =>
  Layer.mergeAll(BrainHttp.layerNoDeps, BrainCatalog.layerTest).pipe(
    Layer.provideMerge(
      Layer.succeed(HttpClient.HttpClient, fakeHttpClient(servers, seen))
    ),
    Layer.provideMerge(
      Layer.succeed(SocketDialer, fakeDialer(dials, opensItself))
    )
  );

export const pairAll = (servers: ReadonlyArray<FakeServer>) =>
  Effect.gen(function* () {
    const catalog = yield* BrainCatalog;

    yield* Effect.forEach(
      servers,
      (server) =>
        Effect.andThen(
          catalog.addOrUpdate(draftOf(server)),
          catalog.setToken(server.brainId, Redacted.make(server.token))
        ),
      { discard: true }
    );
  });
