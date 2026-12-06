import { isIP } from "node:net";

import { NodeServices } from "@effect/platform-node";
import {
  Cache,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { ServerConfig } from "../Config.ts";

export const PathKind = Schema.Literals(["direct", "derp", "local", "unknown"]);

export type PathKind = typeof PathKind.Type;

export const PATH_TTL = Duration.minutes(1);

const StatusPeer = Schema.Struct({
  TailscaleIPs: Schema.optionalKey(Schema.Array(Schema.String)),
  CurAddr: Schema.optionalKey(Schema.String),
  Relay: Schema.optionalKey(Schema.String),
});

const Status = Schema.Struct({
  Peer: Schema.optionalKey(Schema.Record(Schema.String, StatusPeer)),
});

const decodeStatus = Schema.decodeUnknownOption(Schema.fromJsonString(Status));

const isTailnetAddress = (ip: string) => {
  if (ip.toLowerCase().startsWith("fd7a:115c:a1e0:")) {
    return true;
  }

  const octets = ip.replace(/^::ffff:/u, "").split(".");
  const [first, second] = octets.map(Number);

  return (
    octets.length === 4 &&
    first === 100 &&
    second !== undefined &&
    second >= 64 &&
    second <= 127
  );
};

export const pathFromStatus = (output: string, ip: string): PathKind => {
  const status = decodeStatus(output);
  const bare = ip.replace(/^::ffff:/u, "");

  const peer = Option.flatMap(status, ({ Peer }) =>
    Option.fromNullishOr(
      Object.values(Peer ?? {}).find((candidate) =>
        (candidate.TailscaleIPs ?? []).includes(bare)
      )
    )
  );

  return Option.match(peer, {
    onNone: (): PathKind => "unknown",
    onSome: (found): PathKind =>
      (found.CurAddr ?? "") === "" ? "derp" : "direct",
  });
};

export class PeerPath extends Context.Service<
  PeerPath,
  {
    pathOf(ip: string): Effect.Effect<PathKind>;
  }
>()("cairn/server/load/PeerPath") {
  static readonly layerNoDeps = Layer.effect(
    PeerPath,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const ask = Effect.fn("PeerPath.ask")(function* (ip: string) {
        if (isIP(ip) === 0 || !isTailnetAddress(ip)) {
          return "local" satisfies PathKind;
        }

        const output = yield* spawner
          .string(ChildProcess.make(config.tailscaleCli, ["status", "--json"]))
          .pipe(Effect.timeout("2 seconds"), Effect.option);

        return Option.match(output, {
          onNone: (): PathKind => "unknown",
          onSome: (text) => pathFromStatus(text, ip),
        });
      });

      const cache = yield* Cache.make({
        lookup: ask,
        capacity: 256,
        timeToLive: PATH_TTL,
      });

      return PeerPath.of({
        pathOf: (ip) => Cache.get(cache, ip),
      });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(NodeServices.layer)
  );

  static readonly fixed = (table: ReadonlyMap<string, PathKind>) =>
    Layer.succeed(
      PeerPath,
      PeerPath.of({
        pathOf: (ip) =>
          Effect.succeed(
            Option.getOrElse(
              Option.fromNullishOr(table.get(ip)),
              () => "local" as const
            )
          ),
      })
    );
}
