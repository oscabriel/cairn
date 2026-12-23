import type { Context } from "@earendil-works/pi-roam/v1";
import type {
  HookApi,
  TaskId,
  ToolHookCall,
  ToolHooks,
} from "@earendil-works/pi-roam/v1/worker";

type Gate = ToolHooks["beforeTool"];

export class WaitingCalls {
  readonly #tasks = new Set<TaskId>();
  readonly #tell: (count: number) => void;

  constructor(tell: (count: number) => void) {
    this.#tell = tell;
  }

  #mark(task: TaskId, isWaiting: boolean): void {
    if (isWaiting) {
      this.#tasks.add(task);
    } else {
      this.#tasks.delete(task);
    }

    this.#tell(this.#tasks.size);
  }

  ended(task: TaskId): void {
    this.#mark(task, false);
  }

  following(gate: Gate): Gate {
    return async (call: ToolHookCall, api: HookApi, context: Context) => {
      const answer = await gate(call, api, context);

      this.#mark(api.taskId, answer?.sleep?.signals !== undefined);

      return answer;
    };
  }
}
