import type { BrainId } from "@cairn/domain/Ids";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Logger, Option, Queue, Redacted, Stream } from "effect";
import type { Duration } from "effect";
import { TestClock } from "effect/testing";
import { Component, Query } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  BRAIN_SKEW_SUBSCRIPTION,
  BrainSkew,
  BrainSkewMessage,
  brainSkewChanges,
  ReloadPage,
} from "../src/features/shell/BrainSkew.ts";
import {
  TICK_WORKING,
  ThreadViewMessage,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import {
  BrainClock,
  brainClockTicks,
  makeBrainClock,
  offsetOfReading,
} from "../src/queries/BrainClock.ts";
import type { BrainClockShape } from "../src/queries/BrainClock.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { BRAIN_PROTOCOL_VERSION } from "../src/queries/BrainWire.ts";
import {
  ConnectionSupervisor,
  ConnectionWake,
  HEALTH_INTERVAL,
  reconnectDelay,
} from "../src/queries/ConnectionSupervisor.ts";
import { PageBuild } from "../src/queries/PageBuild.ts";
import type { PageBuildShape } from "../src/queries/PageBuild.ts";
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
  TranscriptItem,
  TranscriptWindow,
} from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import type { Dial, FakeServer, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, pairAll, serverOf, urlOf } from "./FakeBrain.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const ATTIC_ORIGIN = "http://attic.example.test";

const STARTED = 1_765_000_000_000;

const AHEAD_MS = 90_000;

interface BrainAnswers {
  readonly protocolVersion: number;
  readonly build: Option.Option<string>;
  readonly time: Option.Option<number>;
}

const SAME_PROTOCOL: BrainAnswers = {
  protocolVersion: BRAIN_PROTOCOL_VERSION,
  build: Option.none(),
  time: Option.none(),
};

const answering = (server: FakeServer, answers: BrainAnswers) => {
  server.routes.push((request) => {
    if (request.method !== "GET") {
      return Option.none();
    }

    if (request.path === "/api/auth/descriptor") {
      return Option.some(
        Response.json({
          brainId: server.servedBrainId,
          name: server.name,
          protocolVersion: answers.protocolVersion,
          authMode: "device",
          authModes: ["device"],
          pairingEnabled: true,
          version: "0.0.0-test",
        })
      );
    }

    if (request.path === "/health") {
      return Option.some(
        Response.json({
          ok: true,
          brainId: server.servedBrainId,
          name: server.name,
          version: "0.0.0-test",
          protocolVersion: answers.protocolVersion,
          ...Option.match(answers.build, {
            onNone: () => ({}),
            onSome: (build) => ({ build }),
          }),
          ...Option.match(answers.time, {
            onNone: () => ({}),
            onSome: (time) => ({ time }),
          }),
        })
      );
    }

    return Option.none();
  });
};

interface PageRecord {
  readonly reloads: Array<string>;
}

const pageOf = (
  origin: string,
  build: Option.Option<string>,
  record: PageRecord
): PageBuildShape => ({
  origin: Option.some(origin),
  build,
  reloadFor: (served) =>
    Effect.sync(() => {
      record.reloads.push(served);
    }),
});

interface Watched {
  readonly attic: FakeServer;
  readonly clock: BrainClockShape;
  readonly page: PageRecord;
}

const watched = <A, E>(
  answers: BrainAnswers,
  page: (record: PageRecord) => PageBuildShape,
  body: (fleet: Watched) => Effect.Effect<A, E, ConnectionSupervisor>
) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const seen: Array<SeenRequest> = [];
    const dials = yield* Queue.unbounded<Dial>();
    const clock = makeBrainClock();
    const record: PageRecord = { reloads: [] };
    const layer = ConnectionSupervisor.layerNoDeps.pipe(
      Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, false)),
      Layer.provide(Layer.succeed(ConnectionWake, Stream.never)),
      Layer.provideMerge(Layer.succeed(BrainClock, clock)),
      Layer.provideMerge(Layer.succeed(PageBuild, page(record)))
    );

    answering(attic, answers);

    return yield* Effect.gen(function* () {
      yield* pairAll([attic]);

      return yield* body({ attic, clock, page: record });
    }).pipe(Effect.provide(layer));
  });

const connectAttic = Effect.gen(function* () {
  const supervisor = yield* ConnectionSupervisor;

  return yield* supervisor.connectAll;
});

const firstSkew = (brainId: BrainId) =>
  Effect.map(
    Stream.runHead(brainSkewChanges(brainId)),
    Option.flatMap((skew) => skew)
  );

const settle = Effect.repeat(Effect.yieldNow, { times: 50 });

const advance = (duration: Duration.Duration) =>
  Effect.andThen(TestClock.adjust(duration), settle);

const skewKey = (brainId: BrainId) =>
  `${BRAIN_SKEW_SUBSCRIPTION}:${JSON.stringify(brainId)}`;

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

const asked: TranscriptWindow = {
  entriesOffset: 0,
  activeEntries: 1,
  items: [question],
};

const KEY: TranscriptKey = { brainId: BRAIN_A, threadId: THREAD };

const askedTranscript: TranscriptState = applyEvent(emptyTranscript(KEY), {
  _tag: "Snapshot",
  window: asked,
});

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

const threadProps = {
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

const workingThread = Effect.map(
  HtmlScene.make(ThreadViewNoDeps, threadProps),
  (scene) =>
    scene
      .loaded("detail", detailOf(WORKING))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", askedTranscript)
      .expectMount(ObserveList({ id: `transcript-${THREAD}` }))
);

const workingHeader = Locator.attr("data-slot", "working-header");

describe("a brain that speaks another protocol", () => {
  it.effect(
    "shows a banner with Reload when the brain runs a newer Cairn than the page",
    () =>
      Effect.gen(function* () {
        const skew = yield* watched(
          {
            ...SAME_PROTOCOL,
            protocolVersion: BRAIN_PROTOCOL_VERSION + 1,
          },
          (record) => pageOf(ATTIC_ORIGIN, Option.some("build-old"), record),
          () => Effect.andThen(connectAttic, firstSkew(BRAIN_A))
        );
        const s = yield* HtmlScene.make(BrainSkew, { brainId: BRAIN_A });

        assert.isTrue(Option.isSome(skew));

        s.expect(HtmlLocator.role("alert"))
          .toBeAbsent()
          .subscription(
            skewKey(BRAIN_A),
            BrainSkewMessage.ChangedSkew({ skew })
          )
          .expect(HtmlLocator.role("alert"))
          .toHaveText(/Attic runs a newer Cairn than this page\./u)
          .expect(HtmlLocator.role("alert"))
          .toHaveText(/Reload to load the page the brain serves\./u)
          .click(HtmlLocator.role("button", { name: "Reload" }))
          .expectExact(ReloadPage)
          .resolve(ReloadPage, Component.noop);
      })
  );

  it.effect(
    "tells the user to update an older brain that did not serve the page, with no Reload",
    () =>
      Effect.gen(function* () {
        const skew = yield* watched(
          {
            ...SAME_PROTOCOL,
            protocolVersion: BRAIN_PROTOCOL_VERSION - 1,
          },
          (record) =>
            pageOf("https://code.example.test", Option.some("build-1"), record),
          () => Effect.andThen(connectAttic, firstSkew(BRAIN_A))
        );
        const s = yield* HtmlScene.make(BrainSkew, { brainId: BRAIN_A });

        s.subscription(skewKey(BRAIN_A), BrainSkewMessage.ChangedSkew({ skew }))
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            /Attic runs an older Cairn than this page\..*Update Cairn on that brain, then reconnect\./u
          )
          .expect(HtmlLocator.role("button", { name: "Reload" }))
          .toBeAbsent();
      })
  );

  it.effect("shows nothing while the brain speaks the page's protocol", () =>
    watched(
      SAME_PROTOCOL,
      (record) => pageOf(ATTIC_ORIGIN, Option.some("build-1"), record),
      ({ attic }) =>
        Effect.gen(function* () {
          yield* connectAttic;

          expect(yield* firstSkew(attic.brainId)).toStrictEqual(Option.none());
        })
    )
  );
});

describe("a page left open across a deploy", () => {
  it.effect(
    "reloads once for the brain's new build when it comes back after its dials failed, and not on a first connect",
    () =>
      watched(
        { ...SAME_PROTOCOL, build: Option.some("build-new") },
        (record) => pageOf(ATTIC_ORIGIN, Option.some("build-old"), record),
        ({ attic, page }) =>
          Effect.gen(function* () {
            yield* connectAttic;

            const afterConnect = [...page.reloads];

            attic.reachable = false;
            yield* advance(HEALTH_INTERVAL);
            attic.reachable = true;
            yield* advance(reconnectDelay(0));

            expect({ afterConnect, afterRecovery: page.reloads }).toStrictEqual(
              { afterConnect: [], afterRecovery: ["build-new"] }
            );
          })
      )
  );

  it.effect(
    "stays put when the brain that came back serves this page's build, or serves another page",
    () =>
      Effect.gen(function* () {
        const same = yield* watched(
          { ...SAME_PROTOCOL, build: Option.some("build-1") },
          (record) => pageOf(ATTIC_ORIGIN, Option.some("build-1"), record),
          ({ attic, page }) =>
            Effect.gen(function* () {
              yield* connectAttic;
              attic.reachable = false;
              yield* advance(HEALTH_INTERVAL);
              attic.reachable = true;
              yield* advance(reconnectDelay(0));

              return page.reloads;
            })
        );
        const elsewhere = yield* watched(
          { ...SAME_PROTOCOL, build: Option.some("build-new") },
          (record) =>
            pageOf("https://code.example.test", Option.some("build-1"), record),
          ({ attic, page }) =>
            Effect.gen(function* () {
              yield* connectAttic;
              attic.reachable = false;
              yield* advance(HEALTH_INTERVAL);
              attic.reachable = true;
              yield* advance(reconnectDelay(0));

              return page.reloads;
            })
        );

        expect({ same, elsewhere }).toStrictEqual({ same: [], elsewhere: [] });
      })
  );

  it.effect(
    "asks the brain for its build once a transcript socket fails to dial twice, and reloads for a new one",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const record: PageRecord = { reloads: [] };
        const target: BrainTarget = {
          baseUrl: urlOf(ATTIC_ORIGIN),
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
          Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, false)),
          Layer.provideMerge(
            Layer.succeed(
              PageBuild,
              pageOf(ATTIC_ORIGIN, Option.some("build-old"), record)
            )
          )
        );

        answering(attic, { ...SAME_PROTOCOL, build: Option.some("build-new") });

        const healthAsks = () =>
          seen.filter((request) => request.path === "/health").length;

        const observed = yield* Effect.gen(function* () {
          yield* TranscriptQuery.changes(KEY).pipe(
            Stream.runDrain,
            Effect.forkScoped
          );

          const first = yield* Queue.take(dials);

          yield* Effect.sync(() => {
            first.socket.drop();
          });
          yield* advance(redialDelay(0));

          const afterOne = { asks: healthAsks(), reloads: [...record.reloads] };
          const second = yield* Queue.take(dials);

          yield* Effect.sync(() => {
            second.socket.drop();
          });
          yield* settle;

          return {
            afterOne,
            afterTwo: { asks: healthAsks(), reloads: [...record.reloads] },
          };
        }).pipe(Effect.provide(layer), Effect.scoped);

        expect(observed).toStrictEqual({
          afterOne: { asks: 0, reloads: [] },
          afterTwo: { asks: 1, reloads: ["build-new"] },
        });
      })
  );
});

describe("a transcript frame this page cannot read", () => {
  it.effect("is skipped with one warning, however many arrive", () =>
    Effect.gen(function* () {
      const attic = serverOf("attic.example.test", "Attic", "attic-token");
      const seen: Array<SeenRequest> = [];
      const dials = yield* Queue.unbounded<Dial>();
      const states = yield* Queue.unbounded<TranscriptState>();
      const lines: Array<string> = [];
      const target: BrainTarget = {
        baseUrl: urlOf(ATTIC_ORIGIN),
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
        Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, true)),
        Layer.provideMerge(
          Logger.layer([
            Logger.map(Logger.formatSimple, (line) => {
              lines.push(line);
            }),
          ])
        )
      );

      const last = yield* Effect.gen(function* () {
        yield* TranscriptQuery.changes(KEY).pipe(
          Stream.runForEach((result) =>
            result._tag === "Success"
              ? Queue.offer(states, result.value)
              : Effect.void
          ),
          Effect.forkScoped
        );

        const dial = yield* Queue.take(dials);

        yield* Effect.sync(() => {
          dial.socket.message({ _tag: "Snapshot", window: asked });
          dial.socket.message({ _tag: "FromANewerBrain", note: "first" });
          dial.socket.message({ _tag: "FromANewerBrain", note: "second" });
          dial.socket.message({
            _tag: "Live",
            delta: { _tag: "TextDelta", text: "Three beds" },
          });
        });

        let state = yield* Queue.take(states);

        while (state.live.text !== "Three beds") {
          state = yield* Queue.take(states);
        }

        return state;
      }).pipe(Effect.provide(layer), Effect.scoped);

      expect({
        items: last.items.map((item) => item.entryId),
        warnings: lines.filter((line) => line.includes("did not decode"))
          .length,
      }).toStrictEqual({ items: [1], warnings: 1 });
    })
  );
});

describe("timers on a device whose clock lags the brain's", () => {
  it("keeps the offset nearest zero that the reply's window allows", () => {
    expect([
      offsetOfReading({ brainMs: 1150, askedAtMs: 1000, answeredAtMs: 1200 }),
      offsetOfReading({ brainMs: 91_200, askedAtMs: 1000, answeredAtMs: 1200 }),
      offsetOfReading({ brainMs: 400, askedAtMs: 1000, answeredAtMs: 1200 }),
    ]).toStrictEqual([0, 90_000, -600]);
  });

  it.effect(
    "reads 'Working for' from the brain's clock that its health reply stamped",
    () =>
      Effect.gen(function* () {
        const brainNow = STARTED + 5000;
        const deviceNow = brainNow - AHEAD_MS;

        yield* TestClock.setTime(deviceNow);

        const ticked = yield* watched(
          { ...SAME_PROTOCOL, time: Option.some(brainNow) },
          (record) => pageOf(ATTIC_ORIGIN, Option.none(), record),
          ({ attic, clock }) =>
            Effect.gen(function* () {
              yield* connectAttic;

              const offset = yield* clock.offsetOf(attic.brainId);
              const nowMs = yield* brainClockTicks(
                attic.brainId,
                TICK_WORKING
              ).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

              return { offset, nowMs };
            })
        );

        expect(ticked).toStrictEqual({ offset: AHEAD_MS, nowMs: brainNow });

        const s = yield* workingThread;

        s.subscription(
          `clock:${String(1000)}`,
          ThreadViewMessage.Ticked({ nowMs: deviceNow })
        )
          .expect(workingHeader)
          .toHaveText(/^Working$/u)
          .subscription(
            `clock:${String(1000)}`,
            ThreadViewMessage.Ticked({ nowMs: ticked.nowMs })
          )
          .expect(workingHeader)
          .toHaveText(/for 5s$/u);
      })
  );
});
