import { checkpointRefOf, CommitId } from "@cairn/domain/aggregates/Checkpoint";
import type { ChangedFile } from "@cairn/domain/aggregates/Checkpoint";
import { CriterionId, JudgeRunId, ThreadId } from "@cairn/domain/Ids";
import { JudgePort } from "@cairn/domain/Ports";
import type { JudgeRequest } from "@cairn/domain/Ports";
import { ModelSpec } from "@cairn/domain/Types";
import type { Judge, Verdict } from "@cairn/domain/Types";
import { OneShotError, OneShotRunner } from "@cairn/harness/oneshots/OneShots";
import type { CriterionRequest } from "@cairn/harness/oneshots/OneShots";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Context, DateTime, Effect, Layer, Option } from "effect";

import {
  changedFilesText,
  JudgePortLive,
  JudgeWork,
  workSummaryText,
} from "../src/ports/JudgePortLive.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const COMMAND_LIMIT = testLimit(20_000);

const THREAD = ThreadId.make("t-judge");

const JUDGE_MODEL = ModelSpec.make("faux/judge-1");

const SETTINGS_MODEL = ModelSpec.make("faux/judge-2");

const SUMMARY = "The thread's latest message:\nAll tests pass.";

const commandJudge = (
  argv: readonly [string, ...Array<string>],
  expectExit = 0,
  timeoutSec = 30
): Judge => ({ _tag: "command", argv, expectExit, timeoutSec });

const modelJudge = (spec: Option.Option<ModelSpec>): Judge => ({
  _tag: "model",
  spec,
  rubric: "The suite reports no failures.",
});

const requestFor = (judge: Judge): JudgeRequest => ({
  threadId: THREAD,
  judgeRunId: JudgeRunId.make("judge.7.0"),
  objective: "Ship the release",
  criterion: { id: CriterionId.make("tests"), text: "Tests pass.", judge },
});

interface Answered {
  readonly asked: Array<CriterionRequest>;
}

type Answer = (
  request: CriterionRequest
) => Effect.Effect<
  { readonly status: "met" | "not_met"; readonly evidence: string },
  OneShotError
>;

const judgePort = Effect.fnUntraced(function* (
  folder: Option.Option<string>,
  answer: Answer = () => Effect.succeed({ status: "met", evidence: "" })
) {
  const answered: Answered = { asked: [] };
  const work = Layer.succeed(
    JudgeWork,
    JudgeWork.of({
      folderOf: () => Effect.succeed(folder),
      summaryOf: () => Effect.succeed(SUMMARY),
      judgeModel: Effect.succeedSome(SETTINGS_MODEL),
    })
  );
  const runner = Layer.succeed(
    OneShotRunner,
    OneShotRunner.of({
      generateTitle: () => Effect.die("no title is generated here"),
      evaluateCriterion: (request) =>
        Effect.andThen(
          Effect.sync(() => {
            answered.asked.push(request);
          }),
          answer(request)
        ),
    })
  );
  const context = yield* Effect.orDie(
    Layer.build(
      JudgePortLive.pipe(
        Layer.provide(Layer.mergeAll(work, runner, NodeServices.layer))
      )
    )
  );

  return { port: Context.get(context, JudgePort), answered };
});

const evidenceOf = (verdict: Verdict) => ({
  ok: verdict.ok,
  judge: verdict.judge,
  judgeRunId: verdict.judgeRunId,
  exitCode: verdict.evidence.exitCode,
  outputTail: verdict.evidence.outputTail,
  model: verdict.evidence.model,
  note: verdict.evidence.note,
});

describe("a command judge", () => {
  it.live(
    "passes when the command exits with the expected code, keeping its exit code and output tail",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-judge-command-");
        const { port } = yield* judgePort(Option.some(dir));
        const verdict = yield* port.run(
          requestFor(
            commandJudge(["sh", "-c", "pwd; echo 'all green' >&2; exit 3"], 3)
          )
        );

        expect(evidenceOf(verdict)).toStrictEqual({
          ok: true,
          judge: "command",
          judgeRunId: Option.some("judge.7.0"),
          exitCode: Option.some(3),
          outputTail: Option.some(`${dir}\nall green`),
          model: Option.none(),
          note: Option.some("It exited 3; 3 means met."),
        });
      }),
    COMMAND_LIMIT
  );

  it.live(
    "fails when the command exits with another code",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-judge-failing-");
        const { port } = yield* judgePort(Option.some(dir));
        const verdict = yield* port.run(
          requestFor(commandJudge(["sh", "-c", "echo 1 failed; exit 1"]))
        );

        expect([
          verdict.ok,
          verdict.evidence.exitCode,
          verdict.evidence.outputTail,
        ]).toStrictEqual([false, Option.some(1), Option.some("1 failed")]);
      }),
    COMMAND_LIMIT
  );

  it.live(
    "fails and stops a command that runs past its time limit",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-judge-slow-");
        const { port } = yield* judgePort(Option.some(dir));
        const verdict = yield* port.run(
          requestFor(commandJudge(["sleep", "30"], 0, 1))
        );

        expect(evidenceOf(verdict)).toStrictEqual({
          ok: false,
          judge: "command",
          judgeRunId: Option.some("judge.7.0"),
          exitCode: Option.none(),
          outputTail: Option.none(),
          model: Option.none(),
          note: Option.some(
            "The command ran past its 1 second limit and was stopped."
          ),
        });
      }),
    COMMAND_LIMIT
  );

  it.live(
    "ends a command that ignores the stop signal soon after its time limit",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-judge-stubborn-");
        const { port } = yield* judgePort(Option.some(dir));
        const verdict = yield* port.run(
          requestFor(
            commandJudge(["sh", "-c", "trap '' TERM; sleep 300"], 0, 1)
          )
        );

        expect([verdict.ok, verdict.evidence.note]).toStrictEqual([
          false,
          Option.some(
            "The command ran past its 1 second limit and was stopped."
          ),
        ]);
      }),
    COMMAND_LIMIT
  );

  it.live(
    "fails without running when the thread has no folder or the command cannot start",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-judge-missing-");
        const homeless = yield* judgePort(Option.none());
        const housed = yield* judgePort(Option.some(dir));
        const noFolder = yield* homeless.port.run(
          requestFor(commandJudge(["true"]))
        );
        const missing = yield* housed.port.run(
          requestFor(commandJudge(["cairn-no-such-command-judge"]))
        );

        expect([
          noFolder.ok,
          noFolder.evidence.note,
          missing.ok,
          missing.evidence.exitCode,
          Option.exists(missing.evidence.note, (note) =>
            note.startsWith("The command could not start:")
          ),
        ]).toStrictEqual([
          false,
          Option.some(
            "The thread has no folder to run the command in, so it did not run."
          ),
          false,
          Option.none(),
          true,
        ]);
      }),
    COMMAND_LIMIT
  );
});

describe("a model judge", () => {
  it.effect(
    "returns the judge model's verdict, asked with the criterion, its rubric and the work's summary",
    () =>
      Effect.gen(function* () {
        const { port, answered } = yield* judgePort(Option.none(), () =>
          Effect.succeed({
            status: "not_met",
            evidence: "Two tests still fail.",
          })
        );
        const verdict = yield* port.run(
          requestFor(modelJudge(Option.some(JUDGE_MODEL)))
        );

        expect({
          verdict: evidenceOf(verdict),
          asked: answered.asked,
        }).toStrictEqual({
          verdict: {
            ok: false,
            judge: "model",
            judgeRunId: Option.some("judge.7.0"),
            exitCode: Option.none(),
            outputTail: Option.none(),
            model: Option.some(JUDGE_MODEL),
            note: Option.some("Two tests still fail."),
          },
          asked: [
            {
              objective: "Ship the release",
              criterion:
                "Tests pass.\n\nRubric: The suite reports no failures.",
              transcriptSummary: SUMMARY,
              modelSpec: JUDGE_MODEL,
            },
          ],
        });
      })
  );

  it.effect(
    "judges on the Settings judge model when the criterion names none, and retries once before failing",
    () =>
      Effect.gen(function* () {
        const { port, answered } = yield* judgePort(Option.none(), (request) =>
          Effect.fail(
            new OneShotError({
              message: "the provider dropped the call",
              operation: "evaluateCriterion",
              spec: request.modelSpec,
              reason: "model_failed",
              retryable: true,
            })
          )
        );
        const verdict = yield* port.run(requestFor(modelJudge(Option.none())));

        expect({
          ok: verdict.ok,
          model: verdict.evidence.model,
          note: verdict.evidence.note,
          asked: answered.asked.map((request) => request.modelSpec),
        }).toStrictEqual({
          ok: false,
          model: Option.some(SETTINGS_MODEL),
          note: Option.some(
            "The model judge could not answer: the provider dropped the call"
          ),
          asked: [SETTINGS_MODEL, SETTINGS_MODEL],
        });
      })
  );
});

const captured = (turn: number, files: ReadonlyArray<ChangedFile>) => ({
  turn,
  runId: Option.none(),
  at: DateTime.makeUnsafe(0),
  capture: {
    _tag: "Captured" as const,
    ref: checkpointRefOf(THREAD, turn),
    commit: CommitId.make("c".repeat(40)),
    since: Option.none(),
    files,
    omittedFiles: 0,
  },
});

const changed = (
  file: string,
  added: number,
  removed: Option.Option<number>
): ChangedFile => ({ path: file, added: Option.some(added), removed });

describe("what a model judge reads", () => {
  it("sums each file's lines over the thread's checkpoints, under its latest report", () => {
    const files = changedFilesText({
      origin: Option.none(),
      baseline: Option.none(),
      turns: [
        captured(1, [changed("a.ts", 3, Option.some(1))]),
        captured(2, [
          changed("a.ts", 2, Option.none()),
          changed("b.md", 5, Option.some(0)),
        ]),
      ],
    });

    expect([
      changedFilesText({
        origin: Option.none(),
        baseline: Option.none(),
        turns: [],
      }),
      workSummaryText(
        Option.some('<turn from="tool" tool="bash">\n3 passed\n</turn>'),
        files
      ),
      workSummaryText(Option.none(), Option.none()),
    ]).toStrictEqual([
      Option.none(),
      [
        [
          "The end of the thread's transcript, one fenced turn per message. A tool turn is a command's real output or a file a tool read; an assistant turn is the working model's own claim and is not evidence by itself. Angle brackets and ampersands inside a turn are written &lt; &gt; &amp;.",
          "<transcript>",
          '<turn from="tool" tool="bash">\n3 passed\n</turn>',
          "</transcript>",
        ].join("\n"),
        "Files the thread's runs changed, from its checkpoints:\n- a.ts (+5 -1)\n- b.md (+5 -0)",
      ].join("\n\n"),
      "The thread has no turns yet.\n\nThe thread's checkpoints record no changed files.",
    ]);
  });
});
