import { launchRunId } from "@cairn/domain/aggregates/Thread";
import { BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { RunActivity } from "@cairn/domain/Types";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import { Component, Query } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { BrainCatalog } from "../src/domain/BrainCatalog.ts";
import { Navigation } from "../src/domain/Navigation.ts";
import { formatRoute, Route } from "../src/domain/Route.ts";
import {
  ShellCache,
  threadKeyOf,
  threadMetaKeyOf,
} from "../src/domain/ShellCache.ts";
import {
  THREAD_CACHE_MAX_AGE,
  THREAD_CACHE_MAX_THREADS,
  THREAD_CACHE_MAX_TOTAL_LENGTH,
  THREAD_CACHE_MAX_WINDOW_LENGTH,
  ThreadCache,
} from "../src/domain/ThreadCache.ts";
import {
  AwaitThreadIntent,
  ProjectThreadsMessage,
  ProjectThreadsNoDeps,
} from "../src/features/shell/ProjectThreads.ts";
import {
  DeviceNetworkReader,
  makePrefetchThread,
  PrefetchThread,
} from "../src/features/shell/ThreadPrefetch.ts";
import type { DeviceNetwork } from "../src/features/shell/ThreadPrefetch.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { TranscriptPaging } from "../src/queries/TranscriptPaging.ts";
import { SAVE_QUIET, TranscriptQuery } from "../src/queries/TranscriptQuery.ts";
import {
  applyEvent,
  emptyTranscript,
  hasEarlier,
} from "../src/queries/TranscriptState.ts";
import type {
  TranscriptKey,
  TranscriptState,
} from "../src/queries/TranscriptState.ts";
import type {
  TranscriptItem,
  TranscriptRole,
  TranscriptWindow,
} from "../src/queries/TranscriptWire.ts";
import type { Dial, FakeServer, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, pairAll, serverOf, urlOf } from "./FakeBrain.ts";
import { machinesView } from "./Fixtures.ts";

const attic = (): FakeServer =>
  serverOf("attic.example.test", "Attic", "attic-token");

const BRAIN = BrainId.make("brain-attic");

const OTHER_BRAIN = BrainId.make("brain-cellar");

const PROJECT = ProjectId.make("project-garden");

const THREAD = ThreadId.make("thread-garden");

const KEY: TranscriptKey = { brainId: BRAIN, threadId: THREAD };

const itemAt = (
  offset: number,
  role: TranscriptRole = "user",
  entryId: number = offset + 100,
  content = `entry ${String(offset)}`
): TranscriptItem => ({
  offset,
  entryId,
  kind: "message",
  role,
  from: null,
  content,
  data: null,
  truncated: false,
});

const windowOf = (
  entriesOffset: number,
  activeEntries: number,
  items: ReadonlyArray<TranscriptItem>
): TranscriptWindow => ({ entriesOffset, activeEntries, items });

const range = (from: number, to: number): ReadonlyArray<number> =>
  Array.from({ length: to - from }, (_, index) => from + index);

const synced = (
  key: TranscriptKey,
  window: TranscriptWindow
): TranscriptState =>
  applyEvent(emptyTranscript(key), { _tag: "Snapshot", window });

const offsetsOf = (state: TranscriptState) =>
  state.items.map((item) => item.offset);

const keyOf = (index: number): TranscriptKey => ({
  brainId: BRAIN,
  threadId: ThreadId.make(`thread-${String(index)}`),
});

const pairHere = (brainIds: ReadonlyArray<BrainId>) =>
  Effect.gen(function* () {
    const catalog = yield* BrainCatalog;

    yield* Effect.forEach(
      brainIds,
      (brainId) =>
        catalog.addOrUpdate({
          brainId,
          name: brainId,
          url: urlOf(`https://${brainId}.example`),
          deviceId: Option.none(),
          authMode: "device",
          sameOrigin: false,
        }),
      { discard: true }
    );
  });

const runOf = (activity: RunActivity, runId = Option.none<string>()) => ({
  activity,
  runId: Option.map(runId, launchRunIdOf),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
});

const launchRunIdOf = (threadId: string) =>
  launchRunId(ThreadId.make(threadId));

const sidebarListing = (threadIds: ReadonlyArray<ThreadId>): ShellSidebar =>
  shellSidebarOf({
    projects: [],
    threads: threadIds.map((threadId) => ({
      threadId,
      projectId: PROJECT,
      lineage: Option.none(),
      title: Option.some("Garden"),
      model: Option.none(),
      run: runOf("idle"),
      requestedAt: Schema.decodeSync(Schema.DateTimeUtcFromString)(
        "2026-12-01T10:00:00Z"
      ),
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    })),
    requests: [],
    goals: [],
    visits: [],
  });

const caches = Layer.mergeAll(
  ThreadCache.layerNoDeps,
  ShellCache.layerNoDeps
).pipe(
  Layer.provideMerge(
    Layer.merge(
      KeyValueStore.layerMemory,
      BrainCatalog.layerNoDeps.pipe(
        Layer.provide(Layer.fresh(KeyValueStore.layerMemory))
      )
    )
  )
);

describe("a thread's window on this device", () => {
  it.effect("opens the window kept for a paired brain as it was kept", () =>
    Effect.gen(function* () {
      const cache = yield* ThreadCache;
      const state = synced(KEY, windowOf(2, 4, [itemAt(2), itemAt(3)]));

      yield* pairHere([BRAIN]);
      yield* cache.keep(state);

      const opened = yield* cache.window(KEY);

      assert.isTrue(Option.isSome(opened));
      assert.deepStrictEqual(
        Option.map(opened, offsetsOf),
        Option.some([2, 3])
      );
      assert.deepStrictEqual(
        Option.map(opened, (shown) => [
          shown.entriesOffset,
          shown.activeEntries,
        ]),
        Option.some([2, 4])
      );
      assert.isTrue(
        Option.exists(
          opened,
          (shown) =>
            shown.queue.items.length === 0 &&
            shown.live.text === "" &&
            Option.isNone(shown.context)
        )
      );
    }).pipe(Effect.provide(caches))
  );

  it.effect("keeps no window for a thread that shows nothing yet", () =>
    Effect.gen(function* () {
      const cache = yield* ThreadCache;
      const store = yield* KeyValueStore.KeyValueStore;

      yield* pairHere([BRAIN]);
      yield* cache.keep(synced(KEY, windowOf(0, 0, [])));

      assert.deepStrictEqual(yield* store.keys, []);
      assert.isTrue(Option.isNone(yield* cache.window(KEY)));
    }).pipe(Effect.provide(caches))
  );

  it.effect(
    "drops a window of a brain no longer paired here, or kept over seven days ago",
    () =>
      Effect.gen(function* () {
        const cache = yield* ThreadCache;
        const store = yield* KeyValueStore.KeyValueStore;
        const elsewhere: TranscriptKey = {
          brainId: OTHER_BRAIN,
          threadId: THREAD,
        };

        yield* pairHere([BRAIN]);
        yield* cache.keep(synced(elsewhere, windowOf(0, 1, [itemAt(0)])));

        assert.isTrue(Option.isNone(yield* cache.window(elsewhere)));
        assert.deepStrictEqual(yield* store.keys, []);

        yield* cache.keep(synced(KEY, windowOf(0, 1, [itemAt(0)])));
        yield* TestClock.adjust(
          Duration.sum(THREAD_CACHE_MAX_AGE, Duration.minutes(1))
        );

        assert.isTrue(Option.isNone(yield* cache.window(KEY)));
        assert.deepStrictEqual(yield* store.keys, []);
      }).pipe(Effect.provide(caches))
  );

  it.effect("drops a stored window this build cannot read", () =>
    Effect.gen(function* () {
      const cache = yield* ThreadCache;
      const store = yield* KeyValueStore.KeyValueStore;

      yield* pairHere([BRAIN]);
      yield* store.set(threadKeyOf(BRAIN, THREAD), '{"items":"none"}');

      assert.isTrue(Option.isNone(yield* cache.window(KEY)));
      assert.deepStrictEqual(yield* store.keys, []);
    }).pipe(Effect.provide(caches))
  );

  it.effect(
    "keeps the twenty threads saved last and evicts the oldest first",
    () =>
      Effect.gen(function* () {
        const cache = yield* ThreadCache;

        yield* pairHere([BRAIN]);
        yield* Effect.forEach(
          range(0, THREAD_CACHE_MAX_THREADS + 1),
          (index) =>
            Effect.andThen(
              TestClock.adjust(Duration.seconds(1)),
              cache.keep(synced(keyOf(index), windowOf(0, 1, [itemAt(0)])))
            ),
          { discard: true }
        );

        assert.strictEqual(THREAD_CACHE_MAX_THREADS, 20);
        assert.isTrue(Option.isNone(yield* cache.window(keyOf(0))));
        assert.isTrue(Option.isSome(yield* cache.window(keyOf(1))));
        assert.isTrue(
          Option.isSome(yield* cache.window(keyOf(THREAD_CACHE_MAX_THREADS)))
        );
      }).pipe(Effect.provide(caches))
  );

  it.effect(
    "keeps a thread's newest entries within its length and all threads within theirs",
    () =>
      Effect.gen(function* () {
        const cache = yield* ThreadCache;
        const store = yield* KeyValueStore.KeyValueStore;
        const entry = "x".repeat(500 * 1024);
        const long = synced(
          KEY,
          windowOf(
            0,
            8,
            range(0, 8).map((offset) =>
              itemAt(offset, "assistant", offset + 100, entry)
            )
          )
        );

        yield* pairHere([BRAIN]);
        yield* cache.keep(long);

        const kept = yield* cache.window(KEY);
        const stored = (yield* store.get(threadKeyOf(BRAIN, THREAD))) ?? "";

        assert.deepStrictEqual(
          Option.map(kept, offsetsOf),
          Option.some([4, 5, 6, 7])
        );
        assert.isTrue(Option.exists(kept, hasEarlier));
        assert.isAtMost(stored.length, THREAD_CACHE_MAX_WINDOW_LENGTH);

        const threads = Math.ceil(
          THREAD_CACHE_MAX_TOTAL_LENGTH / stored.length
        );

        yield* Effect.forEach(
          range(1, threads + 1),
          (index) =>
            Effect.andThen(
              TestClock.adjust(Duration.seconds(1)),
              cache.keep({ ...long, threadId: keyOf(index).threadId })
            ),
          { discard: true }
        );

        const lengths = yield* Effect.forEach(
          (yield* store.keys).filter((key) => key.startsWith("thread:")),
          (key) => Effect.map(store.get(key), (text) => text?.length ?? 0)
        );

        assert.isAtMost(
          lengths.reduce((total, length) => total + length, 0),
          THREAD_CACHE_MAX_TOTAL_LENGTH
        );
        assert.isTrue(Option.isNone(yield* cache.window(KEY)));
        assert.isTrue(Option.isSome(yield* cache.window(keyOf(threads))));
      }).pipe(Effect.provide(caches))
  );

  it.effect(
    "forgets a thread the shell no longer lists, and every thread of a brain removed here",
    () =>
      Effect.gen(function* () {
        const cache = yield* ThreadCache;
        const shells = yield* ShellCache;
        const store = yield* KeyValueStore.KeyValueStore;
        const archived = keyOf(1);

        yield* pairHere([BRAIN, OTHER_BRAIN]);
        yield* cache.keep(synced(KEY, windowOf(0, 1, [itemAt(0)])));
        yield* cache.keep(synced(archived, windowOf(0, 1, [itemAt(0)])));
        yield* cache.keep(
          synced(
            { brainId: OTHER_BRAIN, threadId: THREAD },
            windowOf(0, 1, [itemAt(0)])
          )
        );
        yield* shells.keep(BRAIN, sidebarListing([THREAD]));

        assert.isTrue(Option.isSome(yield* cache.window(KEY)));
        assert.isTrue(Option.isNone(yield* cache.window(archived)));
        assert.isFalse(
          (yield* store.keys).includes(
            threadMetaKeyOf(BRAIN, archived.threadId)
          )
        );

        yield* cache.keep(synced(archived, windowOf(0, 2, [itemAt(1)])));

        assert.isTrue(Option.isNone(yield* cache.window(archived)));

        yield* shells.forget([BRAIN]);

        assert.isTrue(Option.isNone(yield* cache.window(KEY)));
        assert.isTrue(
          Option.isSome(
            yield* cache.window({ brainId: OTHER_BRAIN, threadId: THREAD })
          )
        );
      }).pipe(Effect.provide(caches))
  );
});

describe("a cached window meeting the brain's snapshot", () => {
  it("drops the cached rows when the snapshot shows another lineage", () => {
    const cached = synced(
      KEY,
      windowOf(
        0,
        5,
        range(0, 5).map((at) => itemAt(at))
      )
    );
    const reset = applyEvent(cached, {
      _tag: "Snapshot",
      window: windowOf(3, 6, [
        itemAt(3, "user", 900),
        itemAt(4, "assistant", 901),
        itemAt(5, "user", 902),
      ]),
    });

    assert.deepStrictEqual(offsetsOf(reset), [3, 4, 5]);
    assert.strictEqual(reset.entriesOffset, 3);
    assert.deepStrictEqual(
      reset.items.map((item) => item.entryId),
      [900, 901, 902]
    );
  });

  it("leaves no gap when the snapshot starts past everything cached", () => {
    const cached = synced(
      KEY,
      windowOf(
        0,
        4,
        range(0, 4).map((at) => itemAt(at))
      )
    );
    const caughtUp = applyEvent(cached, {
      _tag: "Snapshot",
      window: windowOf(60, 62, [itemAt(60), itemAt(61, "assistant")]),
    });

    assert.deepStrictEqual(offsetsOf(caughtUp), [60, 61]);
    assert.strictEqual(caughtUp.entriesOffset, 60);
    assert.isTrue(hasEarlier(caughtUp));
  });
});

const awaitState = (
  states: Queue.Queue<TranscriptState>,
  done: (state: TranscriptState) => boolean
): Effect.Effect<TranscriptState> =>
  Queue.take(states).pipe(
    Effect.filterOrElse(done, () => awaitState(states, done))
  );

const transcriptOver = (
  server: FakeServer,
  dials: Queue.Queue<Dial>,
  seen: Array<SeenRequest>
) => {
  const target: BrainTarget = {
    baseUrl: urlOf(`http://${server.host}`),
    token: Option.some(Redacted.make(server.token)),
  };
  const access = Layer.succeed(
    BrainAccess,
    BrainAccess.of({
      targetOf: () => Effect.succeed(target),
      report: () => Effect.void,
    })
  );

  return TranscriptQuery.layerNoDeps.pipe(
    Layer.provideMerge(TranscriptPaging.layer),
    Layer.provideMerge(ThreadCache.layerNoDeps),
    Layer.provideMerge(Query.layer()),
    Layer.provideMerge(access),
    Layer.provideMerge(KeyValueStore.layerMemory),
    Layer.provideMerge(fakeBrainsLayer([server], seen, dials, true))
  );
};

describe("a reopened thread", () => {
  it.effect(
    "draws its cached rows before the socket answers, then catches up and keeps what it caught",
    () =>
      Effect.gen(function* () {
        const server = attic();
        const dials = yield* Queue.unbounded<Dial>();
        const states = yield* Queue.unbounded<TranscriptState>();

        yield* Effect.gen(function* () {
          const cache = yield* ThreadCache;

          yield* pairAll([server]);
          yield* cache.keep(
            synced(KEY, windowOf(0, 2, [itemAt(0), itemAt(1, "assistant")]))
          );

          yield* TranscriptQuery.changes(KEY).pipe(
            Stream.runForEach((result) =>
              result._tag === "Success"
                ? Queue.offer(states, result.value)
                : Effect.void
            ),
            Effect.forkScoped
          );

          const first = yield* Queue.take(states);

          assert.deepStrictEqual(offsetsOf(first), [0, 1]);

          const dial = yield* Queue.take(dials);

          yield* Effect.sync(() => {
            dial.socket.message({
              _tag: "Snapshot",
              window: windowOf(0, 4, [
                itemAt(0),
                itemAt(1, "assistant"),
                itemAt(2),
                itemAt(3, "assistant"),
              ]),
            });
          });

          const caughtUp = yield* awaitState(
            states,
            (state) => state.items.length === 4
          );

          assert.deepStrictEqual(offsetsOf(caughtUp), [0, 1, 2, 3]);
          assert.deepStrictEqual(
            Option.map(yield* cache.window(KEY), offsetsOf),
            Option.some([0, 1])
          );

          yield* TestClock.adjust(SAVE_QUIET);

          assert.deepStrictEqual(
            Option.map(yield* cache.window(KEY), offsetsOf),
            Option.some([0, 1, 2, 3])
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(transcriptOver(server, dials, []))
        );
      })
  );

  it.effect(
    "keeps nothing for a thread whose socket never sends a snapshot",
    () =>
      Effect.gen(function* () {
        const server = attic();
        const dials = yield* Queue.unbounded<Dial>();

        yield* Effect.gen(function* () {
          const cache = yield* ThreadCache;
          const store = yield* KeyValueStore.KeyValueStore;

          yield* pairAll([server]);

          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* TranscriptQuery.prefetch(KEY);
              yield* Queue.take(dials);
              yield* TestClock.adjust(Duration.seconds(10));
              yield* TranscriptQuery.invalidate(KEY);
            })
          );

          assert.isTrue(Option.isNone(yield* cache.window(KEY)));
          assert.isFalse(
            (yield* store.keys).some((key) => key.startsWith("thread"))
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(transcriptOver(server, dials, []))
        );
      })
  );

  it.effect(
    "keeps an earlier page loaded over the cached rows only once the socket has caught up",
    () =>
      Effect.gen(function* () {
        const server = attic();
        const dials = yield* Queue.unbounded<Dial>();
        const states = yield* Queue.unbounded<TranscriptState>();

        server.history.push(windowOf(0, 4, [itemAt(0), itemAt(1)]));

        yield* Effect.gen(function* () {
          const cache = yield* ThreadCache;
          const paging = yield* TranscriptPaging;

          yield* pairAll([server]);
          yield* cache.keep(
            synced(KEY, windowOf(2, 4, [itemAt(2), itemAt(3, "assistant")]))
          );

          yield* TranscriptQuery.changes(KEY).pipe(
            Stream.runForEach((result) =>
              result._tag === "Success"
                ? Queue.offer(states, result.value)
                : Effect.void
            ),
            Effect.forkScoped
          );

          yield* Queue.take(states);
          yield* Queue.take(dials);
          yield* paging.loadEarlier(KEY);

          const paged = yield* awaitState(
            states,
            (state) => state.items.length === 4
          );

          assert.deepStrictEqual(offsetsOf(paged), [0, 1, 2, 3]);

          yield* TestClock.adjust(SAVE_QUIET);

          assert.deepStrictEqual(
            Option.map(yield* cache.window(KEY), offsetsOf),
            Option.some([2, 3])
          );
        }).pipe(
          Effect.scoped,
          Effect.provide(transcriptOver(server, dials, []))
        );
      })
  );
});

const NO_HINTS: DeviceNetwork = {
  online: true,
  saveData: false,
  metered: false,
};

const prefetchOver = (
  server: FakeServer,
  seen: Array<SeenRequest>,
  dials: Queue.Queue<Dial>
) => {
  const target: BrainTarget = {
    baseUrl: urlOf(`http://${server.host}`),
    token: Option.some(Redacted.make(server.token)),
  };

  return Layer.mergeAll(
    ThreadCache.layerNoDeps,
    Navigation.layerMemory(
      formatRoute(
        Route.Thread({
          brainId: server.brainId,
          threadId: THREAD,
          approvalId: Option.none(),
        })
      )
    ),
    Layer.succeed(
      BrainAccess,
      BrainAccess.of({
        targetOf: () => Effect.succeed(target),
        report: () => Effect.void,
      })
    )
  ).pipe(
    Layer.provideMerge(KeyValueStore.layerMemory),
    Layer.provideMerge(fakeBrainsLayer([server], seen, dials, true))
  );
};

const historyRequests = (seen: ReadonlyArray<SeenRequest>) =>
  seen.filter((request) => request.path.endsWith("/history"));

describe("prefetching a thread from its row", () => {
  const HOVERED = ThreadId.make("thread-hovered");

  it.effect("fetches the thread's newest window into the device cache", () =>
    Effect.gen(function* () {
      const server = attic();
      const seen: Array<SeenRequest> = [];
      const dials = yield* Queue.unbounded<Dial>();

      server.history.push(windowOf(0, 2, [itemAt(0), itemAt(1, "assistant")]));

      yield* Effect.gen(function* () {
        const cache = yield* ThreadCache;
        const prefetch = yield* makePrefetchThread;

        yield* pairAll([server]);
        yield* prefetch({ threadId: HOVERED });

        assert.strictEqual(historyRequests(seen).length, 1);
        assert.strictEqual(
          historyRequests(seen)[0]?.path,
          `/api/threads/${HOVERED}/history`
        );
        assert.deepStrictEqual(
          Option.map(
            yield* cache.window({ brainId: server.brainId, threadId: HOVERED }),
            offsetsOf
          ),
          Option.some([0, 1])
        );
      }).pipe(Effect.provide(prefetchOver(server, seen, dials)));
    })
  );

  it.effect("fetches nothing while the device is offline or saving data", () =>
    Effect.gen(function* () {
      const server = attic();
      const seen: Array<SeenRequest> = [];
      const dials = yield* Queue.unbounded<Dial>();

      yield* Effect.gen(function* () {
        const prefetch = yield* makePrefetchThread;

        yield* pairAll([server]);
        yield* prefetch({ threadId: HOVERED }).pipe(
          Effect.provideService(
            DeviceNetworkReader,
            Effect.succeed({ ...NO_HINTS, online: false })
          )
        );
        yield* prefetch({ threadId: HOVERED }).pipe(
          Effect.provideService(
            DeviceNetworkReader,
            Effect.succeed({ ...NO_HINTS, saveData: true })
          )
        );
        yield* prefetch({ threadId: HOVERED }).pipe(
          Effect.provideService(
            DeviceNetworkReader,
            Effect.succeed({ ...NO_HINTS, metered: true })
          )
        );

        assert.deepStrictEqual(historyRequests(seen), []);
      }).pipe(Effect.provide(prefetchOver(server, seen, dials)));
    })
  );
});

const rowOf = (
  threadId: ThreadId,
  fields: Partial<ThreadRow> = {}
): ThreadRow => ({
  threadId,
  title: Option.some("Seedlings"),
  model: Option.none(),
  relation: Option.some("subagent"),
  run: runOf("idle"),
  resting: false,
  pendingRequests: 0,
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
  lastActivityAt: Schema.decodeSync(Schema.DateTimeUtcFromString)(
    "2026-12-01T10:00:00Z"
  ),
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
  ...fields,
});

const SEEDLINGS = ThreadId.make("thread-seedlings");

const STALLED = ThreadId.make("thread-stalled");

const projectRow: ProjectRow = {
  projectId: PROJECT,
  title: "Garden",
  isScratch: false,
  projectThread: Option.some(rowOf(THREAD, { relation: Option.none() })),
  managed: [
    rowOf(SEEDLINGS),
    rowOf(STALLED, { run: runOf("failed", Option.some(STALLED)) }),
  ],
  topLevel: [],
  liveCount: 2,
  restingCount: 0,
  earlierCount: 0,
  pendingRequests: 0,
  needsYou: false,
};

const rowFor = (threadId: ThreadId) =>
  Locator.and(
    Locator.attr("data-slot", "thread-row"),
    Locator.attr("data-thread", threadId)
  );

const pointer = (pointerType: "mouse" | "touch") => ({
  button: 0,
  x: 0,
  y: 0,
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
  pointerId: 1,
  pointerType,
});

describe("hovering a thread row", () => {
  it.effect("requests the thread's history once", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
        brainId: BRAIN,
        row: projectRow,
        activeThreadId: Option.some(THREAD),
      });

      s.loaded("machines", machinesView());

      s.fire(rowFor(SEEDLINGS), "pointerenter", pointer("mouse"))
        .expectExact(AwaitThreadIntent.make({ threadId: SEEDLINGS }))
        .resolve(
          AwaitThreadIntent,
          ProjectThreadsMessage.HeldOnThread({ threadId: SEEDLINGS })
        )
        .expectExact(PrefetchThread.make({ threadId: SEEDLINGS }))
        .resolve(PrefetchThread, Component.noop)
        .fire(rowFor(SEEDLINGS), "pointerleave", pointer("mouse"))
        .fire(rowFor(SEEDLINGS), "pointerenter", pointer("mouse"))
        .expectNone();
    })
  );

  it.effect(
    "waits for the pointer to rest, and lets go when it leaves first",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
          brainId: BRAIN,
          row: projectRow,
          activeThreadId: Option.some(THREAD),
        });

        s.loaded("machines", machinesView());

        s.fire(rowFor(SEEDLINGS), "pointerenter", pointer("mouse"))
          .expectExact(AwaitThreadIntent.make({ threadId: SEEDLINGS }))
          .fire(rowFor(SEEDLINGS), "pointerleave", pointer("mouse"))
          .expectNone();
      })
  );

  it.effect(
    "prefetches nothing for a tap, the open thread, or a thread that could not start",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
          brainId: BRAIN,
          row: projectRow,
          activeThreadId: Option.some(THREAD),
        });

        s.loaded("machines", machinesView());

        s.fire(rowFor(SEEDLINGS), "pointerenter", pointer("touch"))
          .expectIgnored()
          .fire(rowFor(THREAD), "pointerenter", pointer("mouse"))
          .expectIgnored()
          .fire(rowFor(STALLED), "pointerenter", pointer("mouse"))
          .expectIgnored()
          .expectNone();
      })
  );
});
