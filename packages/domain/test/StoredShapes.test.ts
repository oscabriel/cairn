import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import {
  LaunchRequested,
  RequestLaunch,
  Thread,
  ThreadState,
} from "../src/aggregates/Thread.ts";
import type { ThreadRecord } from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { HarnessNote, RequestId } from "../src/Ports.ts";
import { LaunchThreadInput } from "../src/sagas/LaunchThread.ts";
import { SettleSubagentInput } from "../src/sagas/SettleSubagent.ts";
import { StartSubagentInput } from "../src/sagas/StartSubagent.ts";
import { NO_LIMIT_BUDGET } from "../src/Types.ts";
import {
  autoWakeCounted,
  CHILD,
  launchedHistory,
  launchRequestedBy,
  launchSpec,
  P1,
  R1,
  requestLaunch,
  subagentOf,
  systemActor,
  T1,
  worktree,
} from "./Fixtures.ts";
import { cairnStory, withFrozenClock } from "./TestPorts.ts";

const asSystemActor = Story.provide(CurrentActor, systemActor);

const storedEntries = (json: unknown): ReadonlyArray<[string, unknown]> =>
  Predicate.isObject(json) ? Object.entries(json) : [];

const readsAsKeptBefore = <
  S extends Schema.Top & {
    readonly DecodingServices: never;
    readonly EncodingServices: never;
  },
>(
  schema: S,
  value: S["Type"],
  keys: ReadonlyArray<string>
): Effect.Effect<unknown> => {
  const codec = Schema.toCodecJson(schema);
  const entries = storedEntries(Schema.encodeUnknownSync(codec)(value));

  expect(
    keys.filter((key) => !entries.some(([stored]) => stored === key))
  ).toStrictEqual([]);

  return Effect.succeed(
    Schema.decodeUnknownSync(codec)(
      Object.fromEntries(entries.filter(([key]) => !keys.includes(key)))
    )
  );
};

const briefed = new RequestLaunch({
  threadId: CHILD,
  projectId: P1,
  lineage: Option.some(subagentOf(T1)),
  launch: launchSpec({ workspace: worktree }),
  initialPrompt: Option.some("Look into it"),
  doneWhen: Option.some("pnpm test"),
});

describe("data kept before subagent briefs and the wake guard", () => {
  it.effect(
    "reads a thread kept with no done_when or wake window as having neither",
    () =>
      Effect.gen(function* () {
        const kept: Array<ThreadRecord> = [];

        yield* cairnStory()
          .story(
            asSystemActor,
            Story.given(
              Thread.ref(T1),
              ...launchedHistory(briefed),
              autoWakeCounted(3)
            ),
            Story.state(Thread.ref(T1), (state) => {
              if (state._tag === "Thread") {
                kept.push(state);
              }
            })
          )
          .pipe(withFrozenClock);

        const state = Option.getOrThrow(Option.fromNullishOr(kept[0]));

        expect([state.doneWhen, state.autoWakes]).toStrictEqual([
          Option.some("pnpm test"),
          Option.some(autoWakeCounted(3).window),
        ]);
        expect(
          yield* readsAsKeptBefore(ThreadState, state, [
            "doneWhen",
            "autoWakes",
          ])
        ).toStrictEqual({
          ...state,
          doneWhen: Option.none(),
          autoWakes: Option.none(),
        });
      })
  );

  it.effect("reads a launch, a command and a note kept before briefs", () =>
    Effect.gen(function* () {
      const launched = launchRequestedBy(briefed);

      expect(
        yield* readsAsKeptBefore(LaunchRequested, launched, [
          "initialPrompt",
          "doneWhen",
        ])
      ).toStrictEqual(
        launchRequestedBy(
          requestLaunch(CHILD, P1, briefed.launch, briefed.lineage)
        )
      );
      expect(
        yield* readsAsKeptBefore(RequestLaunch, briefed, [
          "initialPrompt",
          "doneWhen",
        ])
      ).toStrictEqual(
        requestLaunch(CHILD, P1, briefed.launch, briefed.lineage)
      );

      const note: HarnessNote = {
        _tag: "Settlement",
        childThreadId: CHILD,
        runId: R1,
        outcome: "completed",
        errorClass: Option.none(),
        handEnding: Option.none(),
        corrects: Option.none(),
        check: Option.none(),
        title: Option.some("Investigate"),
        workspace: Option.some(worktree),
        summary: Option.some({
          text: "Done",
          from: "last_message",
          status: Option.none(),
          truncated: false,
        }),
        result: Option.none(),
        resultMissing: false,
        changes: Option.none(),
        errorDetail: Option.some("It broke"),
        wakesPaused: true,
        parentStop: Option.none(),
      };

      expect(
        yield* readsAsKeptBefore(HarnessNote, note, [
          "title",
          "workspace",
          "summary",
          "errorDetail",
          "wakesPaused",
        ])
      ).toStrictEqual({
        ...note,
        title: Option.none(),
        workspace: Option.none(),
        summary: Option.none(),
        errorDetail: Option.none(),
        wakesPaused: false,
      });
    })
  );

  it.effect("reads saga payloads kept before briefs", () =>
    Effect.gen(function* () {
      const lineage = subagentOf(T1);
      const start = {
        projectId: P1,
        lineage,
        title: Option.some("Investigate"),
        model: Option.none(),
        workspace: worktree,
        origin: Option.none(),
        permissions: { mode: "auto" as const, allow: [] },
        budget: NO_LIMIT_BUDGET,
        initialPrompt: Option.some("Look into it"),
        doneWhen: Option.some("pnpm test"),
        requestId: RequestId.make("Thread/child-1:1:brief"),
      };
      const settle = {
        childThreadId: CHILD,
        runId: R1,
        lineage,
        origin: Option.none(),
        workspace: worktree,
        outcome: "completed" as const,
        errorClass: Option.none(),
        handEnding: Option.none(),
        errorDetail: Option.some(
          "The worktree setup script exited with code 1."
        ),
        title: Option.some("Investigate"),
        doneWhen: Option.some("pnpm test"),
        requestId: RequestId.make("settle:child-1:r-1"),
        parentStop: Option.none(),
      };
      const launch = {
        threadId: Option.some(T1),
        projectId: P1,
        lineage: Option.none(),
        origin: Option.none(),
        model: Option.none(),
        workspace: worktree,
        permissions: { mode: "auto" as const, allow: [] },
        requestId: RequestId.make("Thread/t-1:1:launch"),
        forkFrom: Option.none(),
      };
      const none = { initialPrompt: Option.none(), doneWhen: Option.none() };

      expect([
        yield* readsAsKeptBefore(Schema.Struct(StartSubagentInput), start, [
          "initialPrompt",
          "doneWhen",
        ]),
        yield* readsAsKeptBefore(Schema.Struct(SettleSubagentInput), settle, [
          "errorDetail",
          "title",
          "doneWhen",
        ]),
        yield* readsAsKeptBefore(Schema.Struct(LaunchThreadInput), launch, [
          "threadId",
          "origin",
        ]),
      ]).toStrictEqual([
        { ...start, ...none },
        {
          ...settle,
          errorDetail: Option.none(),
          title: Option.none(),
          doneWhen: Option.none(),
        },
        { ...launch, threadId: Option.none() },
      ]);
    })
  );
});
