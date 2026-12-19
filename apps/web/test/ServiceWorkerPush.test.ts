import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { assert, describe, it } from "@effect/vitest";
import { Array as Arr, Effect, Option } from "effect";

import { shownAnswerOf } from "../src/domain/PushRegistrar.ts";
import type { OpenAnswer, ShownAnswer } from "../src/domain/PushRegistrar.ts";
import { parseRoute } from "../src/domain/Route.ts";

const ORIGIN = "https://cairn.test";

const WORKER_SOURCE = readFileSync(
  path.join(import.meta.dirname, "..", "public", "sw.js"),
  "utf-8"
);

interface FakePort {
  postMessage(answer: ShownAnswer | OpenAnswer): void;
}

type FakeTimer = (fire: () => void, millis: number) => unknown;

interface FakeWindow {
  readonly url: string;
  readonly focused: boolean;
  readonly visibilityState: "visible" | "hidden";
  postMessage(question: unknown, transfer: ReadonlyArray<FakePort>): void;
}

interface FakeAnswerEvent {
  readonly data: ShownAnswer | OpenAnswer;
}

interface PushPayload {
  readonly title: string;
  readonly body: string;
  readonly kind: string;
  readonly threadId?: string;
  readonly sourceThreadId?: string;
  readonly tag?: string;
  readonly badge: number;
  readonly url?: unknown;
}

interface FakePushEvent {
  readonly data: { json(): PushPayload; text(): string };
  waitUntil(work: Promise<unknown>): void;
}

interface ShownNotification {
  readonly title: string;
  readonly data: unknown;
}

interface FakeClickEvent {
  readonly notification: { readonly data: unknown; close(): void };
  waitUntil(work: Promise<unknown>): void;
}

interface TapOutcome {
  readonly opened: ReadonlyArray<string>;
  readonly did: ReadonlyArray<string>;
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

  closed = false;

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
    close: () => {
      this.closed = true;
    },
  };

  readonly port2 = {
    postMessage: (answer: ShownAnswer | OpenAnswer) => {
      queueMicrotask(() => {
        for (const listener of this.listeners) {
          listener({ data: answer });
        }
      });
    },
  };
}

const payloadFrom = (sourceThreadId: string): PushPayload => ({
  title: "Run completed",
  body: `A run on thread ${sourceThreadId} completed.`,
  kind: "RunSettled",
  threadId: ROOT,
  sourceThreadId,
  tag: ROOT,
  badge: 3,
});

const workSettled = (
  fire: (waitUntil: (work: Promise<unknown>) => void) => void
) =>
  Effect.promise(async () => {
    const work: Array<Promise<unknown>> = [];

    fire((promise) => {
      work.push(promise);
    });

    await Promise.all(work);
  });

const startWorker = (
  matchAll: () =>
    | ReadonlyArray<FakeWindow | TappedWindow>
    | Promise<ReadonlyArray<FakeWindow | TappedWindow>>,
  isOpen: (id: string) => boolean = () => true,
  openWindow: (url: string) => void = () => {}
) => {
  const timers = new Map<symbol, number>();
  const channels: Array<FakeMessageChannel> = [];
  const pushListeners: Array<(event: FakePushEvent) => void> = [];
  const clickListeners: Array<(event: FakeClickEvent) => void> = [];
  const shown: Array<ShownNotification> = [];
  const badges: Array<number> = [];
  const opened: Array<string> = [];
  const waited: Array<number> = [];

  const worker = {
    location: { origin: ORIGIN },
    addEventListener: (
      type: string,
      listener: (event: FakePushEvent | FakeClickEvent) => void
    ) => {
      if (type === "push") {
        pushListeners.push(listener);
      }

      if (type === "notificationclick") {
        clickListeners.push(listener);
      }
    },
    skipWaiting: async () => {},
    clients: {
      claim: async () => {},
      matchAll,
      get: async (id: string) =>
        await Promise.resolve(isOpen(id) ? { id } : undefined),
      openWindow: async (url: string) => {
        opened.push(url);
        openWindow(url);
        await Promise.resolve();
      },
    },
    registration: {
      showNotification: (
        title: string,
        options: { readonly data: unknown }
      ) => {
        shown.push({ title, data: options.data });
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

  const setTimer: FakeTimer = (fire, millis) => {
    const timer = Symbol("timer");

    timers.set(timer, millis);
    waited.push(millis);
    setImmediate(() => {
      if (timers.delete(timer)) {
        fire();
      }
    });

    return timer;
  };

  vm.runInNewContext(WORKER_SOURCE, {
    self: worker,
    URL,
    MessageChannel: class extends FakeMessageChannel {
      constructor() {
        super();
        channels.push(this);
      }
    },
    setTimeout: setTimer,
    clearTimeout: (timer: symbol) => {
      timers.delete(timer);
    },
  });

  return {
    waited,
    isIdle: () =>
      timers.size === 0 && channels.every((channel) => channel.closed),
    shown,
    badges,
    opened,
    push: (payload: PushPayload) =>
      workSettled((waitUntil) => {
        for (const listener of pushListeners) {
          listener({
            data: { json: () => payload, text: () => JSON.stringify(payload) },
            waitUntil,
          });
        }
      }),
    tap: (data: unknown, close: () => void) =>
      workSettled((waitUntil) => {
        for (const listener of clickListeners) {
          listener({ notification: { data, close }, waitUntil });
        }
      }),
  };
};

const pushTo = (
  windows: ReadonlyArray<FakeWindow>,
  payload: PushPayload,
  matchAll: () =>
    | ReadonlyArray<FakeWindow>
    | Promise<ReadonlyArray<FakeWindow>> = () => windows
) =>
  Effect.gen(function* () {
    const worker = startWorker(matchAll);

    yield* worker.push(payload);

    return {
      notifications: worker.shown.map((notification) => notification.title),
      badges: worker.badges,
    } satisfies WorkerOutcome;
  });

interface TappedWindow {
  readonly id: string;
  readonly url: string;
  focus(): void | Promise<void>;
  postMessage(message: unknown, transfer: ReadonlyArray<FakePort>): void;
}

const received = (transfer: ReadonlyArray<FakePort>) => {
  for (const port of transfer) {
    port.postMessage({ type: "opened" });
  }
};

const tapped = (data: unknown, windowUrls: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const did: Array<string> = [];
    const worker = startWorker(() =>
      windowUrls.map((url) => ({
        id: url,
        url,
        focus: () => {
          did.push(`focus ${url}`);
        },
        postMessage: (message, transfer) => {
          did.push(`post ${JSON.stringify(message)}`);
          received(transfer);
        },
      }))
    );

    yield* worker.tap(data, () => {
      did.push("close");
    });

    return { opened: worker.opened, did } satisfies TapOutcome;
  });

const tapAfterPush = (
  payload: PushPayload,
  windowUrls: ReadonlyArray<string>
) =>
  Effect.gen(function* () {
    const worker = startWorker(() => []);

    yield* worker.push(payload);

    return yield* tapped(
      Option.getOrUndefined(
        Option.map(Arr.head(worker.shown), (notification) => notification.data)
      ),
      windowUrls
    );
  });

const REQUEST_PATH = `${threadPath(CHILD)}?approval=approval-one`;

const requestPush: PushPayload = {
  title: "A subagent needs you",
  body: "An approval is waiting (tool gate).",
  kind: "ApprovalWaiting",
  threadId: ROOT,
  sourceThreadId: CHILD,
  tag: ROOT,
  badge: 1,
  url: REQUEST_PATH,
};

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

const pageNamed = (
  id: string,
  heard: Array<string>,
  receives: boolean
): TappedWindow => ({
  id,
  url: `${ORIGIN}${threadPath(OTHER)}`,
  focus: () => {},
  postMessage: (message, transfer) => {
    heard.push(`${id} ${JSON.stringify(message)}`);

    if (receives) {
      received(transfer);
    }
  },
});

const openMessage = (url: string) => JSON.stringify({ type: "open", url });

describe("service worker tap", () => {
  it.effect("opens the request's own address when no window is open", () =>
    Effect.gen(function* () {
      const outcome = yield* tapAfterPush(requestPush, []);

      assert.deepStrictEqual(outcome.opened, [REQUEST_PATH]);
      assert.deepStrictEqual(outcome.did, ["close"]);
    })
  );

  it.effect("focuses the open window, then posts the request's address", () =>
    Effect.gen(function* () {
      const outcome = yield* tapAfterPush(requestPush, [
        "https://elsewhere.test/",
        `${ORIGIN}${threadPath(OTHER)}`,
      ]);

      assert.deepStrictEqual(outcome.opened, []);
      assert.deepStrictEqual(outcome.did, [
        "close",
        `focus ${ORIGIN}${threadPath(OTHER)}`,
        `post ${JSON.stringify({ type: "open", url: REQUEST_PATH })}`,
      ]);
    })
  );

  it.effect("posts once to a page that answers, and waits no longer", () =>
    Effect.gen(function* () {
      const heard: Array<string> = [];
      const worker = startWorker(
        () => [pageNamed("open", heard, true), pageNamed("other", heard, true)],
        () => false
      );

      yield* worker.tap({ url: REQUEST_PATH }, () => {});
      assert.deepStrictEqual(heard, [`open ${openMessage(REQUEST_PATH)}`]);
      assert.deepStrictEqual(worker.opened, []);
      assert.isTrue(worker.isIdle());
    })
  );

  it.effect("posts once to a page that is open and never answers", () =>
    Effect.gen(function* () {
      const heard: Array<string> = [];
      const worker = startWorker(() => [
        pageNamed("silent", heard, false),
        pageNamed("other", heard, false),
      ]);

      yield* worker.tap({ url: REQUEST_PATH }, () => {});
      assert.deepStrictEqual(heard, [`silent ${openMessage(REQUEST_PATH)}`]);
      assert.deepStrictEqual(worker.opened, []);
      assert.deepStrictEqual(worker.waited, [1000]);
      assert.isTrue(worker.isIdle());
    })
  );

  it.effect(
    "posts once more, to another window, when the page is gone without answering",
    () =>
      Effect.gen(function* () {
        const heard: Array<string> = [];
        const leaving = pageNamed("leaving", heard, false);
        const reloaded = pageNamed("reloaded", heard, false);
        const listed = [[leaving]];
        const worker = startWorker(
          () => listed.shift() ?? [leaving, reloaded],
          () => false
        );

        yield* worker.tap({ url: REQUEST_PATH }, () => {});
        assert.deepStrictEqual(heard, [
          `leaving ${openMessage(REQUEST_PATH)}`,
          `reloaded ${openMessage(REQUEST_PATH)}`,
        ]);
        assert.deepStrictEqual(worker.opened, []);
        assert.deepStrictEqual(worker.waited, [1000]);
      })
  );

  it.effect("opens a window when the only page is gone without answering", () =>
    Effect.gen(function* () {
      const heard: Array<string> = [];
      const listed = [[pageNamed("closed", heard, false)]];
      const worker = startWorker(
        () => listed.shift() ?? [],
        () => false,
        () => {
          throw new Error("not allowed to open a window");
        }
      );

      yield* worker.tap({ url: REQUEST_PATH }, () => {});
      assert.lengthOf(heard, 1);
      assert.deepStrictEqual(worker.opened, [REQUEST_PATH]);
    })
  );

  it.effect("goes elsewhere when the page cannot be posted to", () =>
    Effect.gen(function* () {
      const heard: Array<string> = [];
      const broken: TappedWindow = {
        ...pageNamed("broken", heard, false),
        postMessage: () => {
          throw new Error("the window is gone");
        },
      };
      const beside = startWorker(() => [
        broken,
        pageNamed("other", heard, false),
      ]);
      const alone = startWorker(() => [broken]);

      yield* beside.tap({ url: REQUEST_PATH }, () => {});
      yield* alone.tap({ url: REQUEST_PATH }, () => {});
      assert.deepStrictEqual(heard, [`other ${openMessage(REQUEST_PATH)}`]);
      assert.deepStrictEqual(beside.opened, []);
      assert.deepStrictEqual(alone.opened, [REQUEST_PATH]);
      assert.isTrue(beside.isIdle() && alone.isIdle());
    })
  );

  it.effect("still posts the address when the window cannot be focused", () =>
    Effect.gen(function* () {
      const heard: Array<string> = [];
      const worker = startWorker(() => [
        {
          ...pageNamed("unfocusable", heard, true),
          focus: async () => {
            await Promise.reject(new Error("not allowed to focus"));
          },
        },
      ]);

      yield* worker.tap({ url: REQUEST_PATH }, () => {});
      assert.deepStrictEqual(heard, [
        `unfocusable ${openMessage(REQUEST_PATH)}`,
      ]);
    })
  );

  it.effect(
    "opens the start page for a push that carries no safe address",
    () =>
      Effect.gen(function* () {
        for (const url of [
          undefined,
          7,
          "",
          "b/brain-home",
          "https://elsewhere.test/b/brain-home",
          "//elsewhere.test/b/brain-home",
          String.raw`/\elsewhere.test/b/brain-home`,
          "/.//elsewhere.test",
          "/a/..//elsewhere.test",
          "/..//elsewhere.test",
        ]) {
          const outcome = yield* tapAfterPush({ ...requestPush, url }, []);

          assert.deepStrictEqual(outcome.opened, ["/"], String(url));
        }
      })
  );

  it.effect("opens the start page for a notification shown earlier", () =>
    Effect.gen(function* () {
      for (const data of [
        { url: "/" },
        {},
        null,
        { url: "//elsewhere.test" },
        { url: "/.//elsewhere.test" },
      ]) {
        const outcome = yield* tapped(data, []);

        assert.deepStrictEqual(outcome.opened, ["/"]);
      }
    })
  );
});
