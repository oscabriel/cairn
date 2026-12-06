import { VapidKey } from "@cairn/protocol/Push";
import { PROTOCOL_VERSION } from "@cairn/protocol/Rpc";
import { ShellSnapshot as ShellSnapshotSchema } from "@cairn/protocol/Shell";
import { Effect, Layer, Option, Schema } from "effect";

import { BootJson } from "../http/Static.ts";
import { SessionHello } from "../rpc/SessionHandlers.ts";
import { ShellSnapshot } from "../shell/ShellSnapshot.ts";

export const BootDataJson = Schema.Struct({
  shell: ShellSnapshotSchema,
  protocol: Schema.Literal(PROTOCOL_VERSION),
  build: Schema.String,
  vapidPublicKey: Schema.OptionFromNullOr(VapidKey),
});

export type BootDataJson = typeof BootDataJson.Type;

const encodeBootData = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(BootDataJson))
);

export const BootData = Layer.effect(
  BootJson,
  Effect.gen(function* () {
    const snapshots = yield* ShellSnapshot;
    const hello = yield* SessionHello;

    const render = Effect.gen(function* () {
      const shell = yield* snapshots.load;
      const vapidPublicKey = yield* hello.vapidPublicKey;

      return yield* encodeBootData({
        shell,
        protocol: PROTOCOL_VERSION,
        build: hello.build,
        vapidPublicKey,
      });
    }).pipe(
      Effect.asSome,
      Effect.catchTags({
        ShellStoreError: (cause) =>
          Effect.logWarning("boot data skipped: shell unreadable").pipe(
            Effect.annotateLogs({
              event: "boot_data.skipped",
              operation: cause.operation,
            }),
            Effect.as(Option.none<string>())
          ),
        SchemaError: (cause) =>
          Effect.logWarning("boot data skipped: shell did not encode").pipe(
            Effect.annotateLogs({
              event: "boot_data.skipped",
              cause: cause.message,
            }),
            Effect.as(Option.none<string>())
          ),
      }),
      Effect.withSpan("BootData.render")
    );

    return BootJson.of({ render });
  })
);
