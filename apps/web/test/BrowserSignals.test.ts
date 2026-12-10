import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Exit, Layer, Option, Schedule, Scope } from "effect";

import { BrowserSignals, ICON_LINK_ID } from "../src/domain/BrowserSignals.ts";
import type { TabPresence } from "../src/domain/BrowserSignals.ts";
import { BRAIN_A, BRAIN_B, THREAD } from "./Fixtures.ts";

const openTab = Effect.fn("openTab")(function* (scope: Scope.Closeable) {
  const built = yield* Layer.buildWithScope(BrowserSignals.layerBrowser, scope);

  return Context.get(built, BrowserSignals);
});

const tabsSeenBy = (
  signals: BrowserSignals["Service"],
  seen: (tabs: ReadonlyArray<TabPresence>) => boolean
) =>
  signals.otherTabs.pipe(
    Effect.repeat({ schedule: Schedule.spaced("5 millis"), until: seen }),
    Effect.timeout("2 seconds")
  );

describe("the browser's signals", () => {
  it.live(
    "tabs learn each other's presence, a later tab learns an earlier one, and a closed tab leaves",
    () =>
      Effect.gen(function* () {
        const earlierScope = yield* Scope.make();
        const earlier = yield* openTab(earlierScope);
        const watching: TabPresence = {
          brainId: BRAIN_A,
          visible: true,
          threadId: Option.some(THREAD),
          chimes: true,
        };

        yield* earlier.sharePresence(watching);

        const laterScope = yield* Scope.make();
        const later = yield* openTab(laterScope);
        const elsewhere: TabPresence = {
          brainId: BRAIN_B,
          visible: false,
          threadId: Option.none(),
          chimes: false,
        };

        assert.deepStrictEqual(
          yield* tabsSeenBy(later, (tabs) => tabs.length > 0),
          [watching]
        );

        yield* later.sharePresence(elsewhere);

        assert.deepStrictEqual(
          yield* tabsSeenBy(earlier, (tabs) => tabs.length > 0),
          [elsewhere]
        );

        yield* Scope.close(earlierScope, Exit.void);

        assert.deepStrictEqual(
          yield* tabsSeenBy(later, (tabs) => tabs.length === 0),
          []
        );

        yield* Scope.close(laterScope, Exit.void);
      })
  );

  it.live("draws the icon on the page's icon link", () =>
    Effect.gen(function* () {
      const link = globalThis.document.createElement("link");

      link.id = ICON_LINK_ID;
      link.rel = "icon";
      link.setAttribute("href", "/icons/favicon.svg");
      globalThis.document.head.append(link);

      const scope = yield* Scope.make();
      const signals = yield* openTab(scope);

      yield* signals.showIcon("data:image/svg+xml,stones");

      assert.strictEqual(
        globalThis.document
          .querySelector(`#${ICON_LINK_ID}`)
          ?.getAttribute("href"),
        "data:image/svg+xml,stones"
      );

      yield* Scope.close(scope, Exit.void);
      link.remove();
    })
  );
});
