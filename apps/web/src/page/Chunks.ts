// The views a cold load never draws, each its own chunk (ADR 0021, amended 2026-11-10): the
// settings page, the usage page, the composer's popovers (the model picker and its menus), the
// add-project picker, the work and goal panels, the refresh confirm and the rename and remove
// dialog. Each is a `Component.lazy`, fetched the first time it is placed; their state, Messages
// and updates stay in the entry (`Budget.test.ts` judges that they are chunks).
//
// Every chunk is fetched once more ahead of need a second after the page is interactive
// (`WarmChunks`), so a later open draws at once and the load judge's count of requests before
// interactive is unchanged. A fetch that fails is left: the view's own placement asks again.

import { Duration, Effect, Schedule } from "effect";
import { Command, Component } from "effect/ui";

import { preloadPopovers } from "../composer/Card.ts";
import { INTERACTIVE_MARK } from "../load/LoadMark.ts";
import { preloadShellOverlays } from "../shell/Layout.ts";

/** The settings page (`settings/Page.ts`), its own chunk. */
export const SettingsPage = Component.lazy("SettingsPage", async () => {
  const loaded = await import("../settings/Page.ts");

  return loaded.SettingsPageComponent;
});

/** The usage page and its budget forms (`meters/UsageView.ts`), its own chunk. */
export const UsagePage = Component.lazy("UsagePage", async () => {
  const loaded = await import("../meters/UsageView.ts");

  return loaded.UsagePageComponent;
});

/** Fetches every deferred view's chunk; a failed fetch is left for its view to ask again. */
export const preloadChunks = async (): Promise<void> => {
  await Promise.allSettled([
    SettingsPage.preload(),
    UsagePage.preload(),
    preloadPopovers(),
    preloadShellOverlays(),
  ]);
};

/** How often the warm-up looks for the interactive mark, and how long it looks. */
const MARK_POLL = Duration.millis(100);

const MARK_WAIT = Duration.seconds(30);

/**
 * How long after the mark the warm-up waits: the load judge counts the requests that start before
 * it reads the mark, a few frames after the page sets it.
 */
export const WARM_DELAY = Duration.seconds(1);

const isInteractive = () =>
  performance.getEntriesByName(INTERACTIVE_MARK).length > 0;

/**
 * Waits for the page to be interactive (or gives up looking after `MARK_WAIT`), then a second
 * more, then fetches every deferred chunk at once.
 */
export const WarmChunks = Command.make("cairn/root/WarmChunks", {}, () =>
  Effect.gen(function* () {
    yield* Effect.sync(isInteractive).pipe(
      Effect.repeat({
        until: (interactive) => interactive,
        schedule: Schedule.spaced(MARK_POLL),
      }),
      Effect.timeoutOption(MARK_WAIT)
    );
    yield* Effect.sleep(WARM_DELAY);
    yield* Effect.promise(preloadChunks);

    return Component.noop;
  })
);
