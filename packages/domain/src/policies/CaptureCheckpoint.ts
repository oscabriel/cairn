import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import {
  Checkpoint,
  checkpointCommandIdOf,
  nextCheckpointTurn,
  RecordCheckpoint,
} from "../aggregates/Checkpoint.ts";
import {
  endsTurn,
  RunSettled,
  Thread,
  ThreadLaunched,
} from "../aggregates/Thread.ts";
import { CheckpointPort } from "../Ports.ts";
import { skipBecause } from "../Skip.ts";
import { localWorkspaceOf } from "../Types.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class CaptureCheckpoint extends Domain.Policy(
  "CaptureCheckpoint",
  { from: Thread, on: [ThreadLaunched, RunSettled] },
  {
    description:
      "Capture a checkpoint of a thread's working folder when it is launched (turn 0) and when a run ends its turn (the next turn after the latest recorded), and record it, or the failed capture, under a command id made from the thread and the turn. A run continued by a successor, a scratch thread, a thread on a hand, whose folder is not on this brain, a run already recorded and a folder with no git repository record nothing.",
  }
) {}

export const CaptureCheckpointLive = CaptureCheckpoint.toLayer(
  Effect.gen(function* () {
    const port = yield* CheckpointPort;
    const threads = yield* Thread;
    const checkpoints = yield* Checkpoint;

    return Effect.fn("CaptureCheckpoint.handle")(function* ({ source, event }) {
      if (event._tag === "RunSettled" && !endsTurn(event)) {
        return;
      }

      const thread = yield* threads.get(source);

      if (thread._tag !== "Thread") {
        return;
      }

      const workspace = localWorkspaceOf(thread.workspace);

      if (Option.isNone(workspace) || workspace.value._tag === "ScratchDir") {
        return;
      }

      const recorded = yield* checkpoints.get(Checkpoint.ref(source.id));
      const runId =
        event._tag === "RunSettled" ? Option.some(event.runId) : Option.none();
      const turn = nextCheckpointTurn(recorded, runId);

      if (Option.isNone(turn)) {
        return;
      }

      const outcome = yield* port.capture({
        threadId: source.id,
        projectId: thread.projectId,
        workspace: workspace.value,
        turn: turn.value,
        runId,
        previous: recorded.lastCommit,
      });

      if (outcome._tag === "Unavailable") {
        yield* Effect.logInfo("checkpoint not captured").pipe(
          Effect.annotateLogs({
            event: "checkpoint.unavailable",
            threadId: source.id,
            turn: turn.value,
            reason: outcome.reason,
          })
        );
        return;
      }

      yield* checkpoints
        .send(
          new RecordCheckpoint({
            threadId: source.id,
            turn: turn.value,
            runId,
            capture: outcome,
          }),
          { commandId: checkpointCommandIdOf(source.id, turn.value) }
        )
        .pipe(
          Effect.andThen(
            Effect.logInfo("checkpoint recorded").pipe(
              Effect.annotateLogs({
                event: "checkpoint.recorded",
                threadId: source.id,
                runId: Option.getOrElse(runId, () => "none"),
                turn: turn.value,
                outcome:
                  outcome._tag === "Captured" ? "captured" : outcome.reason,
              })
            )
          ),
          Effect.catchTag(
            "CommandIdReused",
            skipBecause("checkpoint already recorded")
          )
        );
    });
  }),
  { retry: policyRetry }
);
