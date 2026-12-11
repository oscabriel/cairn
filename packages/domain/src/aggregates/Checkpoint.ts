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

export const RecordedTurn = Schema.Struct({
  turn: CheckpointTurn,
  runId: Schema.OptionFromNullOr(RunId),
});

export type RecordedTurn = typeof RecordedTurn.Type;

export const CheckpointState = Schema.Struct({
  latest: Schema.OptionFromNullOr(RecordedTurn),
  lastCommit: Schema.OptionFromNullOr(CommitId),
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

export const nextCheckpointTurn = (
  state: CheckpointState,
  endedRun: Option.Option<RunId>
): Option.Option<CheckpointTurn> =>
  Option.match(state.latest, {
    onNone: () =>
      Option.some(Option.isNone(endedRun) ? LAUNCH_TURN : LAUNCH_TURN + 1),
    onSome: (latest) => {
      if (Option.isNone(endedRun)) {
        return Option.none();
      }

      return Option.contains(latest.runId, endedRun.value)
        ? Option.none()
        : Option.some(latest.turn + 1);
    },
  });

const isRecorded = (
  state: CheckpointState,
  command: RecordCheckpoint
): boolean =>
  Option.exists(
    state.latest,
    (latest) =>
      latest.turn >= command.turn ||
      (Option.isSome(command.runId) &&
        Option.contains(latest.runId, command.runId.value))
  );

export class Checkpoint extends Domain.Aggregate(
  "Checkpoint",
  {
    id: ThreadId,
    state: CheckpointState,
    initial: { latest: Option.none(), lastCommit: Option.none() },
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
        latest: Option.some({ turn: event.turn, runId: event.runId }),
        lastCommit:
          event.capture._tag === "Captured"
            ? Option.some(event.capture.commit)
            : state.lastCommit,
      }),
    },
  },
  {
    description:
      "A thread's checkpoints: the git commit the brain captured of its working folder before its first run (turn 0) and at the end of each run, under refs/cairn/checkpoints/<thread>/turn/<n>, or why a capture failed. Each turn and each run is recorded once; it keeps the latest turn and the last commit captured, which the next turn's diff starts from.",
  }
) {}
