import { lookup } from "node:dns/promises";
import { BlockList, connect, createServer, isIP } from "node:net";
import type { Server, Socket } from "node:net";
import { networkInterfaces } from "node:os";

import { Context, Effect, FiberSet, Option, Schema } from "effect";

export const PageNetwork = Schema.Literals(["public", "none"]);

export type PageNetwork = typeof PageNetwork.Type;

export class PublicProxyError extends Schema.TaggedError<PublicProxyError>()(
  "PublicProxyError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

const LOCAL_IPV4: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
];

const LOCAL_IPV6: ReadonlyArray<readonly [string, number]> = [
  ["::", 96],
  ["64:ff9b:1::", 48],
  ["2001::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
];

const LOCAL_ADDRESSES = new BlockList();

for (const [network, prefix] of LOCAL_IPV4) {
  LOCAL_ADDRESSES.addSubnet(network, prefix, "ipv4");
}

for (const [network, prefix] of LOCAL_IPV6) {
  LOCAL_ADDRESSES.addSubnet(network, prefix, "ipv6");
}

const NAT64 = new BlockList();

NAT64.addSubnet("64:ff9b::", 96, "ipv6");

const SIX_TO_FOUR = new BlockList();

SIX_TO_FOUR.addSubnet("2002::", 16, "ipv6");

const DOTTED_TAIL = /(?<a>\d+)\.(?<b>\d+)\.(?<c>\d+)\.(?<d>\d+)$/u;

const BYTE = 256;

const hexPair = (high: string | undefined, low: string | undefined): string =>
  (Number(high) * BYTE + Number(low)).toString(16);

const ipv6Groups = (address: string): ReadonlyArray<number> => {
  const [bare = ""] = address.split("%", 1);
  const dotted = DOTTED_TAIL.exec(bare);
  const groups = dotted?.groups;
  const textual =
    dotted === null || groups === undefined
      ? bare
      : `${bare.slice(0, dotted.index)}${hexPair(groups.a, groups.b)}:${hexPair(groups.c, groups.d)}`;
  const [head = "", tail] = textual.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = tail === undefined || tail === "" ? [] : tail.split(":");
  const fill =
    tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);

  return [...left, ...Array.from({ length: fill }, () => "0"), ...right].map(
    (group) => Number.parseInt(group, 16)
  );
};

const embeddedAt = (address: string): Option.Option<number> => {
  if (NAT64.check(address, "ipv6")) {
    return Option.some(6);
  }

  return SIX_TO_FOUR.check(address, "ipv6") ? Option.some(1) : Option.none();
};

const embeddedIpv4 = (address: string): Option.Option<string> =>
  Option.map(embeddedAt(address), (at) => {
    const groups = ipv6Groups(address);
    const high = groups[at] ?? 0;
    const low = groups[at + 1] ?? 0;

    return [
      Math.floor(high / BYTE),
      high % BYTE,
      Math.floor(low / BYTE),
      low % BYTE,
    ].join(".");
  });

const ownAddresses = (): BlockList => {
  const own = new BlockList();

  for (const entry of Object.values(networkInterfaces()).flat()) {
    if (entry !== undefined) {
      own.addAddress(entry.address, entry.family === "IPv6" ? "ipv6" : "ipv4");
    }
  }

  return own;
};

export const isLocalAddress = (address: string): boolean => {
  const family = isIP(address);

  if (family === 0) {
    return true;
  }

  const type = family === 6 ? "ipv6" : "ipv4";

  if (
    LOCAL_ADDRESSES.check(address, type) ||
    ownAddresses().check(address, type)
  ) {
    return true;
  }

  return family === 6 && Option.exists(embeddedIpv4(address), isLocalAddress);
};

const resolve = (host: string): Effect.Effect<ReadonlyArray<string>> =>
  isIP(host) === 0
    ? Effect.tryPromise(async () => await lookup(host, { all: true })).pipe(
        Effect.map((found) => found.map((entry) => entry.address)),
        Effect.orElseSucceed((): ReadonlyArray<string> => [])
      )
    : Effect.succeed([host]);

export const publicAddressOf = (
  host: string
): Effect.Effect<Option.Option<string>> =>
  Effect.map(resolve(host), (addresses) => {
    if (addresses.length === 0 || addresses.some(isLocalAddress)) {
      return Option.none();
    }

    return Option.fromUndefinedOr(
      addresses.find((address) => isIP(address) === 4) ?? addresses[0]
    );
  });

export type AddressOf = (host: string) => Effect.Effect<Option.Option<string>>;

export class PublicAddress extends Context.Reference<AddressOf>(
  "cairn/harness/html/PublicProxy/PublicAddress",
  { defaultValue: () => publicAddressOf }
) {}

export const NO_ADDRESS: AddressOf = () => Effect.succeedNone;

const SOCKS_VERSION = 5;

const NO_AUTH = 0;

const CONNECT = 1;

export const SOCKS_REPLY = {
  succeeded: 0,
  refused: 2,
  unsupported: 7,
} as const;

const reply = (code: number): Buffer =>
  Buffer.from([SOCKS_VERSION, code, 0, 1, 0, 0, 0, 0, 0, 0]);

const MAX_EARLY_BYTES = 64 * 1024;

interface ConnectRequest {
  readonly command: number;
  readonly host: string;
  readonly port: number;
  readonly rest: Buffer;
}

type Parsed =
  | { readonly _tag: "Short" }
  | { readonly _tag: "Invalid" }
  | { readonly _tag: "Request"; readonly request: ConnectRequest };

const ADDRESS_END: Readonly<Record<number, (nameLength: number) => number>> = {
  1: () => 10,
  3: (nameLength) => 7 + nameLength,
  4: () => 22,
};

const hostOf = (data: Buffer, type: number, nameLength: number): string => {
  if (type === 1) {
    return [...data.subarray(4, 8)].join(".");
  }

  if (type === 3) {
    return data.subarray(5, 5 + nameLength).toString("latin1");
  }

  return Array.from({ length: 8 }, (_, index) =>
    data.readUInt16BE(4 + index * 2).toString(16)
  ).join(":");
};

const parseRequest = (data: Buffer): Parsed => {
  if (data.length < 5) {
    return { _tag: "Short" };
  }

  const [version = 0, command = 0, reserved = 0, type = 0, nameLength = 0] =
    data;
  const endOf = ADDRESS_END[type];

  if (version !== SOCKS_VERSION || reserved !== 0 || endOf === undefined) {
    return { _tag: "Invalid" };
  }

  const end = endOf(nameLength);

  if (data.length < end) {
    return { _tag: "Short" };
  }

  return {
    _tag: "Request",
    request: {
      command,
      host: hostOf(data, type, nameLength),
      port: data.readUInt16BE(end - 2),
      rest: data.subarray(end),
    },
  };
};

type Fork = (effect: Effect.Effect<void>) => unknown;

const refuse = (client: Socket, code: number) => {
  client.end(reply(code), () => {
    client.destroy();
  });
};

const relay = (
  client: Socket,
  track: (socket: Socket) => Socket,
  request: ConnectRequest,
  address: string,
  early: ReadonlyArray<Buffer>
) => {
  client.pause();

  const upstream = track(connect({ host: address, port: request.port }));

  upstream.once("connect", () => {
    client.write(reply(SOCKS_REPLY.succeeded));

    for (const chunk of early) {
      upstream.write(chunk);
    }

    upstream.pipe(client);
    client.pipe(upstream);
    client.resume();
  });
  upstream.on("close", () => {
    client.destroy();
  });
  client.on("close", () => {
    upstream.destroy();
  });
};

const serveClient = (
  client: Socket,
  track: (socket: Socket) => Socket,
  fork: Fork,
  addressOf: AddressOf
) => {
  let data = Buffer.alloc(0);
  let greeted = false;

  const answer = (request: ConnectRequest) => {
    const early: Array<Buffer> = [request.rest];
    let earlyBytes = request.rest.length;

    const holdEarly = (more: Buffer) => {
      earlyBytes += more.length;

      if (earlyBytes > MAX_EARLY_BYTES) {
        client.destroy();
      } else {
        early.push(more);
      }
    };

    client.on("data", holdEarly);
    fork(
      Effect.map(addressOf(request.host), (address) => {
        if (client.destroyed) {
          return;
        }

        client.off("data", holdEarly);

        if (Option.isNone(address)) {
          refuse(client, SOCKS_REPLY.refused);
        } else {
          relay(client, track, request, address.value, early);
        }
      })
    );
  };

  const greet = (): boolean => {
    const [version = 0, methods = 0] = data;

    if (data.length < 2 + methods) {
      return false;
    }

    if (
      version !== SOCKS_VERSION ||
      !data.subarray(2, 2 + methods).includes(NO_AUTH)
    ) {
      client.end(Buffer.from([SOCKS_VERSION, 0xff]));

      return false;
    }

    data = data.subarray(2 + methods);
    greeted = true;
    client.write(Buffer.from([SOCKS_VERSION, NO_AUTH]));

    return true;
  };

  const onData = (chunk: Buffer) => {
    data = Buffer.concat([data, chunk]);

    if (!greeted && !greet()) {
      return;
    }

    const parsed = parseRequest(data);

    if (parsed._tag === "Short") {
      return;
    }

    client.off("data", onData);

    if (
      parsed._tag === "Invalid" ||
      parsed.request.command !== CONNECT ||
      parsed.request.port === 0
    ) {
      refuse(client, SOCKS_REPLY.unsupported);
    } else {
      answer(parsed.request);
    }
  };

  client.on("data", onData);
};

interface Listening {
  readonly server: Server;
  readonly sockets: Set<Socket>;
  readonly port: number;
}

const portOf = (server: Server): number => {
  const address = server.address();

  return address !== null && typeof address === "object" ? address.port : 0;
};

const listen = (fork: Fork, addressOf: AddressOf) =>
  Effect.callback<Listening, PublicProxyError>((resume) => {
    const sockets = new Set<Socket>();

    const track = (socket: Socket): Socket => {
      sockets.add(socket);
      socket.on("close", () => {
        sockets.delete(socket);
      });
      socket.on("error", () => {
        socket.destroy();
      });

      return socket;
    };

    const server = createServer((client) => {
      serveClient(track(client), track, fork, addressOf);
    });
    let listening = false;

    server.on("error", (cause) => {
      if (!listening) {
        resume(
          Effect.fail(
            new PublicProxyError({
              message:
                "The page proxy could not listen on loopback, so no page can load. Retry the call.",
              cause,
            })
          )
        );
      }
    });

    server.listen(0, "127.0.0.1", () => {
      listening = true;
      resume(Effect.succeed({ server, sockets, port: portOf(server) }));
    });
  });

const close = ({ server, sockets }: Listening) =>
  Effect.callback<boolean>((resume) => {
    for (const socket of sockets) {
      socket.destroy();
    }

    server.close(() => {
      resume(Effect.succeed(true));
    });
  });

export const publicProxy = Effect.fnUntraced(function* (addressOf: AddressOf) {
  const run = yield* FiberSet.makeRuntime();
  const listening = yield* Effect.acquireRelease(
    listen((effect) => run(effect), addressOf),
    close
  );

  return listening.port;
});
