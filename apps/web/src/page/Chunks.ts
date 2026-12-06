import { Duration, Effect, Schedule } from "effect";
import { Command, Component } from "effect/ui";

import { preloadPopovers } from "../composer/Card.ts";
import { INTERACTIVE_MARK } from "../load/LoadMark.ts";
import { preloadShellOverlays } from "../shell/Layout.ts";

export const SettingsPage = Component.lazy("SettingsPage", async () => {
  const loaded = await import("../settings/Page.ts");

  return loaded.SettingsPageComponent;
});

export const UsagePage = Component.lazy("UsagePage", async () => {
  const loaded = await import("../meters/UsageView.ts");

  return loaded.UsagePageComponent;
});

export const preloadChunks = async (): Promise<void> => {
  await Promise.allSettled([
    SettingsPage.preload(),
    UsagePage.preload(),
    preloadPopovers(),
    preloadShellOverlays(),
  ]);
};

const MARK_POLL = Duration.millis(100);

const MARK_WAIT = Duration.seconds(30);

export const WARM_DELAY = Duration.seconds(1);

const isInteractive = () =>
  performance.getEntriesByName(INTERACTIVE_MARK).length > 0;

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
