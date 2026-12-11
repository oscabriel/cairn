import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Redacted, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";

import {
  BackgroundCommandsMessage,
  BackgroundCommandsPanelNoDeps,
  commandStatus,
  elapsedText,
} from "../src/features/thread/BackgroundCommandsPanel.ts";
import { WorkPanelNoDeps } from "../src/features/thread/WorkPanel.ts";
import { StopBackgroundCommand } from "../src/queries/BackgroundCommandCalls.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import { BrainHttp, BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { TranscriptQuery } from "../src/queries/TranscriptQuery.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptState } from "../src/queries/TranscriptState.ts";
import { TranscriptEvent } from "../src/queries/TranscriptWire.ts";
import type { BackgroundCommandLine } from "../src/queries/TranscriptWire.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, jsonRoute, serverOf, urlOf } from "./FakeBrain.ts";
import {
  BRAIN_A,
  detailOf,
  NO_STEPS,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const STARTED_AT = 1_765_000_000_000;

const SLEEP = "sleep 120; echo done";

const BUILD = "pnpm build";

const running = (
  commandId: number,
  command: string,
  startedAt = STARTED_AT
): BackgroundCommandLine => ({
  commandId,
  command,
  status: "running",
  startedAt,
  endedAt: Option.none(),
  exitCode: Option.none(),
  signal: Option.none(),
});

const exited = (
  line: BackgroundCommandLine,
  exitCode: number,
  afterMs: number
): BackgroundCommandLine => ({
  ...line,
  status: "exited",
  exitCode: Option.some(exitCode),
  endedAt: Option.some(line.startedAt + afterMs),
});

const backgroundEvent = (
  commands: ReadonlyArray<BackgroundCommandLine>
): TranscriptEvent => ({
  _tag: "Live",
  delta: { _tag: "Background", commands },
});

const encodeEvent = Schema.encodeSync(TranscriptEvent);

const fresh = emptyTranscript({ brainId: BRAIN_A, threadId: THREAD });

const button = (name: string) => HtmlLocator.role("button", { name });

const commandRow = (commandId: number) =>
  Locator.attr("data-command", String(commandId));

const inRow = (commandId: number, locator: Locator.Locator) =>
  Locator.inside(commandRow(commandId), locator);

const panel = () =>
  HtmlScene.make(BackgroundCommandsPanelNoDeps, {
    brainId: BRAIN_A,
    threadId: THREAD,
  });

const awaitState = (
  states: Queue.Queue<TranscriptState>,
  done: (state: TranscriptState) => boolean
): Effect.Effect<TranscriptState> =>
  Queue.take(states).pipe(
    Effect.filterOrElse(done, () => awaitState(states, done))
  );

describe("the transcript socket's background commands", () => {
  it.effect(
    "lists a running command from a Background delta and updates its row when it exits",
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
        const sleep = running(17, SLEEP);

        const [listed, ended, older] = yield* Effect.gen(function* () {
          yield* TranscriptQuery.changes({
            brainId: BRAIN_A,
            threadId: THREAD,
          }).pipe(
            Stream.runForEach((result) =>
              AsyncResult.isSuccess(result)
                ? Queue.offer(states, result.value)
                : Effect.void
            ),
            Effect.forkScoped
          );

          const dial = yield* Queue.take(dials);

          yield* Effect.sync(() => {
            dial.socket.message({
              _tag: "Snapshot",
              window: { entriesOffset: 0, activeEntries: 0, items: [] },
            });
            dial.socket.message(encodeEvent(backgroundEvent([sleep])));
          });

          const first = yield* awaitState(
            states,
            (state) => state.background.length === 1
          );

          yield* Effect.sync(() => {
            dial.socket.message({
              _tag: "Live",
              delta: { _tag: "Shelved", reason: "an older brain" },
            });
            dial.socket.message(
              encodeEvent(backgroundEvent([exited(sleep, 0, 65_000)]))
            );
          });

          const second = yield* awaitState(states, (state) =>
            state.background.some((line) => line.status === "exited")
          );

          yield* Effect.sync(() => {
            dial.socket.message({
              _tag: "Snapshot",
              window: { entriesOffset: 0, activeEntries: 0, items: [] },
            });
            dial.socket.message({
              _tag: "Live",
              delta: { _tag: "TextDelta", text: "after the snapshot" },
            });
          });

          const third = yield* awaitState(
            states,
            (state) => state.live.text === "after the snapshot"
          );

          return [first, second, third] as const;
        }).pipe(Effect.provide(layer), Effect.scoped);

        assert.deepStrictEqual(
          {
            listed: listed.background,
            ended: ended.background,
            keptThroughSnapshot: older.background,
          },
          {
            listed: [sleep],
            ended: [exited(sleep, 0, 65_000)],
            keptThroughSnapshot: [exited(sleep, 0, 65_000)],
          }
        );
      })
  );
});

describe("the work panel's background commands", () => {
  it.effect(
    "lists live commands first with their elapsed time, folds ended ones, and says when there are none",
    () =>
      Effect.gen(function* () {
        const empty = yield* panel();
        const s = yield* panel();
        const build = running(21, BUILD, STARTED_AT + 5000);
        const failed = exited(running(9, "pnpm test"), 2, 3000);

        empty
          .loaded("transcript", fresh)
          .expect(
            Locator.inside(
              HtmlLocator.role("region", { name: "Background commands" }),
              Locator.text("No background commands.", { exact: true })
            )
          )
          .toExist();

        s.loaded(
          "transcript",
          applyEvent(
            fresh,
            backgroundEvent([failed, running(17, SLEEP), build])
          )
        )
          .subscription(
            "clock:1000",
            BackgroundCommandsMessage.Ticked({ nowMs: STARTED_AT + 125_000 })
          )
          .expect(
            HtmlLocator.role("list", { name: "Running background commands" })
          )
          .toExist()
          .expect(
            Locator.inside(
              HtmlLocator.role("list", { name: "Running background commands" }),
              Locator.attr("data-slot", "background-command")
            )
          )
          .toHaveCount(2)
          .expect(
            inRow(17, Locator.attr("data-slot", "background-command-meta"))
          )
          .toHaveText("2m 5s")
          .expect(
            inRow(21, Locator.attr("data-slot", "background-command-meta"))
          )
          .toHaveText("2m")
          .expect(inRow(17, Locator.text(SLEEP, { exact: true })))
          .toHaveAttribute("title", SLEEP)
          .expect(inRow(9, Locator.text("Failed", { exact: true })))
          .toExist()
          .expect(
            inRow(9, Locator.attr("data-slot", "background-command-meta"))
          )
          .toHaveText("3s, exit code 2")
          .expect(inRow(9, button("Stop pnpm test")))
          .toBeAbsent()
          .expect(Locator.text("Ended (1)", { exact: true }))
          .toExist();

        const order = s
          .all(Locator.attr("data-slot", "background-command"))
          .map((node) => node.attrs?.["data-command"]);

        assert.deepStrictEqual(order, ["21", "17", "9"]);
      })
  );

  it.effect(
    "keeps a long command line on one truncated line that wraps under the badge on a narrow panel",
    () =>
      Effect.gen(function* () {
        const long = `${"node scripts/rebuild-every-garden-plan.mjs --all ".repeat(6)}--verbose`;
        const s = yield* panel();

        s.loaded(
          "transcript",
          applyEvent(fresh, backgroundEvent([running(4, long)]))
        )
          .expect(inRow(4, Locator.text(long, { exact: true })))
          .toHaveAttribute("class", /\btruncate\b/u)
          .expect(inRow(4, Locator.text(long, { exact: true })))
          .toHaveAttribute("class", /\bbasis-40\b/u)
          .expect(commandRow(4))
          .toHaveAttribute("class", /\bflex-wrap\b/u);
      })
  );

  it.effect(
    "asks Stop? first, posts the stop for that command only, and shows the row stopped once the stream says so",
    () =>
      Effect.gen(function* () {
        const s = yield* panel();
        const sleep = running(17, SLEEP);
        const build = running(21, BUILD);
        const listed = applyEvent(fresh, backgroundEvent([sleep, build]));

        s.loaded("transcript", listed)
          .click(inRow(17, button(`Stop ${SLEEP}`)))
          .expect(HtmlLocator.role("group", { name: `Stop ${SLEEP}?` }))
          .toExist()
          .expectNone()
          .click(button("Keep going"))
          .expect(HtmlLocator.role("group", { name: `Stop ${SLEEP}?` }))
          .toBeAbsent()
          .click(inRow(17, button(`Stop ${SLEEP}`)))
          .click(button("Stop now"))
          .expectExact(StopBackgroundCommand);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
          commandId: 17,
        });

        s.expect(inRow(21, button(`Stop ${BUILD}`)))
          .toHaveAttribute("aria-disabled", "true")
          .resolve(StopBackgroundCommand, { outcome: "stopped" })
          .loaded(
            "transcript",
            applyEvent(
              listed,
              backgroundEvent([
                {
                  ...sleep,
                  status: "stopped",
                  endedAt: Option.some(STARTED_AT + 4000),
                },
                build,
              ])
            )
          )
          .expect(inRow(17, Locator.text("Stopped", { exact: true })))
          .toExist()
          .expect(inRow(17, button(`Stop ${SLEEP}`)))
          .toBeAbsent()
          .expect(inRow(21, button(`Stop ${BUILD}`)))
          .toHaveAttribute("aria-disabled", false);
      })
  );

  it.effect("shows the brain's words when it refuses the stop", () =>
    Effect.gen(function* () {
      const s = yield* panel();
      const refusal =
        "This background command had already ended, so nothing was stopped.";

      s.loaded(
        "transcript",
        applyEvent(fresh, backgroundEvent([running(17, SLEEP)]))
      )
        .click(button(`Stop ${SLEEP}`))
        .click(button("Stop now"))
        .fail(
          StopBackgroundCommand,
          new BrainRequestFailed({
            operation: "stopBackgroundCommand",
            reason: "refused",
            status: Option.some(409),
            code: Option.some("command_ended"),
            detail: Option.some(refusal),
          })
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText(refusal);
    })
  );

  it("names each ending and its elapsed time", () => {
    const sleep = running(17, SLEEP);

    assert.deepStrictEqual(
      {
        finished: commandStatus(exited(sleep, 0, 1000)).word,
        failed: commandStatus(exited(sleep, 1, 1000)).word,
        cutOff: commandStatus({ ...sleep, status: "cut_off" }).word,
        beforeTheClock: elapsedText(sleep, 0),
        running: elapsedText(sleep, STARTED_AT + 3_725_000),
      },
      {
        finished: "Finished",
        failed: "Failed",
        cutOff: "Cut off",
        beforeTheClock: Option.none(),
        running: Option.some("1h 2m"),
      }
    );
  });
});

describe("the work panel", () => {
  it.effect("places this thread's background commands in the panel", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(WorkPanelNoDeps, {
        brainId: BRAIN_A,
        threadId: THREAD,
      });

      s.loaded("steps", NO_STEPS).loaded("detail", detailOf(threadRecord()));

      assert.deepStrictEqual(
        Scene.children(s.view, BackgroundCommandsPanelNoDeps).map(
          (child) => child.props
        ),
        [{ brainId: BRAIN_A, threadId: THREAD }]
      );
    })
  );
});

describe("the background command stop call", () => {
  it.effect(
    "posts to the command's stop path with the device's token and reads the brain's refusal",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const target: BrainTarget = {
          baseUrl: urlOf("http://attic.example.test"),
          token: Option.some(Redacted.make("attic-token")),
        };
        const stopPath = `/api/threads/${THREAD}/background/17/stop`;

        attic.routes.push(
          jsonRoute(attic, "POST", stopPath, () => ({ outcome: "stopped" })),
          jsonRoute(
            attic,
            "POST",
            `/api/threads/${THREAD}/background/18/stop`,
            () => ({
              code: "command_ended",
              message:
                "This background command had already ended, so nothing was stopped.",
            }),
            409
          )
        );

        const answers = yield* Effect.gen(function* () {
          const http = yield* BrainHttp;
          const stopped = yield* http.stopBackgroundCommand(target, THREAD, 17);
          const ended = yield* Effect.flip(
            http.stopBackgroundCommand(target, THREAD, 18)
          );

          return { stopped, code: ended.code, detail: ended.detail };
        }).pipe(Effect.provide(fakeBrainsLayer([attic], seen, dials, false)));

        assert.deepStrictEqual(
          {
            answers,
            sent: seen.map((request) => [
              request.method,
              request.path,
              request.authorization,
            ]),
          },
          {
            answers: {
              stopped: { outcome: "stopped" },
              code: Option.some("command_ended"),
              detail: Option.some(
                "This background command had already ended, so nothing was stopped."
              ),
            },
            sent: [
              ["POST", stopPath, Option.some("Bearer attic-token")],
              [
                "POST",
                `/api/threads/${THREAD}/background/18/stop`,
                Option.some("Bearer attic-token"),
              ],
            ],
          }
        );
      })
  );
});
