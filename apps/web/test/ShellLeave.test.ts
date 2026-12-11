import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Layer, Scope } from "effect";

import { BrowserSignals } from "../src/domain/BrowserSignals.ts";
import {
  attentionClearedOnLeave,
  BASE_ICON_HREF,
} from "../src/features/shell/PageSignals.ts";

describe("leaving the shell", () => {
  it.effect("puts the plain favicon back and clears the app badge", () =>
    Effect.gen(function* () {
      const shown: Array<string> = [];
      const record = (line: string) =>
        Effect.sync(() => {
          shown.push(line);
        });
      const signals = Layer.succeed(
        BrowserSignals,
        BrowserSignals.of({
          showIcon: (href) => record(`icon ${href}`),
          showBadge: (count) => record(`badge ${String(count)}`),
          closeNotifications: () => Effect.void,
          sharePresence: () => Effect.void,
          otherTabs: Effect.succeed([]),
          armChime: () => Effect.void,
          playChime: () => Effect.void,
        })
      );
      const scope = yield* Scope.make();

      yield* Layer.buildWithScope(
        attentionClearedOnLeave.pipe(Layer.provide(signals)),
        scope
      );

      assert.deepStrictEqual(shown, []);

      yield* Scope.close(scope, Exit.void);

      assert.deepStrictEqual(shown, [`icon ${BASE_ICON_HREF}`, "badge 0"]);
    })
  );
});
