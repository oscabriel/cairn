import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Context, Effect, FileSystem, Layer, Predicate, Schema } from "effect";

import { ServerConfig } from "../Config.ts";

export const VAPID_SUBJECT = "mailto:admin@gneiss.run";

export const VAPID_FILE = "push.json";

export const VapidKeys = Schema.Struct({
  publicKey: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{86,88}$/u)),
  privateKey: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{42,44}$/u)),
  subject: Schema.String,
});

export type VapidKeys = typeof VapidKeys.Type;

const decodeVapidFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(VapidKeys)
);

export class VapidError extends Schema.TaggedError<VapidError>()("VapidError", {
  message: Schema.String,
  file: Schema.String,
  cause: Schema.Defect(),
}) {}

export const generateVapidKeyPair = Effect.gen(function* () {
  const { subtle } = globalThis.crypto;

  const pair = yield* Effect.tryPromise(
    async () =>
      await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
      ])
  );

  const raw = yield* Effect.tryPromise(
    async () => await subtle.exportKey("raw", pair.publicKey)
  );

  const jwk = yield* Effect.tryPromise(
    async () => await subtle.exportKey("jwk", pair.privateKey)
  );

  return yield* Schema.decodeUnknownEffect(VapidKeys)({
    publicKey: Buffer.from(raw).toString("base64url"),
    privateKey: jwk.d,
    subject: VAPID_SUBJECT,
  });
}).pipe(Effect.withSpan("Vapid.generateVapidKeyPair"));

export const VapidKeySource = Context.Reference<{
  readonly kind: "file" | "ephemeral";
}>("cairn/server/push/Vapid/VapidKeySource", {
  defaultValue: () => ({ kind: "ephemeral" }),
});

export const VapidKeyFromFile = Layer.succeed(VapidKeySource, {
  kind: "file",
});

export class Vapid extends Context.Service<
  Vapid,
  {
    readonly keys: VapidKeys;
  }
>()("cairn/server/push/Vapid") {
  static readonly layerNoDeps = Layer.effect(
    Vapid,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const file = path.join(config.configDir, VAPID_FILE);

      const failure = (what: string) => (cause: unknown) =>
        new VapidError({
          message: `Vapid could not ${what} ${file}. Web Push stays off; fix or remove the file and restart.`,
          file,
          cause,
        });

      const read = Effect.gen(function* () {
        const text = yield* fs
          .readFileString(file)
          .pipe(Effect.mapError(failure("read")));

        const keys = yield* decodeVapidFile(text).pipe(
          Effect.mapError(failure("decode a VAPID key pair from"))
        );

        const info = yield* fs
          .stat(file)
          .pipe(Effect.mapError(failure("stat")));

        if (info.mode % 0o100 !== 0) {
          yield* fs.chmod(file, 0o600).pipe(Effect.mapError(failure("chmod")));
        }

        return keys;
      });

      const exists = yield* fs
        .exists(file)
        .pipe(Effect.mapError(failure("look for")));

      if (exists) {
        return Vapid.of({ keys: yield* read });
      }

      const pair = yield* generateVapidKeyPair.pipe(
        Effect.mapError(failure("make a key pair for"))
      );

      yield* fs
        .makeDirectory(config.configDir, { recursive: true, mode: 0o700 })
        .pipe(Effect.mapError(failure("make the directory of")));

      const json = `${JSON.stringify(pair, null, 2)}\n`;

      yield* Effect.gen(function* () {
        const staging = yield* fs.makeTempDirectoryScoped({
          directory: config.configDir,
        });

        const staged = path.join(staging, VAPID_FILE);

        yield* fs.writeFileString(staged, json, { flag: "wx", mode: 0o600 });
        yield* fs.link(staged, file);
      }).pipe(
        Effect.scoped,
        Effect.andThen(
          Effect.logInfo("made a VAPID key pair").pipe(
            Effect.annotateLogs({ event: "vapid_created", file })
          )
        ),
        Effect.catchTag("PlatformError", (error) =>
          Predicate.isTagged(error.reason, "AlreadyExists")
            ? Effect.void
            : Effect.logWarning("could not write the VAPID key pair").pipe(
                Effect.annotateLogs({
                  event: "vapid_write_failed",
                  file,
                  detail: error.message,
                })
              )
        )
      );

      return Vapid.of({ keys: yield* read });
    })
  );

  static readonly layer = Vapid.layerNoDeps.pipe(
    Layer.provide(NodeServices.layer)
  );

  static readonly layerFromKeys = (keys: VapidKeys) =>
    Layer.succeed(Vapid, Vapid.of({ keys }));

  static readonly layerEphemeral = Layer.effect(
    Vapid,
    generateVapidKeyPair.pipe(
      Effect.map((keys) => Vapid.of({ keys })),
      Effect.orDie
    )
  );

  static readonly layerChosen = Layer.unwrap(
    Effect.gen(function* () {
      const source = yield* VapidKeySource;

      if (source.kind !== "file") {
        return Vapid.layerEphemeral;
      }

      return Vapid.layer.pipe(
        Layer.catchTag("VapidError", (unreadable) =>
          Layer.effectDiscard(
            Effect.logWarning(
              `${unreadable.message} Push runs on a key in memory until then, so devices subscribed to the file's key get 403 until they subscribe again.`
            ).pipe(
              Effect.annotateLogs({
                event: "vapid_unavailable",
                file: unreadable.file,
              })
            )
          ).pipe(Layer.provideMerge(Vapid.layerEphemeral))
        )
      );
    })
  );
}
