import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

const ORIGIN = "https://cairn.test";

const WORKER_SOURCE = readFileSync(
  path.join(import.meta.dirname, "..", "public", "sw.js"),
  "utf-8"
);

interface FakeWindow {
  readonly url: string;
  readonly focused: boolean;
  readonly visibilityState: "visible" | "hidden";
}

interface PushPayload {
  readonly title: string;
  readonly body: string;
  readonly kind: string;
  readonly threadId: string;
  readonly sourceThreadId: string;
  readonly tag: string;
  readonly badge: number;
}

interface FakePushEvent {
  readonly data: { json(): PushPayload; text(): string };
  waitUntil(work: Promise<unknown>): void;
}

interface WorkerOutcome {
  readonly notifications: ReadonlyArray<string>;
  readonly badges: ReadonlyArray<number>;
}

const ROOT = "thread-project";

const CHILD = "thread-subagent";

const OTHER = "thread-garden";

const windowOn = (
  threadId: string,
  focused: boolean,
  visibilityState: "visible" | "hidden"
): FakeWindow => ({
  url: `${ORIGIN}/b/brain-home/t/${threadId}`,
  focused,
  visibilityState,
});

const payloadFrom = (sourceThreadId: string): PushPayload => ({
  title: "Run completed",
  body: `A run on thread ${sourceThreadId} completed.`,
  kind: "RunSettled",
  threadId: ROOT,
  sourceThreadId,
  tag: ROOT,
  badge: 3,
});

const pushTo = (windows: ReadonlyArray<FakeWindow>, payload: PushPayload) =>
  Effect.gen(function* () {
    const pushListeners: Array<(event: FakePushEvent) => void> = [];
    const notifications: Array<string> = [];
    const badges: Array<number> = [];
    const work: Array<Promise<unknown>> = [];

    const worker = {
      location: { origin: ORIGIN },
      addEventListener: (
        type: string,
        listener: (event: FakePushEvent) => void
      ) => {
        if (type === "push") {
          pushListeners.push(listener);
        }
      },
      skipWaiting: async () => {},
      clients: {
        claim: async () => {},
        matchAll: () => windows,
        openWindow: async () => {},
      },
      registration: {
        showNotification: (title: string) => {
          notifications.push(title);
        },
      },
      navigator: {
        setAppBadge: (count: number) => {
          badges.push(count);
        },
        clearAppBadge: () => {
          badges.push(0);
        },
      },
    };

    vm.runInNewContext(WORKER_SOURCE, { self: worker, URL });

    for (const listener of pushListeners) {
      listener({
        data: { json: () => payload, text: () => JSON.stringify(payload) },
        waitUntil: (promise) => {
          work.push(promise);
        },
      });
    }

    yield* Effect.promise(async () => {
      await Promise.all(work);
    });

    return { notifications, badges } satisfies WorkerOutcome;
  });

describe("service worker push", () => {
  it.effect(
    "shows no notification for the thread on screen and still sets the badge",
    () =>
      Effect.gen(function* () {
        const outcome = yield* pushTo(
          [windowOn(CHILD, true, "visible")],
          payloadFrom(CHILD)
        );

        assert.deepStrictEqual(outcome.notifications, []);
        assert.deepStrictEqual(outcome.badges, [3]);
      })
  );

  it.effect("shows no notification while the push's root is on screen", () =>
    Effect.gen(function* () {
      const outcome = yield* pushTo(
        [windowOn(OTHER, false, "visible"), windowOn(ROOT, true, "visible")],
        payloadFrom(CHILD)
      );

      assert.deepStrictEqual(outcome.notifications, []);
      assert.deepStrictEqual(outcome.badges, [3]);
    })
  );

  it.effect("shows the notification when the thread's window is hidden", () =>
    Effect.gen(function* () {
      const outcome = yield* pushTo(
        [windowOn(CHILD, true, "hidden")],
        payloadFrom(CHILD)
      );

      assert.deepStrictEqual(outcome.notifications, ["Run completed"]);
      assert.deepStrictEqual(outcome.badges, [3]);
    })
  );

  it.effect(
    "shows the notification when the thread's window is not focused",
    () =>
      Effect.gen(function* () {
        const outcome = yield* pushTo(
          [windowOn(CHILD, false, "visible")],
          payloadFrom(CHILD)
        );

        assert.deepStrictEqual(outcome.notifications, ["Run completed"]);
      })
  );

  it.effect(
    "shows the notification when the focused window shows another thread",
    () =>
      Effect.gen(function* () {
        const outcome = yield* pushTo(
          [windowOn(OTHER, true, "visible")],
          payloadFrom(CHILD)
        );

        assert.deepStrictEqual(outcome.notifications, ["Run completed"]);
        assert.deepStrictEqual(outcome.badges, [3]);
      })
  );
});
