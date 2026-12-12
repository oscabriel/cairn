import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { Clock, Effect, Option, Schema } from "effect";

import { WEB_BUILD_FILE } from "../src/routes/StaticRoutes.ts";
import { bootBrain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const BOOT_LIMIT = testLimit(120_000);

const Health = Schema.Struct({
  protocolVersion: Schema.Finite,
  build: Schema.optionalKey(Schema.String),
  time: Schema.Finite,
});

const decodeHealth = Schema.decodeUnknownEffect(Health);

const healthOf = (baseUrl: string) =>
  Effect.flatMap(
    Effect.promise(async () => {
      const response = await fetch(`${baseUrl}/health`);

      const body: unknown = await response.json();

      return body;
    }),
    decodeHealth
  );

describe("the brain's health", () => {
  it.live(
    "names the web build its web root holds and stamps the brain's time",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-health-build-");
        const webRoot = path.join(dir, "web");
        const empty = path.join(dir, "empty");

        yield* Effect.sync(() => {
          mkdirSync(webRoot, { recursive: true });
          mkdirSync(empty, { recursive: true });
          writeFileSync(
            path.join(webRoot, WEB_BUILD_FILE),
            JSON.stringify({ build: "build-2026-12-11" })
          );
        });

        const served = yield* bootBrain({
          dataDir: path.join(dir, "brain"),
          patch: { webRoot: Option.some(webRoot) },
          faux: false,
        });
        const before = yield* Clock.currentTimeMillis;
        const withBuild = yield* healthOf(served.server.baseUrl);
        const after = yield* Clock.currentTimeMillis;

        yield* served.stop;

        const bare = yield* bootBrain({
          dataDir: path.join(dir, "bare"),
          patch: { webRoot: Option.some(empty) },
          faux: false,
        });
        const withoutBuild = yield* healthOf(bare.server.baseUrl);

        yield* bare.stop;

        expect({
          build: withBuild.build,
          stamped:
            withBuild.time >= before - 1000 && withBuild.time <= after + 1000,
          bareBuild: "build" in withoutBuild,
          protocolVersion: withBuild.protocolVersion,
        }).toStrictEqual({
          build: "build-2026-12-11",
          stamped: true,
          bareBuild: false,
          protocolVersion: 1,
        });
      }).pipe(Effect.scoped),
    BOOT_LIMIT
  );
});
