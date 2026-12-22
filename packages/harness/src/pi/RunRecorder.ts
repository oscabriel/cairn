import type { RunReport } from "@cairn/domain/aggregates/Thread";
import type { RunId, ThreadId } from "@cairn/domain/Ids";
import { Context } from "effect";
import type { Effect } from "effect";

export interface RunRecord {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly report: RunReport;
  readonly commandId: string;
}

export type RunRecording = "recorded" | "no_thread" | "failed";

export class RunRecorder extends Context.Service<
  RunRecorder,
  {
    record(run: RunRecord): Effect.Effect<RunRecording>;
  }
>()("cairn/harness/pi/RunRecorder") {}
