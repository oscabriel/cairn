import {
  CodemodeSandbox,
  parseCodemodeSource,
} from "@earendil-works/pi-codemode";
import type {
  CodemodeResult,
  CodemodeRun,
  CodemodeRunOptions,
} from "@earendil-works/pi-codemode";
import type { ToolHookCall } from "@earendil-works/pi-durable";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import {
  CODEMODE_TOOL_NAME,
  createCodemodeExtension,
} from "@earendil-works/pi-durable/codemode";
import {
  Array as Arr,
  Context,
  Effect,
  Layer,
  Predicate,
  Semaphore,
} from "effect";

import { ExtensionOrder } from "./Extensions.ts";
import type { CairnExtension } from "./Extensions.ts";

export const PRELUDE_MARK = "/* Cairn workflow prelude v";

export const isRewrittenWorkflow = (source: string): boolean =>
  source.includes(`\n});\n${PRELUDE_MARK}`);

const MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;

const MAX_WORKERS = 4;

export const MAX_WORKFLOW_WORKERS = 8;

const INLINE_BUDGET = 1500;

export const TIMEOUT_REFUSAL =
  "Scripts here run without a deadline, and a script that sets `timeout_ms` cannot resume after a restart. Remove the `// @options` timeout and run it again.";

export const setsOwnDeadline = (call: ToolHookCall): boolean => {
  if (call.name !== CODEMODE_TOOL_NAME) {
    return false;
  }

  const { code } = call.arguments;

  if (!Predicate.isString(code)) {
    return false;
  }

  try {
    return parseCodemodeSource(code).options.timeoutMs !== undefined;
  } catch {
    return false;
  }
};

const deadlineGuard = hook(ToolTask, {
  beforeTool: (call) =>
    setsOwnDeadline(call) ? { block: TIMEOUT_REFUSAL } : undefined,
});

export class ScriptSlots {
  readonly #semaphore: Semaphore.Semaphore;

  constructor(limit: number) {
    this.#semaphore = Semaphore.makeUnsafe(limit);
  }

  tryTake(): boolean {
    // oxlint-disable-next-line automation/no-bare-effect-run
    return Effect.runSync(Semaphore.takeIfAvailable(this.#semaphore, 1));
  }

  async take(signal?: AbortSignal): Promise<boolean> {
    try {
      // oxlint-disable-next-line automation/no-bare-effect-run
      await Effect.runPromise(Semaphore.take(this.#semaphore, 1), { signal });

      return true;
    } catch {
      return false;
    }
  }

  release(): void {
    // oxlint-disable-next-line automation/no-bare-effect-run
    Effect.runSync(Semaphore.release(this.#semaphore, 1));
  }
}

const abortedWhileWaiting = (
  signal: AbortSignal | undefined
): CodemodeResult => ({
  ok: false,
  error: {
    kind: "aborted",
    message:
      signal?.reason instanceof Error
        ? signal.reason.message
        : "Stopped while waiting for a code mode slot",
  },
  output: [],
  calls: [],
});

const held = async (
  run: CodemodeRun,
  slots: ScriptSlots
): Promise<CodemodeResult> => {
  try {
    return await run.result;
  } finally {
    slots.release();
  }
};

export class WaitingSandbox extends CodemodeSandbox {
  readonly #scripts: ScriptSlots;
  readonly #workflows: ScriptSlots;

  constructor(
    options: ConstructorParameters<typeof CodemodeSandbox>[0],
    slots: ScriptSlots,
    workflowSlots: ScriptSlots = new ScriptSlots(MAX_WORKFLOW_WORKERS)
  ) {
    super(options);
    this.#scripts = slots;
    this.#workflows = workflowSlots;
  }

  override start(code: string, options: CodemodeRunOptions): CodemodeRun {
    const slots = isRewrittenWorkflow(code) ? this.#workflows : this.#scripts;

    if (slots.tryTake()) {
      const run = super.start(code, options);

      return {
        result: held(run, slots),
        get finished() {
          return run.finished;
        },
        deliver: (seq, now, id, outcome) => {
          run.deliver(seq, now, id, outcome);
        },
      };
    }

    let started: CodemodeRun | undefined;

    const waitThenRun = async (): Promise<CodemodeResult> => {
      if (!(await slots.take(options.signal))) {
        return abortedWhileWaiting(options.signal);
      }

      started = super.start(code, options);

      return await held(started, slots);
    };

    return {
      result: waitThenRun(),
      get finished() {
        return started?.finished ?? options.signal?.aborted === true;
      },
      deliver: (seq, now, id, outcome) => {
        if (started === undefined) {
          throw new Error(
            `Call ${id} is not waiting: the script has not started.`
          );
        }

        started.deliver(seq, now, id, outcome);
      },
    };
  }
}

export class CodeMode extends Context.Service<
  CodeMode,
  { readonly extension: CairnExtension }
>()("cairn/server/brain/CodeMode") {
  static readonly layer = Layer.effect(
    CodeMode,
    Effect.gen(function* () {
      const sandbox = yield* Effect.acquireRelease(
        Effect.sync(
          () =>
            new WaitingSandbox(
              {
                memoryLimitBytes: MEMORY_LIMIT_BYTES,
                timeoutMs: Number.POSITIVE_INFINITY,
              },
              new ScriptSlots(MAX_WORKERS)
            )
        ),
        (opened) =>
          Effect.promise(async () => {
            await opened.close();
          })
      );

      const codemode = createCodemodeExtension({
        sandbox,
        models: false,
        inlineBudget: INLINE_BUDGET,
      });

      return CodeMode.of({
        extension: {
          order: ExtensionOrder.codemode,
          extension: defineExtension({
            ...codemode,
            hooks: Arr.append(codemode.hooks ?? [], deadlineGuard),
          }),
        },
      });
    })
  );
}
