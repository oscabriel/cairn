import { Settings } from "@cairn/domain/aggregates/Settings";
import { Thread } from "@cairn/domain/aggregates/Thread";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import { JudgePort } from "@cairn/domain/Ports";
import type { JudgeRequest } from "@cairn/domain/Ports";
import { DisplayText } from "@cairn/domain/Types";
import type { Judge, ModelSpec, Verdict } from "@cairn/domain/Types";
import { ChangedFilesView } from "@cairn/domain/views/ChangedFilesView";
import type { ChangedFiles } from "@cairn/domain/views/ChangedFilesView";
import { OneShotRunner } from "@cairn/harness/oneshots/OneShots";
import { judgeTranscriptOf } from "@cairn/harness/pi/JudgeTranscript";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { sanitizedEnvironment } from "@cairn/harness/tools/CodingTools";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { DomainAccess } from "../model/DomainAccess.ts";
import { ThreadFolders } from "../workspace/ThreadFolders.ts";

export const JUDGE_OUTPUT_TAIL_CHARS = 4000;

export const JUDGE_FILES_LISTED = 50;

export const MODEL_JUDGE_RETRIES = 1;

export const JUDGE_FORCE_KILL_AFTER = Duration.seconds(5);

type CommandJudge = Extract<Judge, { readonly _tag: "command" }>;

type ModelJudge = Extract<Judge, { readonly _tag: "model" }>;

export type CommandRun =
  | {
      readonly _tag: "Exited";
      readonly exitCode: number;
      readonly tail: string;
    }
  | { readonly _tag: "TimedOut" }
  | { readonly _tag: "NotStarted"; readonly why: string };

export class JudgeWork extends Context.Service<
  JudgeWork,
  {
    folderOf(threadId: ThreadId): Effect.Effect<Option.Option<string>>;
    summaryOf(threadId: ThreadId): Effect.Effect<string>;
    readonly judgeModel: Effect.Effect<Option.Option<ModelSpec>>;
  }
>()("cairn/server/ports/JudgePortLive/JudgeWork") {}

const keptTail = (kept: string, chunk: string): string =>
  (kept + chunk).slice(-JUDGE_OUTPUT_TAIL_CHARS);

export const runCommand = Effect.fn("JudgePort.runCommand")(function* (
  judge: CommandJudge,
  cwd: string
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [command, ...args] = judge.argv;

  const ran = Effect.gen(function* () {
    const handle = yield* spawner.spawn(
      ChildProcess.make(command, args, {
        cwd,
        env: sanitizedEnvironment(process.env),
        extendEnv: false,
        stdin: "ignore",
        forceKillAfter: JUDGE_FORCE_KILL_AFTER,
      })
    );
    const tail = yield* handle.all.pipe(
      Stream.decodeText(),
      Stream.runFold(() => "", keptTail)
    );
    const exitCode = yield* handle.exitCode;

    return {
      _tag: "Exited",
      exitCode: Number(exitCode),
      tail: tail.trim(),
    } satisfies CommandRun;
  }).pipe(Effect.scoped);

  const outcome = yield* ran.pipe(
    Effect.timeoutOption(Duration.seconds(judge.timeoutSec)),
    Effect.catch((error) =>
      Effect.succeedSome<CommandRun>({
        _tag: "NotStarted",
        why: error.message,
      })
    )
  );

  return Option.getOrElse(outcome, (): CommandRun => ({ _tag: "TimedOut" }));
});

const noteOf = (text: string): Option.Option<DisplayText> =>
  Option.some(DisplayText.make(text.slice(0, 4096)));

const verdictOf = (
  request: JudgeRequest,
  at: DateTime.Utc,
  ok: boolean,
  evidence: Partial<Verdict["evidence"]>
): Verdict => ({
  ok,
  judge: request.criterion.judge._tag,
  judgeRunId: Option.some(request.judgeRunId),
  evidence: {
    exitCode: Option.none(),
    outputTail: Option.none(),
    commit: Option.none(),
    model: Option.none(),
    note: Option.none(),
    ...evidence,
  },
  at,
});

export const commandVerdict = (
  request: JudgeRequest,
  judge: CommandJudge,
  run: CommandRun,
  at: DateTime.Utc
): Verdict => {
  switch (run._tag) {
    case "Exited": {
      return verdictOf(request, at, run.exitCode === judge.expectExit, {
        exitCode: Option.some(run.exitCode),
        outputTail: run.tail === "" ? Option.none() : Option.some(run.tail),
        note: noteOf(
          `It exited ${String(run.exitCode)}; ${String(judge.expectExit)} means met.`
        ),
      });
    }
    case "TimedOut": {
      return verdictOf(request, at, false, {
        note: noteOf(
          `The command ran past its ${String(judge.timeoutSec)} second limit and was stopped.`
        ),
      });
    }
    case "NotStarted": {
      return verdictOf(request, at, false, {
        note: noteOf(`The command could not start: ${run.why}`),
      });
    }
    default: {
      return run satisfies never;
    }
  }
};

const criterionText = (request: JudgeRequest, judge: ModelJudge): string =>
  `${request.criterion.text}\n\nRubric: ${judge.rubric}`;

export const judgeWithModel = Effect.fn("JudgePort.judgeWithModel")(function* (
  request: JudgeRequest,
  judge: ModelJudge,
  fallback: Option.Option<ModelSpec>,
  summary: string
) {
  const runner = yield* OneShotRunner;
  const at = yield* DateTime.now;
  const spec = Option.orElse(judge.spec, () => fallback);

  if (Option.isNone(spec)) {
    return verdictOf(request, at, false, {
      note: noteOf(
        "The criterion names no judge model and none is set in Settings, so no model judged it."
      ),
    });
  }

  const model = Option.some(spec.value);

  return yield* runner
    .evaluateCriterion({
      objective: request.objective,
      criterion: criterionText(request, judge),
      transcriptSummary: summary,
      modelSpec: spec.value,
    })
    .pipe(
      Effect.retry({
        times: MODEL_JUDGE_RETRIES,
        while: (error) => error.retryable,
      }),
      Effect.map((answer) =>
        verdictOf(request, at, answer.status === "met", {
          model,
          note:
            answer.evidence === "" ? Option.none() : noteOf(answer.evidence),
        })
      ),
      Effect.catchTag("OneShotError", (error) =>
        Effect.succeed(
          verdictOf(request, at, false, {
            model,
            note: noteOf(`The model judge could not answer: ${error.message}`),
          })
        )
      )
    );
});

interface FileTally {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

export const changedFilesText = (view: ChangedFiles): Option.Option<string> => {
  const tallies = new Map<string, FileTally>();

  for (const turn of view.turns) {
    if (turn.capture._tag !== "Captured") {
      continue;
    }

    for (const file of turn.capture.files) {
      const before = tallies.get(file.path) ?? {
        path: file.path,
        added: 0,
        removed: 0,
      };

      tallies.set(file.path, {
        path: file.path,
        added: before.added + Option.getOrElse(file.added, () => 0),
        removed: before.removed + Option.getOrElse(file.removed, () => 0),
      });
    }
  }

  const files = [...tallies.values()];

  if (files.length === 0) {
    return Option.none();
  }

  const listed = files
    .slice(0, JUDGE_FILES_LISTED)
    .map(
      (file) =>
        `- ${file.path} (+${String(file.added)} -${String(file.removed)})`
    );
  const rest = files.length - listed.length;

  return Option.some(
    [
      "Files the thread's runs changed, from its checkpoints:",
      ...listed,
      ...(rest > 0 ? [`and ${String(rest)} more`] : []),
    ].join("\n")
  );
};

export const workSummaryText = (
  transcript: Option.Option<string>,
  files: Option.Option<string>
): string =>
  [
    Option.match(transcript, {
      onNone: () => "The thread has no turns yet.",
      onSome: (turns) =>
        [
          "The end of the thread's transcript, one fenced turn per message. A tool turn is a command's real output or a file a tool read; an assistant turn is the working model's own claim and is not evidence by itself. Angle brackets and ampersands inside a turn are written &lt; &gt; &amp;.",
          "<transcript>",
          turns,
          "</transcript>",
        ].join("\n"),
    }),
    Option.getOrElse(
      files,
      () => "The thread's checkpoints record no changed files."
    ),
  ].join("\n\n");

export const JudgeWorkLive = Layer.effect(
  JudgeWork,
  Effect.gen(function* () {
    const folders = yield* ThreadFolders;
    const harness = yield* PiHarness;
    const access = yield* DomainAccess;

    const filesOf = (threadId: ThreadId) =>
      access
        .run(
          Effect.gen(function* () {
            const views = yield* ChangedFilesView;

            return yield* views.get(Thread.ref(threadId));
          })
        )
        .pipe(
          Effect.map(Option.flatMap(changedFilesText)),
          Effect.orElseSucceed(() => Option.none<string>())
        );

    const transcriptOf = (threadId: ThreadId) =>
      harness.readEntries(threadId).pipe(
        Effect.map(judgeTranscriptOf),
        Effect.orElseSucceed(() => Option.none<string>())
      );

    const summaryOf = Effect.fn("JudgeWork.summaryOf")(function* (
      threadId: ThreadId
    ) {
      const transcript = yield* transcriptOf(threadId);
      const files = yield* filesOf(threadId);

      return workSummaryText(transcript, files);
    });

    const judgeModel = access
      .run(
        Effect.gen(function* () {
          const settings = yield* Settings;
          const standing = yield* settings.get(BRAIN_KEY);

          return standing.judgeModel;
        })
      )
      .pipe(Effect.orElseSucceed(() => Option.none<ModelSpec>()));

    return JudgeWork.of({
      folderOf: (threadId) => folders.folderOf(threadId),
      summaryOf,
      judgeModel,
    });
  })
);

export const JudgePortLive = Layer.effect(
  JudgePort,
  Effect.gen(function* () {
    const work = yield* JudgeWork;
    const services = yield* Effect.context<
      ChildProcessSpawner.ChildProcessSpawner | OneShotRunner
    >();

    const judgeCommand = Effect.fn("JudgePort.judgeCommand")(function* (
      request: JudgeRequest,
      judge: CommandJudge
    ) {
      const folder = yield* work.folderOf(request.threadId);

      if (Option.isNone(folder)) {
        return verdictOf(request, yield* DateTime.now, false, {
          note: noteOf(
            "The thread has no folder to run the command in, so it did not run."
          ),
        });
      }

      const run = yield* runCommand(judge, folder.value);

      return commandVerdict(request, judge, run, yield* DateTime.now);
    });

    const judgeModel = Effect.fn("JudgePort.judgeModel")(function* (
      request: JudgeRequest,
      judge: ModelJudge
    ) {
      const fallback = yield* work.judgeModel;
      const summary = yield* work.summaryOf(request.threadId);

      return yield* judgeWithModel(request, judge, fallback, summary);
    });

    const judged = (request: JudgeRequest): Effect.Effect<Verdict> => {
      const { judge } = request.criterion;

      switch (judge._tag) {
        case "command": {
          return judgeCommand(request, judge).pipe(
            Effect.provideContext(services)
          );
        }
        case "model": {
          return judgeModel(request, judge).pipe(
            Effect.provideContext(services)
          );
        }
        case "user": {
          return Effect.map(DateTime.now, (at) =>
            verdictOf(request, at, false, {
              note: noteOf("Only the user judges this criterion."),
            })
          );
        }
        default: {
          return judge satisfies never;
        }
      }
    };

    const run = (request: JudgeRequest) =>
      judged(request).pipe(
        Effect.tap((verdict) =>
          Effect.logInfo("goal.judge_ran").pipe(
            Effect.annotateLogs({
              event: "goal.judge_ran",
              threadId: request.threadId,
              judgeRunId: request.judgeRunId,
              criterionId: request.criterion.id,
              judge: verdict.judge,
              ok: verdict.ok,
            })
          )
        )
      );

    return JudgePort.of({ run });
  })
);
