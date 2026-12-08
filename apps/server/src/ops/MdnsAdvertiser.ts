import { createSocket } from "node:dgram";
import { hostname, networkInterfaces } from "node:os";

import { Effect, Option, Queue } from "effect";

export const MDNS_GROUP = "224.0.0.251";

export const MDNS_PORT = 5353;

export const SERVICE_TYPE = "_cairn._tcp.local";

export const MDNS_TTL_SECONDS = 120;

const TYPE_A = 1;

const TYPE_PTR = 12;

const TYPE_TXT = 16;

const TYPE_SRV = 33;

const TYPE_ANY = 255;

const CLASS_IN = 1;

const CACHE_FLUSH = 0x80_00;

export interface MdnsService {
  readonly instance: string;
  readonly host: string;
  readonly port: number;
  readonly address: Option.Option<string>;
  readonly txt: Readonly<Record<string, string>>;
}

export const instanceLabel = (name: string): string =>
  name
    .replaceAll(/[^A-Za-z0-9 -]/gu, "")
    .trim()
    .slice(0, 63) || "Cairn";

export const encodeName = (name: string): Buffer =>
  Buffer.concat([
    ...name
      .split(".")
      .filter((label) => label.length > 0)
      .map((label) => {
        const bytes = Buffer.from(label, "utf-8");

        return Buffer.concat([Buffer.from([bytes.length]), bytes]);
      }),
    Buffer.from([0]),
  ]);

const u16 = (value: number): Buffer => {
  const out = Buffer.alloc(2);

  out.writeUInt16BE(value);

  return out;
};

const u32 = (value: number): Buffer => {
  const out = Buffer.alloc(4);

  out.writeUInt32BE(value);

  return out;
};

const record = (
  name: string,
  type: number,
  unique: boolean,
  data: Buffer
): Buffer =>
  Buffer.concat([
    encodeName(name),
    u16(type),
    u16(unique ? CLASS_IN + CACHE_FLUSH : CLASS_IN),
    u32(MDNS_TTL_SECONDS),
    u16(data.length),
    data,
  ]);

const txtData = (txt: Readonly<Record<string, string>>): Buffer =>
  Buffer.concat(
    Object.entries(txt).map(([key, value]) => {
      const entry = Buffer.from(`${key}=${value}`, "utf-8").subarray(0, 255);

      return Buffer.concat([Buffer.from([entry.length]), entry]);
    })
  );

export const instanceName = (service: MdnsService): string =>
  `${service.instance}.${SERVICE_TYPE}`;

export const announcement = (service: MdnsService): Buffer => {
  const full = instanceName(service);
  const records = [
    record(SERVICE_TYPE, TYPE_PTR, false, encodeName(full)),
    record(
      full,
      TYPE_SRV,
      true,
      Buffer.concat([
        u16(0),
        u16(0),
        u16(service.port),
        encodeName(service.host),
      ])
    ),
    record(full, TYPE_TXT, true, txtData(service.txt)),
    ...Option.toArray(
      Option.map(service.address, (address) =>
        record(
          service.host,
          TYPE_A,
          true,
          Buffer.from(address.split(".").map(Number))
        )
      )
    ),
  ];

  return Buffer.concat([
    u16(0),
    u16(0x84_00),
    u16(0),
    u16(records.length),
    u16(0),
    u16(0),
    ...records,
  ]);
};

const readName = (
  packet: Buffer,
  start: number
): Option.Option<{ readonly name: string; readonly next: number }> => {
  const labels: Array<string> = [];
  let offset = start;
  let next = -1;

  for (let hops = 0; hops < 32; hops += 1) {
    if (offset >= packet.length) {
      return Option.none();
    }

    const length = packet.readUInt8(offset);

    if (length === 0) {
      return Option.some({
        name: labels.join("."),
        next: next === -1 ? offset + 1 : next,
      });
    }

    if (length >= 0xc0) {
      if (offset + 1 >= packet.length) {
        return Option.none();
      }

      if (next === -1) {
        next = offset + 2;
      }

      offset = (length - 0xc0) * 256 + packet.readUInt8(offset + 1);
    } else {
      labels.push(packet.toString("utf-8", offset + 1, offset + 1 + length));
      offset += 1 + length;
    }
  }

  return Option.none();
};

export const questionsOf = (
  packet: Buffer
): ReadonlyArray<{ readonly name: string; readonly type: number }> => {
  if (packet.length < 12 || packet.readUInt16BE(2) >= 0x80_00) {
    return [];
  }

  const count = packet.readUInt16BE(4);
  const questions: Array<{ name: string; type: number }> = [];
  let offset = 12;

  for (let index = 0; index < count; index += 1) {
    const parsed = readName(packet, offset);

    if (Option.isNone(parsed) || parsed.value.next + 4 > packet.length) {
      return questions;
    }

    questions.push({
      name: parsed.value.name.toLowerCase(),
      type: packet.readUInt16BE(parsed.value.next),
    });
    offset = parsed.value.next + 4;
  }

  return questions;
};

export const asksFor = (packet: Buffer, service: MdnsService): boolean => {
  const wanted = new Set([
    SERVICE_TYPE.toLowerCase(),
    instanceName(service).toLowerCase(),
    service.host.toLowerCase(),
  ]);

  return questionsOf(packet).some(
    (question) =>
      wanted.has(question.name) &&
      [TYPE_PTR, TYPE_SRV, TYPE_TXT, TYPE_A, TYPE_ANY].includes(question.type)
  );
};

export const firstLanAddress = (): Option.Option<string> =>
  Option.fromUndefinedOr(
    Object.values(networkInterfaces())
      .flatMap((entries) => entries ?? [])
      .find((entry) => entry.family === "IPv4" && !entry.internal)?.address
  );

export const localHostName = (): string =>
  `${hostname().split(".")[0] ?? "cairn"}.local`;

export interface DatagramSocket {
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "message", listener: (message: Buffer) => void): unknown;
  bind(port: number, callback: () => void): unknown;
  addMembership(group: string): void;
  setMulticastTTL(ttl: number): unknown;
  send(packet: Buffer, port: number, address: string): void;
  close(callback: () => void): unknown;
}

export interface MdnsProblem {
  readonly step: string;
  readonly cause: unknown;
}

export interface MdnsHandle {
  readonly close: Effect.Effect<void>;
  readonly isClosed: () => boolean;
}

export const udpSocket = (): DatagramSocket =>
  createSocket({ type: "udp4", reuseAddr: true });

export const openMdnsSocket = (
  service: MdnsService,
  socket: DatagramSocket,
  report: (problem: MdnsProblem) => void
): MdnsHandle => {
  const packet = announcement(service);
  const waiters: Array<() => void> = [];
  let closed = false;
  let finished = false;

  const settle = () => {
    finished = true;

    for (const wake of waiters.splice(0)) {
      wake();
    }
  };

  const shut = () => {
    if (closed) {
      return;
    }

    closed = true;

    try {
      socket.close(settle);
    } catch (error) {
      report({ step: "close", cause: error });
      settle();
    }
  };

  const send = () => {
    if (closed) {
      return;
    }

    try {
      socket.send(packet, MDNS_PORT, MDNS_GROUP);
    } catch (error) {
      report({ step: "send", cause: error });
    }
  };

  socket.on("error", (error) => {
    report({ step: "socket", cause: error });
    shut();
  });
  socket.on("message", (message) => {
    if (!closed && asksFor(message, service)) {
      send();
    }
  });

  try {
    socket.bind(MDNS_PORT, () => {
      if (closed) {
        return;
      }

      try {
        socket.addMembership(MDNS_GROUP);
        socket.setMulticastTTL(255);
      } catch (error) {
        report({ step: "join the multicast group", cause: error });
        shut();

        return;
      }

      send();
    });
  } catch (error) {
    report({ step: "bind", cause: error });
    shut();
  }

  return {
    close: Effect.asVoid(
      Effect.callback<boolean>((resume) => {
        const wake = () => {
          resume(Effect.succeed(true));
        };

        if (finished) {
          wake();

          return;
        }

        waiters.push(wake);
        shut();
      })
    ),
    isClosed: () => closed,
  };
};

export const advertise = (
  service: MdnsService,
  makeSocket: () => DatagramSocket = udpSocket
) =>
  Effect.gen(function* () {
    const problems = yield* Queue.unbounded<MdnsProblem>();

    yield* Queue.take(problems).pipe(
      Effect.flatMap((problem) =>
        Effect.logWarning(`mDNS could not ${problem.step}`, problem.cause).pipe(
          Effect.annotateLogs({ event: "mdns_problem" })
        )
      ),
      Effect.forever,
      Effect.forkScoped
    );

    const handle = yield* Effect.acquireRelease(
      Effect.sync(() =>
        openMdnsSocket(service, makeSocket(), (problem) => {
          Queue.offerUnsafe(problems, problem);
        })
      ),
      (opened) => opened.close.pipe(Effect.timeoutOption("1 second"))
    );

    yield* Effect.logInfo("advertising the brain over mDNS").pipe(
      Effect.annotateLogs({
        event: "mdns_started",
        instance: service.instance,
        port: service.port,
      })
    );

    return handle;
  });
