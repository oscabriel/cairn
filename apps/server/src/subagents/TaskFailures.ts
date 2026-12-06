import type {
  ConversationId,
  NextTaskState,
  PhaseHandler,
  Tx,
} from "@earendil-works/pi-durable";

import { errorText, isClosedError } from "../brain/Durable.ts";

export interface FailedPhase<I, S> {
  readonly conversationId: ConversationId;
  readonly taskId: number;
  readonly input: I;
  readonly checkpoint: S;
  readonly why: string;
  readonly at: number;
}

export type Recovery<I, S, R> = (
  tx: Tx,
  failed: FailedPhase<I, S>
) => Promise<NextTaskState<S, R>>;

export const failsVisibly =
  <I, S extends { phase: string }, R, H extends object>(
    recover: Recovery<I, S, R>
  ) =>
  <P extends S>(
    phase: PhaseHandler<I, P, S, R, H>
  ): PhaseHandler<I, P, S, R, H> =>
  async (task, runtime, context) => {
    try {
      await phase(task, runtime, context);
    } catch (error) {
      if (runtime.signal.aborted || isClosedError(error)) {
        throw error;
      }

      runtime.report(error);

      const failed: FailedPhase<I, S> = {
        conversationId: runtime.conversationId,
        taskId: Number(runtime.taskId),
        input: task.input,
        checkpoint: task.state.checkpoint,
        why: errorText(error),
        at: runtime.now(),
      };

      await runtime.commit(async (tx) => await recover(tx, failed), context);
    }
  };
