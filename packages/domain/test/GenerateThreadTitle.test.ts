import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import {
  DEFAULT_BRIDGE_SLOT_CAP,
  Settings,
  SettingsUpdated,
} from "../src/aggregates/Settings.ts";
import {
  RecordGeneratedTitle,
  RecordRunState,
  RegenerateTitle,
  RenameThread,
  Thread,
  ThreadArchived,
  ThreadArchivedError,
  ThreadNotLaunched,
  ThreadRenamed,
  ThreadState,
  TitleRegenerationRequested,
} from "../src/aggregates/Thread.ts";
import type {
  ThreadRecord,
  ThreadTitleSource,
} from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import type { RunId, ThreadId } from "../src/Ids.ts";
import { NO_LIMIT_BUDGET } from "../src/Types.ts";
import type { Title } from "../src/Types.ts";
import {
  CHILD,
  deviceActor,
  HAIKU,
  launchedHistory,
  launchRequestedBy,
  launchSpec,
  R1,
  R2,
  requestLaunch,
  runStarted,
  SCRATCH,
  scratchDir,
  STORY_START,
  subagentOf,
  T1,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const t1 = Thread.ref(T1);

const child = Thread.ref(CHILD);

const settings = Settings.ref(BRAIN_KEY);

const GENERATED = "Plan the spring garden beds";

const AGAIN = "Seedling schedule for the spring beds";

const scratchLaunch = requestLaunch(
  T1,
  SCRATCH,
  launchSpec({
    title: Option.some("Scratch"),
    workspace: scratchDir,
  })
);

const scratchLaunched = launchedHistory(scratchLaunch);

const titleModelSet = new SettingsUpdated({
  settings: {
    brainId: Option.none(),
    name: Option.none(),
    titleModel: Option.some(HAIKU),
    judgeModel: Option.none(),
    defaultBudget: NO_LIMIT_BUDGET,
    bridgeEnabled: false,
    bridgeSlotCap: DEFAULT_BRIDGE_SLOT_CAP,
  },
});

const start = (threadId: ThreadId, runId: RunId) =>
  new RecordRunState({
    threadId,
    runId,
    report: { _tag: "Started", at: STORY_START },
  });

const sourced = (source: ThreadTitleSource): Option.Option<ThreadTitleSource> =>
  Option.some(source);

const generated = (title: Title) =>
  new ThreadRenamed({ title, source: "generated" });

const titledWith = (title: Title) => ({
  titles: [[T1, title] as const, [CHILD, title] as const],
});

describe("a thread's first title", () => {
  it.effect(
    "names a scratch thread from its first message with the title model when its first run starts",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory(titledWith(GENERATED));

        yield* story(
          Story.given(settings, titleModelSet),
          Story.given(t1, ...scratchLaunched),
          Story.state(t1, { titleSource: sourced("launch") }),
          Story.when(start(T1, R1)),
          committed(t1, runStarted(R1), generated(GENERATED)),
          Story.state(t1, {
            title: Option.some(GENERATED),
            titleSource: sourced("generated"),
          }),
          Story.when(start(T1, R2)),
          committed(t1, runStarted(R2))
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Title").map(({ request }) => request)
        ).toStrictEqual([
          { threadId: T1, basis: "first_message", model: Option.some(HAIKU) },
        ]);
      })
  );

  it.effect("names a project thread that launched without a title", () =>
    Effect.gen(function* () {
      const { story } = cairnStory(titledWith(GENERATED));

      yield* story(
        Story.given(t1, ...launchedHistory(requestLaunch(T1))),
        Story.when(start(T1, R1)),
        committed(t1, runStarted(R1), generated(GENERATED))
      ).pipe(withFrozenClock);
    })
  );

  it.effect("leaves a title the user set before the first run alone", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory(titledWith(GENERATED));

      yield* story(
        asDevice,
        Story.given(t1, ...scratchLaunched),
        Story.when(new RenameThread({ threadId: T1, title: "Mine" })),
        committed(t1, new ThreadRenamed({ title: "Mine" })),
        Story.when(start(T1, R1)),
        committed(t1, runStarted(R1)),
        Story.state(t1, {
          title: Option.some("Mine"),
          titleSource: sourced("user"),
        })
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Title")).toStrictEqual([]);
    })
  );

  it.effect(
    "records nothing when the user renamed the thread while its title was made",
    () =>
      Effect.gen(function* () {
        const { story } = cairnStory();

        yield* story(
          Story.given(
            t1,
            ...scratchLaunched,
            new ThreadRenamed({ title: "Mine" })
          ),
          Story.when(
            new RecordGeneratedTitle({
              threadId: T1,
              title: GENERATED,
              basis: "first_message",
              replacing: Option.some("Scratch"),
            })
          ),
          committed(t1),
          Story.state(t1, { title: Option.some("Mine") })
        ).pipe(withFrozenClock);
      })
  );

  it.effect("never names a subagent, whose spawn gave it its title", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory(titledWith(GENERATED));

      yield* story(
        Story.given(
          child,
          ...launchedHistory(
            requestLaunch(
              CHILD,
              undefined,
              launchSpec({ title: Option.some("Dig the beds") }),
              Option.some(subagentOf(T1))
            )
          )
        ),
        Story.when(start(CHILD, R1)),
        committed(child, runStarted(R1))
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Title")).toStrictEqual([]);
    })
  );

  it.effect("tries again at the next run when no title could be made", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        Story.given(t1, ...scratchLaunched),
        Story.when(start(T1, R1)),
        committed(t1, runStarted(R1)),
        Story.when(start(T1, R2)),
        committed(t1, runStarted(R2)),
        Story.state(t1, { title: Option.some("Scratch") })
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Title")).toHaveLength(2);
    })
  );
});

describe(RegenerateTitle, () => {
  it.effect(
    "names a thread again from its conversation over a generated title",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory(titledWith(AGAIN));

        yield* story(
          asDevice,
          Story.given(t1, ...scratchLaunched, generated(GENERATED)),
          Story.when(new RegenerateTitle({ threadId: T1 })),
          committed(t1, new TitleRegenerationRequested({}), generated(AGAIN)),
          Story.state(t1, {
            title: Option.some(AGAIN),
            titleSource: sourced("generated"),
          })
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Title").map(({ request }) => request.basis)
        ).toStrictEqual(["conversation"]);
      })
  );

  it.effect("replaces a title the user set, since the user asked", () =>
    Effect.gen(function* () {
      const { story } = cairnStory(titledWith(AGAIN));

      yield* story(
        asDevice,
        Story.given(
          t1,
          ...scratchLaunched,
          new ThreadRenamed({ title: "Mine" })
        ),
        Story.when(new RegenerateTitle({ threadId: T1 })),
        committed(t1, new TitleRegenerationRequested({}), generated(AGAIN))
      ).pipe(withFrozenClock);
    })
  );

  it.effect("keeps the title when the new one is the same", () =>
    Effect.gen(function* () {
      const { story } = cairnStory(titledWith(GENERATED));

      yield* story(
        asDevice,
        Story.given(t1, ...scratchLaunched, generated(GENERATED)),
        Story.when(new RegenerateTitle({ threadId: T1 })),
        committed(t1, new TitleRegenerationRequested({}))
      ).pipe(withFrozenClock);
    })
  );

  it.effect(
    "refuses a thread with no conversation yet, and an archived one",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory(titledWith(AGAIN));

        yield* story(
          asDevice,
          Story.given(t1, launchRequestedBy(scratchLaunch)),
          Story.when(new RegenerateTitle({ threadId: T1 })),
          Story.rejected(new ThreadNotLaunched({ threadId: T1 }))
        ).pipe(withFrozenClock);

        yield* cairnStory(titledWith(AGAIN))
          .story(
            asDevice,
            Story.given(t1, ...scratchLaunched, new ThreadArchived({})),
            Story.when(new RegenerateTitle({ threadId: T1 })),
            Story.rejected(new ThreadArchivedError({ threadId: T1 }))
          )
          .pipe(withFrozenClock);

        expect(ports.callsOf("Title")).toStrictEqual([]);
      })
  );
});

describe("titles kept before generated titles", () => {
  it.effect(
    "read a stored rename as the user's and a stored thread as unmarked",
    () =>
      Effect.gen(function* () {
        const kept: Array<ThreadRecord> = [];

        yield* cairnStory()
          .story(
            Story.given(t1, ...scratchLaunched),
            Story.state(t1, (state) => {
              if (state._tag === "Thread") {
                kept.push(state);
              }
            })
          )
          .pipe(withFrozenClock);

        const codec = Schema.toCodecJson(ThreadState);
        const [state] = kept;
        const encoded = yield* Schema.encodeUnknownEffect(codec)(state);
        const entries = Predicate.isObject(encoded)
          ? Object.entries(encoded)
          : [];
        const stored = Object.fromEntries(
          entries.filter(([key]) => key !== "titleSource")
        );
        const read = yield* Schema.decodeUnknownEffect(codec)(stored);
        const renamed = yield* Schema.decodeEffect(
          Schema.toCodecJson(ThreadRenamed)
        )({ _tag: "ThreadRenamed", title: "Mine" });

        expect([
          read._tag === "Thread" ? read.titleSource : "absent",
          renamed.source,
        ]).toStrictEqual([Option.none(), "user"]);
      })
  );
});
