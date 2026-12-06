import path from "node:path";

import { SqliteClient } from "@effect/sql-sqlite-node";
import {
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect";

import { ServerConfig } from "../Config.ts";
import { endpointHost, PushSubscriptions } from "./PushSubscriptions.ts";
import { Vapid, VAPID_FILE } from "./Vapid.ts";
import { WebPush } from "./WebPush.ts";

export interface TestPushResult {
  readonly host: string;
  readonly status: number;
}

export class TestPushError extends Schema.TaggedError<TestPushError>()(
  "TestPushError",
  { message: Schema.String }
) {}

export interface TestPushOptions {
  readonly wait: Duration.Duration;
  readonly url: string;
}

const sendToEveryDevice = (options: TestPushOptions) =>
  Effect.gen(function* () {
    const subscriptions = yield* PushSubscriptions;
    const webPush = yield* WebPush;

    const targets = yield* subscriptions.list.pipe(
      Effect.filterOrFail((rows) => rows.length > 0),
      Effect.retry(Schedule.spaced(Duration.seconds(2))),
      Effect.timeoutOption(options.wait),
      Effect.orElseSucceed(() => Option.none())
    );

    if (Option.isNone(targets)) {
      return yield* new TestPushError({
        message: `No device subscribed within ${String(Duration.toSeconds(options.wait))} s. Turn on "Notify me on this device" in the installed app, then run this again.`,
      });
    }

    const at = DateTime.formatIso(yield* DateTime.now);

    const message = JSON.stringify({
      title: "Cairn push test",
      body: `Sent at ${at}. Tap to open Cairn.`,
      tag: "push-test",
      url: options.url,
      badge: 0,
    });

    return yield* Effect.forEach(
      targets.value,
      (target) =>
        webPush
          .send(target, message, { ttlSeconds: 300, urgency: "high" })
          .pipe(
            Effect.map((response): TestPushResult => ({
              host: endpointHost(target.endpoint),
              status: response.status,
            })),
            Effect.orElseSucceed((): TestPushResult => ({
              host: endpointHost(target.endpoint),
              status: 0,
            }))
          ),
      { concurrency: "unbounded" }
    );
  });

export const sendTestPush = Effect.fn("TestPush.sendTestPush")(function* (
  options: TestPushOptions
) {
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const vapidFile = path.join(config.configDir, VAPID_FILE);

  const hasKey = yield* fs
    .exists(vapidFile)
    .pipe(Effect.orElseSucceed(() => false));

  if (!hasKey) {
    return yield* new TestPushError({
      message: `${vapidFile} does not exist yet. The brain makes it when it starts with push; deploy and start it first.`,
    });
  }

  const sqlite = SqliteClient.layer({
    filename: path.join(config.dataDir, "cairn.sqlite"),
    readonly: true,
    disableWAL: true,
  });

  const layer = Layer.mergeAll(
    WebPush.layer.pipe(Layer.provide(Vapid.layer)),
    PushSubscriptions.layerNoDeps.pipe(Layer.provide(sqlite))
  ).pipe(Layer.provide(Layer.succeed(ServerConfig, config)));

  return yield* sendToEveryDevice(options).pipe(Effect.provide(layer));
});
