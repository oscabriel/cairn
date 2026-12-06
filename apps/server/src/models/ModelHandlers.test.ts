import { CairnRpcs } from "@cairn/protocol/Rpc";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { RpcTest } from "effect/rpc";

import { FauxModels, FAUX_MODEL } from "../brain/FauxModels.ts";
import { Database } from "../db/Database.ts";
import { migrations } from "../db/Migrations.ts";
import { FALLBACK_DEFAULTS, SessionHello } from "../rpc/SessionHandlers.ts";
import { StubHandlers } from "../rpc/StubHandlersTestKit.ts";
import { ViewerTest } from "../shell/ShellTestKit.ts";
import {
  SessionHelloWithModels,
  SettingsGetHandler,
  SettingsUpdateHandler,
} from "./ModelHandlers.ts";
import { PiModelSource } from "./PiModelSource.ts";
import { SettingsStore } from "./SettingsStore.ts";

const BaseHello = Layer.succeed(
  SessionHello,
  SessionHello.of({
    build: "dev",
    defaults: Effect.succeed(FALLBACK_DEFAULTS),
    vapidPublicKey: Effect.succeedNone,
  })
);

const TestLayer = SessionHelloWithModels.pipe(
  Layer.provide(BaseHello),
  Layer.provide(
    PiModelSource.layerFromModelSource.pipe(
      Layer.provide(FauxModels.layer({ tokensPerSecond: 1000, settings: {} }))
    )
  ),
  Layer.provide(
    SettingsStore.layerNoDeps.pipe(
      Layer.provide(Database.layerTest(migrations))
    )
  )
);

describe("the hello's new-thread defaults", () => {
  it.effect("come from the model catalog and keep the base hello", () =>
    Effect.gen(function* () {
      const hello = yield* SessionHello;

      assert.strictEqual(hello.build, "dev");
      assert.deepStrictEqual((yield* hello.defaults).model, FAUX_MODEL);
      assert.isTrue(Option.isNone(yield* hello.vapidPublicKey));
    }).pipe(Effect.provide(TestLayer))
  );
});

const SettingsHandlers = Layer.mergeAll(
  StubHandlers,
  Layer.mergeAll(SettingsGetHandler, SettingsUpdateHandler).pipe(
    Layer.provide(
      SettingsStore.layerNoDeps.pipe(
        Layer.provide(Database.layerTest(migrations))
      )
    )
  )
).pipe(Layer.provideMerge(ViewerTest));

describe("settings.update", () => {
  it.effect("changes the present keys and keeps the absent ones", () =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(CairnRpcs);

      const before = yield* client["settings.get"]();

      const after = yield* client["settings.update"]({
        autoSettleDays: Option.none(),
        titleModel: Option.none(),
        bridgeEnabled: Option.some(!before.bridgeEnabled),
        bridgeGenerationCap: Option.none(),
        defaultBudget: Option.none(),
      });

      assert.deepStrictEqual(after, {
        ...before,
        bridgeEnabled: !before.bridgeEnabled,
      });
      assert.deepStrictEqual(yield* client["settings.get"](), after);
    }).pipe(Effect.scoped, Effect.provide(SettingsHandlers))
  );
});
