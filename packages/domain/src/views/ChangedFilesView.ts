import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import {
  Checkpoint,
  CheckpointCapture,
  CheckpointRef,
  CheckpointTurn,
  CommitId,
} from "../aggregates/Checkpoint.ts";
import { Thread } from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { RunId } from "../Ids.ts";
import { PeerOrigin } from "../Types.ts";
import { readThreadFrom } from "./ReadAccess.ts";

export const CHANGED_FILES_TURNS_KEPT = 100;

export const CheckpointLine = Schema.Struct({
  turn: CheckpointTurn,
  runId: Schema.OptionFromNullOr(RunId),
  at: Schema.DateTimeUtc,
  capture: CheckpointCapture,
});

export type CheckpointLine = typeof CheckpointLine.Type;

export const ThreadBaseline = Schema.Struct({
  turn: CheckpointTurn,
  ref: CheckpointRef,
  commit: CommitId,
});

export type ThreadBaseline = typeof ThreadBaseline.Type;

export const ChangedFiles = Schema.Struct({
  origin: PeerOrigin,
  baseline: Schema.OptionFromNullOr(ThreadBaseline),
  turns: Schema.Array(CheckpointLine).check(
    Schema.isMaxLength(CHANGED_FILES_TURNS_KEPT)
  ),
});

export type ChangedFiles = typeof ChangedFiles.Type;

const baselineOf = (
  current: Option.Option<ThreadBaseline>,
  line: CheckpointLine
): Option.Option<ThreadBaseline> =>
  Option.isNone(current) && line.capture._tag === "Captured"
    ? Option.some({
        turn: line.turn,
        ref: line.capture.ref,
        commit: line.capture.commit,
      })
    : current;

export const withCheckpoint = (
  view: ChangedFiles,
  line: CheckpointLine
): ChangedFiles => ({
  ...view,
  baseline: baselineOf(view.baseline, line),
  turns: [...view.turns, line].slice(-CHANGED_FILES_TURNS_KEPT),
});

export class ChangedFilesView extends Domain.View(
  "ChangedFilesView",
  {
    from: [Thread, Checkpoint],
    key: Thread,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: ChangedFiles,
    initial: { origin: Option.none(), baseline: Option.none(), turns: [] },
    keyOf: {
      CheckpointRecorded: ({ source }) => Thread.ref(source.id),
    },
    evolve: {
      LaunchRequested: (view, event) => ({ ...view, origin: event.origin }),
      CheckpointRecorded: (view, event, { at }) =>
        withCheckpoint(view, {
          turn: event.turn,
          runId: event.runId,
          at,
          capture: event.capture,
        }),
    },
  },
  {
    description:
      "A thread's checkpoints with each turn's changed files and their added and removed lines, from the previous captured checkpoint to this one, for its most recent turns, and the first checkpoint captured, the base of the whole thread's diff. A failed capture keeps its turn with why.",
  }
) {}

export const ChangedFilesViewLive = ChangedFilesView.toLayer(
  Effect.succeed((_request, view) =>
    readThreadFrom(view === null ? Option.none() : view.origin)
  )
);
