import http from "node:http";
import { isIP } from "node:net";

import { NodeServices } from "@effect/platform-node";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { ServerConfig } from "../Config.ts";

export interface Peer {
  readonly stableId: string;
  readonly loginName: string;
  readonly tags: ReadonlyArray<string>;
  readonly nodeName: string;
}

export class TailscaleUnavailable extends Schema.TaggedError<TailscaleUnavailable>()(
  "TailscaleUnavailable",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

const WhoIs = Schema.Struct({
  Node: Schema.Struct({
    StableID: Schema.String,
    Name: Schema.String,
    Tags: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
  }),
  UserProfile: Schema.Struct({ LoginName: Schema.String }),
});

const decodeWhoIs = Schema.decodeUnknownOption(Schema.fromJsonString(WhoIs));

const peerFromWhoIs = (body: string): Option.Option<Peer> =>
  Option.map(decodeWhoIs(body), (whois) => ({
    stableId: whois.Node.StableID,
    loginName: whois.UserProfile.LoginName,
    tags: whois.Node.Tags ?? [],
    nodeName: whois.Node.Name,
  }));

type LocalApiAnswer =
  | { readonly found: true; readonly body: string }
  | { readonly found: false };

const LOCAL_API_TIMEOUT_MS = 1000;

const localApiWhois = (socketPath: string, ip: string) =>
  Effect.callback<LocalApiAnswer, TailscaleUnavailable>((resume) => {
    const request = http.get(
      {
        socketPath,
        host: "local-tailscaled.sock",
        path: `/localapi/v0/whois?addr=${encodeURIComponent(`${ip}:1`)}`,
        timeout: LOCAL_API_TIMEOUT_MS,
      },
      (response) => {
        const chunks: Array<Buffer> = [];
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });
        response.on("end", () => {
          resume(
            Effect.succeed(
              response.statusCode === 200
                ? { found: true, body: Buffer.concat(chunks).toString("utf-8") }
                : { found: false }
            )
          );
        });
        response.on("error", (cause) => {
          resume(
            Effect.fail(
              new TailscaleUnavailable({
                message: "Tailscale LocalAPI broke off its whois answer.",
                cause,
              })
            )
          );
        });
      }
    );

    request.on("timeout", () => {
      request.destroy(new Error("LocalAPI whois timed out"));
    });
    request.on("error", (cause) => {
      resume(
        Effect.fail(
          new TailscaleUnavailable({
            message: "Tailscale LocalAPI did not answer whois.",
            cause,
          })
        )
      );
    });

    return Effect.sync(() => request.destroy());
  });

export class Tailscale extends Context.Service<
  Tailscale,
  {
    whois(ip: string): Effect.Effect<Option.Option<Peer>, TailscaleUnavailable>;
  }
>()("cairn/server/http/Tailscale") {
  static readonly layerNoDeps = Layer.effect(
    Tailscale,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const cliWhois = Effect.fn("Tailscale.cliWhois")(function* (ip: string) {
        const output = yield* spawner
          .string(
            ChildProcess.make(config.tailscaleCli, ["whois", "--json", ip])
          )
          .pipe(
            Effect.timeout("2 seconds"),
            Effect.mapError(
              (cause) =>
                new TailscaleUnavailable({
                  message: "The tailscale CLI did not answer whois.",
                  cause,
                })
            )
          );

        return peerFromWhoIs(output);
      });

      const whois = Effect.fn("Tailscale.whois")(function* (ip: string) {
        if (isIP(ip) === 0) {
          return Option.none<Peer>();
        }

        const answer = yield* localApiWhois(config.tailscaleSocket, ip).pipe(
          Effect.asSome,
          Effect.catchTag("TailscaleUnavailable", (error) =>
            Effect.logWarning(
              "tailscale localapi unavailable, using the CLI"
            ).pipe(
              Effect.annotateLogs({ cause: String(error.cause) }),
              Effect.as(Option.none<LocalApiAnswer>())
            )
          )
        );

        if (Option.isNone(answer)) {
          return yield* cliWhois(ip);
        }

        return answer.value.found
          ? peerFromWhoIs(answer.value.body)
          : Option.none<Peer>();
      });

      return Tailscale.of({ whois });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(NodeServices.layer)
  );

  static readonly fixed = (table: ReadonlyMap<string, Peer>) =>
    Layer.succeed(
      Tailscale,
      Tailscale.of({
        whois: (ip) => Effect.succeed(Option.fromNullishOr(table.get(ip))),
      })
    );
}
