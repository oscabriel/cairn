import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Redacted,
  Stream,
} from "effect";
import type { AsyncResult } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { Query } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ThreadViewEvents,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import {
  isThreadMissing,
  MISSING_THREAD_TITLE,
} from "../src/features/thread/TranscriptOpening.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import {
  REDIAL_CAP,
  TranscriptQuery,
  TranscriptUnavailable,
} from "../src/queries/TranscriptQuery.ts";
import type { TranscriptKey } from "../src/queries/TranscriptState.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, jsonRoute, serverOf, urlOf } from "./FakeBrain.ts";
import { BRAIN_A, NO_GOAL, THREAD } from "./Fixtures.ts";

const KEY: TranscriptKey = {
  brainId: BrainId.make("brain-attic"),
  threadId: ThreadId.make("thread-gone"),
};

const HISTORY_PATH = "/api/threads/thread-gone/history";

const settle = Effect.repeat(Effect.yieldNow, { times: 50 });

const advance = (duration: Duration.Duration) =>
  Effect.andThen(TestClock.adjust(duration), settle);

const openTranscript = (historyStatus: number) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const seen: Array<SeenRequest> = [];
    const dials = yield* Queue.unbounded<Dial>();
    const results =
      yield* Queue.unbounded<
        AsyncResult.AsyncResult<unknown, TranscriptUnavailable>
      >();
    const target: BrainTarget = {
      baseUrl: urlOf(`http://${attic.host}`),
      token: Option.some(Redacted.make("attic-token")),
    };

    attic.routes.push(
      jsonRoute(
        attic,
        "GET",
        HISTORY_PATH,
        () =>
          historyStatus === 404
            ? { code: "not_found" }
            : { entriesOffset: 0, activeEntries: 0, items: [] },
        historyStatus
      )
    );

    const layer = TranscriptQuery.layer.pipe(
      Layer.provideMerge(Query.layer()),
      Layer.provideMerge(
        Layer.succeed(
          BrainAccess,
          BrainAccess.of({
            targetOf: () => Effect.succeed(target),
            report: () => Effect.void,
          })
        )
      ),
      Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, false))
    );

    return { seen, dials, results, layer };
  });

const refuseEveryDial = (dials: Queue.Queue<Dial>) =>
  Stream.fromQueue(dials).pipe(
    Stream.runForEach((dial) =>
      Effect.sync(() => {
        dial.socket.drop();
      })
    ),
    Effect.forkScoped
  );

const followResults = (
  results: Queue.Queue<AsyncResult.AsyncResult<unknown, TranscriptUnavailable>>
) =>
  TranscriptQuery.changes(KEY).pipe(
    Stream.runForEach((result) => Queue.offer(results, result)),
    Effect.forkScoped
  );

const dialsSeen = (seen: ReadonlyArray<SeenRequest>) =>
  seen.filter((request) => request.path === "/api/auth/ws-ticket").length;

describe("a transcript socket the brain refuses", () => {
  it.effect(
    "stops dialing and fails as a missing thread when the history route answers 404",
    () =>
      Effect.gen(function* () {
        const { seen, dials, results, layer } = yield* openTranscript(404);

        yield* Effect.gen(function* () {
          yield* refuseEveryDial(dials);
          yield* followResults(results);
          yield* settle;
          yield* advance(Duration.times(REDIAL_CAP, 4));

          const all = yield* Queue.clear(results);
          const last = all.at(-1);

          assert.isTrue(last !== undefined && isThreadMissing(last));
          assert.strictEqual(dialsSeen(seen), 1);
          assert.isTrue(seen.some((request) => request.path === HISTORY_PATH));
        }).pipe(Effect.provide(layer), Effect.scoped);
      })
  );

  it.effect("keeps dialing a thread whose history the brain still serves", () =>
    Effect.gen(function* () {
      const { seen, dials, results, layer } = yield* openTranscript(200);

      yield* Effect.gen(function* () {
        yield* refuseEveryDial(dials);
        yield* followResults(results);
        yield* settle;
        yield* advance(Duration.times(REDIAL_CAP, 4));

        const all = yield* Queue.clear(results);

        assert.isFalse(all.some(isThreadMissing));
        assert.isAbove(dialsSeen(seen), 2);
      }).pipe(Effect.provide(layer), Effect.scoped);
    })
  );
});

const openMissing = (reason: TranscriptUnavailable["reason"]) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, {
      brainId: BRAIN_A,
      threadId: THREAD,
      sendShortcut: "enter",
      followUp: "queue",
      timestampFormat: "relative",
      toolVisibility: "showAll",
      panel: "none",
      keyboardScope: "page",
      overlayActive: false,
      isProjectThread: false,
      projectRoot: Option.none(),
    });

    return s
      .loaded("detail", { state: Option.none(), cursor: 1 })
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loadFailed(
        "transcript",
        new TranscriptUnavailable({
          brainId: BRAIN_A,
          threadId: THREAD,
          reason,
        })
      );
  });

describe("a thread the brain does not have", () => {
  it.effect("says so and offers a way back to the project thread", () =>
    Effect.gen(function* () {
      const s = yield* openMissing("thread_missing");

      s.expect(Locator.text(MISSING_THREAD_TITLE))
        .toExist()
        .expect(Locator.text("The transcript could not be opened."))
        .toBeAbsent()
        .click(
          HtmlLocator.role("button", { name: "Back to the project thread" })
        )
        .emitted(ThreadViewEvents.LeftMissingThread());
    })
  );

  it.effect("keeps the plain failure for a brain that is not live", () =>
    Effect.gen(function* () {
      const s = yield* openMissing("not_live");

      s.expect(Locator.text("The transcript could not be opened."))
        .toExist()
        .expect(Locator.text(MISSING_THREAD_TITLE))
        .toBeAbsent();
    })
  );
});
