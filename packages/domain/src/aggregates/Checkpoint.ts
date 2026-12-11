import * as Domain from "@alchemy.run/domain";
import { Option, Schema } from "effect";

import { RunId, ThreadId } from "../Ids.ts";
import { DisplayText, NonNegativeInt } from "../Types.ts";

export const CHECKPOINT_REFS_ROOT = "refs/cairn/checkpoints";

export const MAX_CHECKPOINT_FILES = 1000;

export const CheckpointTurn = NonNegativeInt;

export type CheckpointTurn = typeof CheckpointTurn.Type;

export const CommitId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u)
).pipe(Schema.brand("CommitId"));

export type CommitId = typeof CommitId.Type;

export const CheckpointRef = Schema.String.check(
  Schema.isPattern(/^refs\/cairn\/checkpoints\/[^/]+\/turn\/\d+$/u)
).pipe(Schema.brand("CheckpointRef"));

export type CheckpointRef = typeof CheckpointRef.Type;

export const ChangedFilePath = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096)
);

export const ChangedFile = Schema.Struct({
  path: ChangedFilePath,
  added: Schema.OptionFromNullOr(NonNegativeInt),
  removed: Schema.OptionFromNullOr(NonNegativeInt),
});

export type ChangedFile = typeof ChangedFile.Type;

export const CapturedCheckpoint = Schema.TaggedStruct("Captured", {
  ref: CheckpointRef,
  commit: CommitId,
  since: Schema.OptionFromNullOr(CommitId),
  files: Schema.Array(ChangedFile).check(
    Schema.isMaxLength(MAX_CHECKPOINT_FILES)
  ),
  omittedFiles: NonNegativeInt,
});

export type CapturedCheckpoint = typeof CapturedCheckpoint.Type;

export const CaptureFailure = Schema.Literals(["git_failed", "timed_out"]);

export type CaptureFailure = typeof CaptureFailure.Type;

export const FailedCheckpoint = Schema.TaggedStruct("Failed", {
  reason: CaptureFailure,
  detail: Schema.OptionFromNullOr(DisplayText),
});

export type FailedCheckpoint = typeof FailedCheckpoint.Type;

export const CheckpointCapture = Schema.Union([
  CapturedCheckpoint,
  FailedCheckpoint,
]);

export type CheckpointCapture = typeof CheckpointCapture.Type;

export const RECORDED_RUNS_KEPT = 64;

export const CheckpointState = Schema.Struct({
  latestTurn: Schema.OptionFromNullOr(CheckpointTurn),
  lastCommit: Schema.OptionFromNullOr(CommitId),
  recordedRuns: Schema.Array(RunId).check(
    Schema.isMaxLength(RECORDED_RUNS_KEPT)
  ),
});

export type CheckpointState = typeof CheckpointState.Type;

export class CheckpointRecorded extends Domain.Event("CheckpointRecorded", {
  turn: CheckpointTurn,
  runId: Schema.OptionFromNullOr(RunId),
  capture: CheckpointCapture,
}) {}

export class RecordCheckpoint extends Domain.Command("RecordCheckpoint", {
  input: {
    threadId: ThreadId,
    turn: CheckpointTurn,
    runId: Schema.OptionFromNullOr(RunId),
    capture: CheckpointCapture,
  },
  events: [CheckpointRecorded],
}) {}

const REF_UNSAFE_DOTS = /\.\.|\.$|\.lock$/u;

export const checkpointThreadSegment = (threadId: ThreadId): string => {
  const colonsEncoded = threadId.replaceAll(":", "%3A");

  return REF_UNSAFE_DOTS.test(colonsEncoded)
    ? colonsEncoded.replaceAll(".", "%2E")
    : colonsEncoded;
};

export const checkpointRefOf = (
  threadId: ThreadId,
  turn: CheckpointTurn
): CheckpointRef =>
  CheckpointRef.make(
    `${CHECKPOINT_REFS_ROOT}/${checkpointThreadSegment(threadId)}/turn/${String(turn)}`
  );

export const checkpointCommandIdOf = (
  threadId: ThreadId,
  turn: CheckpointTurn
): string => `checkpoint:${threadId}:${String(turn)}`;

export const LAUNCH_TURN: CheckpointTurn = 0;

const isRunRecorded = (
  state: CheckpointState,
  runId: Option.Option<RunId>
): boolean => Option.exists(runId, (run) => state.recordedRuns.includes(run));

export const nextCheckpointTurn = (
  state: CheckpointState,
  endedRun: Option.Option<RunId>
): Option.Option<CheckpointTurn> => {
  if (isRunRecorded(state, endedRun)) {
    return Option.none();
  }

  return Option.match(state.latestTurn, {
    onNone: () =>
      Option.some(Option.isNone(endedRun) ? LAUNCH_TURN : LAUNCH_TURN + 1),
    onSome: (latest) =>
      Option.isNone(endedRun) ? Option.none() : Option.some(latest + 1),
  });
};

const isRecorded = (
  state: CheckpointState,
  command: RecordCheckpoint
): boolean =>
  isRunRecorded(state, command.runId) ||
  Option.exists(state.latestTurn, (latest) => latest >= command.turn);

export class Checkpoint extends Domain.Aggregate(
  "Checkpoint",
  {
    id: ThreadId,
    state: CheckpointState,
    initial: {
      latestTurn: Option.none(),
      lastCommit: Option.none(),
      recordedRuns: [],
    },
    commands: [RecordCheckpoint],
    keyOf: (command) => command.threadId,
    decide: {
      RecordCheckpoint: (state, command) =>
        isRecorded(state, command)
          ? []
          : [
              new CheckpointRecorded({
                turn: command.turn,
                runId: command.runId,
                capture: command.capture,
              }),
            ],
    },
    evolve: {
      CheckpointRecorded: (state, event) => ({
        latestTurn: Option.some(event.turn),
        lastCommit:
          event.capture._tag === "Captured"
            ? Option.some(event.capture.commit)
            : state.lastCommit,
        recordedRuns: [
          ...state.recordedRuns,
          ...Option.toArray(event.runId),
        ].slice(-RECORDED_RUNS_KEPT),
      }),
    },
  },
  {
    description:
      "A thread's checkpoints: the git commit the brain captured of its working folder before its first run (turn 0) and at the end of each run, under refs/cairn/checkpoints/<thread>/turn/<n>, or why a capture failed. Each turn is recorded once, and a run among the last 64 it recorded is never recorded again; it keeps the latest turn and the last commit captured, which the next turn's diff starts from.",
  }
) {}
