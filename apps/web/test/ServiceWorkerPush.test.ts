import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { shownAnswerOf } from "../src/domain/PushRegistrar.ts";
import type { ShownAnswer } from "../src/domain/PushRegistrar.ts";
import { parseRoute } from "../src/domain/Route.ts";

const ORIGIN = "https://cairn.test";

const WORKER_SOURCE = readFileSync(
  path.join(import.meta.dirname, "..", "public", "sw.js"),
  "utf-8"
);

interface FakePort {
  postMessage(answer: ShownAnswer): void;
}

interface FakeWindow {
  readonly url: string;
  readonly focused: boolean;
  readonly visibilityState: "visible" | "hidden";
  postMessage(question: unknown, transfer: ReadonlyArray<FakePort>): void;
}

interface FakeAnswerEvent {
  readonly data: ShownAnswer;
}

interface PushPayload {
  readonly title: string;
  readonly body: string;
  readonly kind: string;
  readonly threadId?: string;
  readonly sourceThreadId?: string;
  readonly tag?: string;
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

const threadPath = (threadId: string): string => `/b/brain-home/t/${threadId}`;

const windowAt = (
  loadedAt: string,
  shownAt: Option.Option<string>,
  focused: boolean,
  visibilityState: "visible" | "hidden"
): FakeWindow => ({
  url: `${ORIGIN}${loadedAt}`,
  focused,
  visibilityState,
  postMessage: (question, transfer) => {
    for (const shownPath of Option.toArray(shownAt)) {
      for (const answer of Option.toArray(
        shownAnswerOf(question, parseRoute(shownPath))
      )) {
        for (const port of transfer) {
          port.postMessage(answer);
        }
      }
    }
  },
});

const windowOn = (
  threadId: string,
  focused: boolean,
  visibilityState: "visible" | "hidden"
): FakeWindow =>
  windowAt(
    threadPath(threadId),
    Option.some(threadPath(threadId)),
    focused,
    visibilityState
  );

class FakeMessageChannel {
  readonly listeners: Array<(event: FakeAnswerEvent) => void> = [];

  readonly port1 = {
    addEventListener: (
      type: string,
      listener: (event: FakeAnswerEvent) => void
    ) => {
      if (type === "message") {
        this.listeners.push(listener);
      }
    },
    start: () => {},
    close: () => {},
  };

  readonly port2 = {
    postMessage: (answer: ShownAnswer) => {
      queueMicrotask(() => {
        for (const listener of this.listeners) {
          listener({ data: answer });
        }
      });
    },
  };
}

const soonAfter = (fire: () => void) => setTimeout(fire, 0);

const payloadFrom = (sourceThreadId: string): PushPayload => ({
  title: "Run completed",
  body: `A run on thread ${sourceThreadId} completed.`,
  kind: "RunSettled",
  threadId: ROOT,
  sourceThreadId,
  tag: ROOT,
  badge: 3,
});

const pushTo = (
  windows: ReadonlyArray<FakeWindow>,
  payload: PushPayload,
  matchAll: () =>
    | ReadonlyArray<FakeWindow>
    | Promise<ReadonlyArray<FakeWindow>> = () => windows
) =>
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
        matchAll,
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

    vm.runInNewContext(WORKER_SOURCE, {
      self: worker,
      URL,
      MessageChannel: FakeMessageChannel,
      setTimeout: soonAfter,
      clearTimeout,
    });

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

  it.effect(
    "shows no notification for the thread a window moved to after it loaded",
    () =>
      Effect.gen(function* () {
        const outcome = yield* pushTo(
          [
            windowAt(
              threadPath(OTHER),
              Option.some(threadPath(CHILD)),
              true,
              "visible"
            ),
          ],
          payloadFrom(CHILD)
        );

        assert.deepStrictEqual(outcome.notifications, []);
        assert.deepStrictEqual(outcome.badges, [3]);
      })
  );

  it.effect(
    "shows the notification for the thread a window was loaded on and left",
    () =>
      Effect.gen(function* () {
        const outcome = yield* pushTo(
          [
            windowAt(
              threadPath(CHILD),
              Option.some(threadPath(OTHER)),
              true,
              "visible"
            ),
          ],
          payloadFrom(CHILD)
        );

        assert.deepStrictEqual(outcome.notifications, ["Run completed"]);
        assert.deepStrictEqual(outcome.badges, [3]);
      })
  );

  it.effect("shows no notification in an app opened at its start page", () =>
    Effect.gen(function* () {
      const outcome = yield* pushTo(
        [windowAt("/", Option.some(threadPath(ROOT)), true, "visible")],
        payloadFrom(CHILD)
      );

      assert.deepStrictEqual(outcome.notifications, []);
      assert.deepStrictEqual(outcome.badges, [3]);
    })
  );

  it.effect("shows the notification when the window never answers", () =>
    Effect.gen(function* () {
      const outcome = yield* pushTo(
        [windowAt(threadPath(CHILD), Option.none(), true, "visible")],
        payloadFrom(CHILD)
      );

      assert.deepStrictEqual(outcome.notifications, ["Run completed"]);
      assert.deepStrictEqual(outcome.badges, [3]);
    })
  );

  it.effect("shows the notification when the windows cannot be listed", () =>
    Effect.gen(function* () {
      const outcome = yield* pushTo(
        [windowOn(CHILD, true, "visible")],
        payloadFrom(CHILD),
        async () => await Promise.reject(new Error("clients unavailable"))
      );

      assert.deepStrictEqual(outcome.notifications, ["Run completed"]);
      assert.deepStrictEqual(outcome.badges, [3]);
    })
  );

  it.effect("shows the notification for a push that names no thread", () =>
    Effect.gen(function* () {
      const outcome = yield* pushTo([windowOn(CHILD, true, "visible")], {
        title: "Run completed",
        body: "A run completed.",
        kind: "RunSettled",
        badge: 3,
      });

      assert.deepStrictEqual(outcome.notifications, ["Run completed"]);
      assert.deepStrictEqual(outcome.badges, [3]);
    })
  );
});
