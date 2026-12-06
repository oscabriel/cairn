import { ThreadId } from "@cairn/protocol/Ids";
import type { ModelRef } from "@cairn/protocol/Models";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  ConversationId,
  NextTaskState,
  TaskRuntime,
  Tx,
} from "@earendil-works/pi-durable";
import { defineTask } from "@earendil-works/pi-durable";
import { Data, Effect, Match, Option, Predicate, Result, Schema } from "effect";

import { ThreadMeta } from "../brain/CairnDocs.ts";
import { errorText } from "../brain/Durable.ts";
import type { DurableRunner } from "../brain/Durable.ts";
import { applyNote, noteEntry, readNote } from "../brain/NoteAdmission.ts";
import { runCommand, tailOf } from "./CommandRun.ts";
import { GoalDoc, JudgeRunsDoc } from "./GoalDocs.ts";
import type {
  CriterionStateDoc,
  GoalState,
  JudgeRefState,
  VerdictState,
} from "./GoalDocs.ts";
import {
  judgeModelRefusal,
  judgeSpecOf,
  judgeTurnOf,
  MODEL_JUDGE_SYSTEM,
  modelJudgePrompt,
  modelText,
  parseModelVerdict,
} from "./ModelJudge.ts";
import { recordVerdict } from "./Verdicts.ts";
import type { VerdictOutcome } from "./Verdicts.ts";

export const JUDGE_RUN_TASK = "cairn.judge-run";

export const VERDICT_NOTE = "cairn.verdict";

const NOTE_TAIL_LIMIT = 1500;

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export const judgeRunId = (taskId: number): string => `judge-${String(taskId)}`;

export const verdictNoteId = (taskId: number): string =>
  `verdict-${String(taskId)}`;

export interface JudgeRunInput {
  [key: string]: JsonValue;
  criterionId: string;
  changedAt: number;
  toolTaskId: number;
}

export interface JudgeRunState {
  [key: string]: JsonValue;
  phase: "judge";
}

export type JudgeModelResolver = (
  spec: string
) => Promise<Result.Result<ModelRef, string>>;

export type JudgeModelCall = (
  model: ModelRef,
  system: string,
  prompt: string,
  call: { readonly runId: string; readonly threadId: Option.Option<ThreadId> }
) => Promise<Result.Result<string, string>>;

export interface JudgeModels {
  readonly resolve: JudgeModelResolver;
  readonly ask: JudgeModelCall;
}

export type JudgeFaultPoint = "queued" | "judged";

export interface JudgeFaults {
  at(point: JudgeFaultPoint): void;
  readonly control: "none" | "split";
}

export const NO_JUDGE_FAULTS: JudgeFaults = {
  at: () => {},
  control: "none",
};

class JudgeRunThrew extends Schema.TaggedError<JudgeRunThrew>()(
  "JudgeRunThrew",
  {
    message: Schema.String,
    runId: Schema.String,
    aborted: Schema.Boolean,
    cause: Schema.Defect(),
  }
) {}

type Judged = Data.TaggedEnum<{
  Verdict: { readonly verdict: VerdictState };
  None: { readonly why: string };
}>;

const Judged = Data.taggedEnum<Judged>();

const verdictOf = (judged: Judged): Option.Option<VerdictState> =>
  Judged.$match(judged, {
    Verdict: ({ verdict }) => Option.some(verdict),
    None: () => Option.none(),
  });

const completed = <S>(): NextTaskState<S, null> => ({
  status: "terminal",
  outcome: { status: "completed", result: null },
});

const commandVerdict = (
  judge: Extract<JudgeRefState, { kind: "command" }>,
  runId: string,
  at: number,
  exit: number | null,
  tail: string,
  sha: Option.Option<string>,
  note: Option.Option<string>
): VerdictState => ({
  at,
  ok: exit === judge.expectExit,
  judge,
  evidence: {
    exit,
    tail: tail === "" ? null : tail,
    sha: Option.getOrNull(sha),
    model: null,
    note: Option.getOrNull(note),
  },
  runId,
});

const noteText = (
  runId: string,
  criterion: Option.Option<CriterionStateDoc>,
  judged: Judged,
  outcome: VerdictOutcome | "none"
): string => {
  const name = Option.match(criterion, {
    onNone: () => "the criterion",
    onSome: (found) => `${found.id} ("${found.text}")`,
  });

  if (Judged.$is("None")(judged)) {
    return `Judge run ${runId} recorded no verdict for ${name}: ${judged.why}`;
  }

  if (outcome === "stale") {
    return `Judge run ${runId} recorded nothing: ${name} changed or was removed after the check was queued. Call goal_check again for the criterion as it stands.`;
  }

  const { verdict } = judged;
  const { evidence } = verdict;
  const said = verdict.ok ? "is met" : "is not met";

  const detail =
    verdict.judge.kind === "command"
      ? [
          `exit ${evidence.exit === null ? "none" : String(evidence.exit)}, expected ${String(verdict.judge.expectExit)}`,
          ...Option.toArray(Option.fromNullOr(evidence.note)),
          ...Option.toArray(
            Option.map(
              Option.fromNullOr(evidence.tail),
              (tail) => `output ends:\n${tailOf(tail, NOTE_TAIL_LIMIT)}`
            )
          ),
        ].join("; ")
      : `${evidence.model ?? "the model"} replied: ${evidence.note ?? ""}`;

  return `Judge run ${runId}: ${name} ${said} (${detail}).`;
};

const criterionOf = (
  goal: Readonly<GoalState> | undefined,
  input: JudgeRunInput
): Option.Option<CriterionStateDoc> =>
  Option.fromUndefinedOr(
    goal?.criteria.find(
      (criterion) =>
        criterion.id === input.criterionId &&
        criterion.changedAt === input.changedAt
    )
  );

export const judgeRunTask = (
  models: JudgeModels,
  faults: JudgeFaults,
  run: DurableRunner
) => {
  type Runtime = TaskRuntime<JudgeRunInput, JudgeRunState, null, object>;

  const runJudgeCommand = async (
    runtime: Runtime,
    judge: Extract<JudgeRefState, { kind: "command" }>,
    runId: string,
    context: ChordContext
  ): Promise<Judged> => {
    const ran = await runCommand(runtime, judge, context);

    return Option.match(ran, {
      onNone: () =>
        Judged.None({
          why: "the thread has no folder to run the command in.",
        }),
      onSome: (found) =>
        Judged.Verdict({
          verdict: commandVerdict(
            judge,
            runId,
            runtime.now(),
            found.exit,
            found.tail,
            found.sha,
            found.note
          ),
        }),
    });
  };

  const runModel = async (
    runtime: Runtime,
    judge: Extract<JudgeRefState, { kind: "model" }>,
    goal: Readonly<GoalState>,
    criterion: CriterionStateDoc,
    runId: string,
    context: ChordContext
  ): Promise<Judged> => {
    const named = judgeSpecOf(judge.spec);
    const agent = await runtime.agent(context);

    const threadModel = Option.map(
      Option.fromUndefinedOr(agent.model),
      (found): ModelRef => ({
        provider: found.provider,
        modelId: found.modelId,
      })
    );

    const resolved = await Option.match(named, {
      onNone: async () =>
        await Promise.resolve(
          Option.match(threadModel, {
            onNone: () =>
              Result.fail(
                "The goal thread runs on no model a judge can use. Name the judge's model as provider/modelId."
              ),
            onSome: (found) => Result.succeed(found),
          })
        ),
      onSome: async (spec) => await models.resolve(spec),
    });

    if (Result.isFailure(resolved)) {
      return Judged.None({ why: resolved.failure });
    }

    const refusal = judgeModelRefusal(
      resolved.success,
      Option.isSome(named) ? "user" : "none",
      threadModel
    );

    if (Option.isSome(refusal)) {
      return Judged.None({ why: refusal.value });
    }

    const view = await runtime.context(runtime.conversationId, context);

    const meta = await runtime.snapshot(
      ThreadMeta,
      runtime.conversationId,
      context
    );

    const reply = await models.ask(
      resolved.success,
      MODEL_JUDGE_SYSTEM,
      modelJudgePrompt({
        objective: goal.objective,
        criterion: criterion.text,
        rubric: judge.rubric,
        turns: view.messages.flatMap((message) =>
          Option.toArray(judgeTurnOf(message))
        ),
      }),
      {
        runId,
        threadId: Option.flatMap(
          Option.fromUndefinedOr(meta?.threadId),
          decodeThreadId
        ),
      }
    );

    if (Result.isFailure(reply)) {
      return Judged.None({ why: reply.failure });
    }

    const read = parseModelVerdict(reply.success);

    return Judged.Verdict({
      verdict: {
        at: runtime.now(),
        ok: read.ok,
        judge,
        evidence: {
          exit: null,
          tail: null,
          sha: null,
          model: modelText(resolved.success),
          note: read.understood
            ? read.reply
            : `The reply did not start with MET or NOT MET, so the criterion is not met: ${read.reply}`,
        },
        runId,
      },
    });
  };

  const judgeOnce = async (
    runtime: Runtime,
    goal: Readonly<GoalState>,
    criterion: CriterionStateDoc,
    runId: string,
    context: ChordContext
  ): Promise<Judged> => {
    const { judge } = criterion;

    return await Match.value(judge).pipe(
      Match.discriminatorsExhaustive("kind")({
        command: async (found) =>
          await runJudgeCommand(runtime, found, runId, context),
        model: async (found) =>
          await runModel(runtime, found, goal, criterion, runId, context),
        user: async () =>
          await Promise.resolve(
            Judged.None({
              why: "the user judges this criterion; ask them to mark it.",
            })
          ),
        verification: async () =>
          await Promise.resolve(
            Judged.None({
              why: "verification recipes arrive in phase 4; nothing can run this judge yet.",
            })
          ),
      })
    );
  };

  const complete = async (
    tx: Tx,
    conversationId: ConversationId,
    taskId: number,
    input: JudgeRunInput,
    criterion: Option.Option<CriterionStateDoc>,
    judged: Judged,
    at: number,
    recordedEarly: boolean
  ): Promise<NextTaskState<JudgeRunState, null>> => {
    const runId = judgeRunId(taskId);
    const requestId = verdictNoteId(taskId);
    const reads = await readNote(tx, conversationId, requestId);

    const verdict = verdictOf(judged);

    let outcome: VerdictOutcome | "none" = "none";

    if (recordedEarly) {
      outcome = "recorded";
    } else if (Option.isSome(verdict)) {
      outcome = await recordVerdict(tx, conversationId, {
        criterionId: input.criterionId,
        changedAt: input.changedAt,
        verdict: verdict.value,
      });
    }

    const runs = await tx.doc(JudgeRunsDoc, conversationId);
    const item = runs.items[String(input.toolTaskId)];

    if (item !== undefined && item.settledAt === null) {
      item.settledAt = at;
    }

    if (outcome !== "duplicate") {
      await applyNote(
        tx,
        conversationId,
        requestId,
        reads,
        noteEntry({
          kind: VERDICT_NOTE,
          data: {
            runId,
            criterionId: input.criterionId,
            outcome,
            ok: Option.getOrNull(Option.map(verdict, (found) => found.ok)),
          },
          text: noteText(runId, criterion, judged, outcome),
          at,
        })
      );
    }

    return completed();
  };

  return defineTask<JudgeRunInput, JudgeRunState, null>({
    name: JUDGE_RUN_TASK,
    version: 1,
    initial: () => ({ phase: "judge" }),
    phases: {
      judge: async (task, runtime, context) => {
        const { conversationId } = runtime;
        const runId = judgeRunId(task.id);
        const goal = await runtime.snapshot(GoalDoc, conversationId, context);
        const criterion = criterionOf(goal, task.input);

        const judging = async () => {
          const judged: Judged =
            goal === undefined || Option.isNone(criterion)
              ? Judged.None({
                  why: "the criterion changed or was removed after the check was queued. Call goal_check again for the criterion as it stands.",
                })
              : await judgeOnce(runtime, goal, criterion.value, runId, context);

          const early = Option.filter(
            verdictOf(judged),
            () => faults.control === "split"
          );

          if (Option.isSome(early)) {
            await runtime.commit(async (tx) => {
              await recordVerdict(tx, conversationId, {
                criterionId: task.input.criterionId,
                changedAt: task.input.changedAt,
                verdict: {
                  ...early.value,
                  runId: `${runId}-${String(runtime.now())}`,
                },
              });
            }, context);
          }

          faults.at("judged");

          return { judged, recordedEarly: Option.isSome(early) };
        };

        const attempt = await run.promise(
          Effect.result(
            Effect.tryPromise({
              try: judging,
              catch: (cause) =>
                new JudgeRunThrew({
                  message: `Judge run ${runId} threw before its verdict: ${errorText(cause)}`,
                  runId,
                  aborted:
                    Predicate.hasProperty(cause, "code") &&
                    cause.code === "aborted",
                  cause,
                }),
            })
          )
        );

        if (
          Result.isFailure(attempt) &&
          (runtime.signal.aborted || attempt.failure.aborted)
        ) {
          throw attempt.failure.cause;
        }

        const done = Result.getOrElse(attempt, (threw) => ({
          judged: Judged.None({
            why: `the judge failed before it reached a verdict (${errorText(threw.cause)}). Call goal_check again to judge it anew.`,
          }),
          recordedEarly: false,
        }));

        await runtime.commit(
          async (tx) =>
            await complete(
              tx,
              conversationId,
              task.id,
              task.input,
              criterion,
              done.judged,
              runtime.now(),
              done.recordedEarly
            ),
          context
        );
      },
    },
    abort: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const runs = await tx.doc(JudgeRunsDoc, runtime.conversationId);
        const item = runs.items[String(task.input.toolTaskId)];

        if (item !== undefined && item.settledAt === null) {
          item.settledAt = runtime.now();
        }

        return { status: "terminal", outcome: { status: "aborted" } };
      }, context);
    },
  });
};

export type JudgeRunTask = ReturnType<typeof judgeRunTask>;
