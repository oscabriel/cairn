import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Query } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import {
  redialDelay,
  TranscriptQuery,
} from "../src/queries/TranscriptQuery.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type {
  TranscriptKey,
  TranscriptState,
} from "../src/queries/TranscriptState.ts";
import type {
  TranscriptEvent,
  TranscriptItem,
  TranscriptWindow,
} from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const KEY: TranscriptKey = { brainId: BRAIN_A, threadId: THREAD };

const STARTED = 1_765_000_000_000;

const REPLY = "Three beds along the south fence, each a metre wide.";

const question: TranscriptItem = {
  offset: 0,
  entryId: 1,
  kind: "cairn.user",
  role: "user",
  from: "user",
  content: [
    { role: "user", content: "Plan the raised beds", timestamp: STARTED },
  ],
  data: null,
  truncated: false,
};

const answer: TranscriptItem = {
  offset: 1,
  entryId: 2,
  kind: "message",
  role: "assistant",
  from: null,
  content: [
    {
      role: "assistant",
      stopReason: "stop",
      timestamp: STARTED + 4000,
      content: [{ type: "text", text: REPLY }],
    },
  ],
  data: null,
  truncated: false,
};

const asked: TranscriptWindow = {
  entriesOffset: 0,
  activeEntries: 1,
  items: [question],
};

const fold = (events: ReadonlyArray<TranscriptEvent>): TranscriptState => {
  let state = emptyTranscript(KEY);

  for (const event of events) {
    state = applyEvent(state, event);
  }

  return state;
};

const awaitState = (
  states: Queue.Queue<TranscriptState>,
  done: (state: TranscriptState) => boolean
): Effect.Effect<TranscriptState> =>
  Queue.take(states).pipe(
    Effect.filterOrElse(done, () => awaitState(states, done))
  );

const WORKING = threadRecord({
  run: {
    activity: "working",
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
});

const props = {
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
} as const;

const shown = (transcript: TranscriptState) =>
  Effect.map(HtmlScene.make(ThreadViewNoDeps, props), (scene) =>
    scene
      .loaded("detail", detailOf(WORKING))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", transcript)
      .expectMount(ObserveList({ id: `transcript-${THREAD}` }))
  );

const liveRow = Locator.attr("data-slot", "live-row");

const workingHeader = Locator.attr("data-slot", "working-header");

describe("catching up with a live reply", () => {
  it.effect(
    "rebuilds the whole live reply from the text a redialled socket sends after its snapshot",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const states = yield* Queue.unbounded<TranscriptState>();
        const target: BrainTarget = {
          baseUrl: urlOf(`http://${attic.host}`),
          token: Option.some(Redacted.make("attic-token")),
        };
        const access = Layer.succeed(
          BrainAccess,
          BrainAccess.of({
            targetOf: () => Effect.succeed(target),
            report: () => Effect.void,
          })
        );
        const layer = TranscriptQuery.layer.pipe(
          Layer.provideMerge(Query.layer()),
          Layer.provideMerge(access),
          Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, true))
        );

        const caughtUp = yield* Effect.gen(function* () {
          yield* TranscriptQuery.changes(KEY).pipe(
            Stream.runForEach((result) =>
              result._tag === "Success"
                ? Queue.offer(states, result.value)
                : Effect.void
            ),
            Effect.forkScoped
          );

          const first = yield* Queue.take(dials);

          yield* Effect.sync(() => {
            first.socket.message({ _tag: "Snapshot", window: asked });
            first.socket.message({
              _tag: "Live",
              delta: { _tag: "TextDelta", text: REPLY.slice(0, 16) },
            });
          });
          yield* awaitState(
            states,
            (state) => state.live.text === REPLY.slice(0, 16)
          );
          yield* Effect.sync(() => {
            first.socket.drop();
          });
          yield* TestClock.adjust(redialDelay(0));

          const second = yield* Queue.take(dials);

          yield* Effect.sync(() => {
            second.socket.message({ _tag: "Snapshot", window: asked });
            second.socket.message({
              _tag: "Live",
              delta: { _tag: "TextDelta", text: REPLY.slice(0, 30) },
            });
            second.socket.message({
              _tag: "Live",
              delta: { _tag: "FutureDelta", note: "ignored by this build" },
            });
            second.socket.message({
              _tag: "Live",
              delta: { _tag: "TextDelta", text: REPLY.slice(30) },
            });
          });

          return yield* awaitState(states, (state) =>
            state.live.text.endsWith(REPLY.slice(30))
          );
        }).pipe(Effect.provide(layer), Effect.scoped);

        expect(caughtUp.live.text).toBe(REPLY);

        const s = yield* shown(caughtUp);

        s.expect(liveRow).toHaveText(REPLY);
      })
  );

  it.effect(
    "shows the reply once when its entry commits right after the caught-up text",
    () =>
      Effect.gen(function* () {
        const state = fold([
          { _tag: "Snapshot", window: asked },
          { _tag: "Live", delta: { _tag: "TextDelta", text: REPLY } },
          { _tag: "Appended", item: answer },
        ]);

        expect(state.live.text).toBe("");
        expect(state.items.map((item) => item.entryId)).toStrictEqual([1, 2]);

        const s = yield* shown(state);

        s.expect(liveRow).toBeAbsent();
      })
  );

  it.effect(
    "says the provider is being retried, and stops once it answers",
    () =>
      Effect.gen(function* () {
        const retrying = fold([
          { _tag: "Snapshot", window: asked },
          {
            _tag: "Live",
            delta: { _tag: "Retry", attempt: 2, maxAttempts: 4, delayMs: 2000 },
          },
        ]);
        const resumed = applyEvent(retrying, {
          _tag: "Live",
          delta: { _tag: "RetryEnded" },
        });

        const waiting = yield* shown(retrying);

        waiting
          .expect(workingHeader)
          .toHaveText(/^Retrying, attempt 2 of 4(?: for .+)?$/u)
          .loaded("transcript", resumed)
          .expect(workingHeader)
          .toHaveText(/^Working(?: for .+)?$/u);
      })
  );
});
