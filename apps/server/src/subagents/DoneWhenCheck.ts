import { runtimeModePresentation } from "@cairn/client-logic/RuntimeMode";
import type { Brief, RuntimeMode } from "@cairn/protocol/Policy";
import { SubagentCheck } from "@cairn/protocol/Subagents";
import type { SettlementOutcome } from "@cairn/protocol/Subagents";
import type { DocumentState } from "@cairn/protocol/Thread";
import { withCancel } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  ConversationId,
  DocumentWatch,
  TaskOutcome,
  Tx,
  WatchCall,
} from "@earendil-works/pi-durable";
import { defineDoc, defineTask } from "@earendil-works/pi-durable";
import { Option, Predicate, Schema } from "effect";

import { documentCall, errorText, handOff } from "../brain/Durable.ts";
import { callAsks, readPermissions } from "../brain/Permissions.ts";
import { plainCopy } from "../brain/SubagentDocs.ts";
import type { SubagentCrashPoint } from "../brain/SubagentFaults.ts";
import { runCommand } from "../verdicts/CommandRun.ts";
import { taskOf } from "./Delivery.ts";

export const CHECK_TASK = "cairn.subagent-check";

const STARTED = "cairn.check-started";

const DISPLAY_TEXT_LIMIT = 4096;

const displayCut = (text: string): string =>
  text.length > DISPLAY_TEXT_LIMIT
    ? `${text.slice(0, DISPLAY_TEXT_LIMIT - 1)}…`
    : text;

export interface CheckCommand {
  [key: string]: JsonValue;
  argv: Array<string>;
  expectExit: number;
  timeoutSec: number;
}

export const doneWhenCommandOf = (brief: Brief): Option.Option<CheckCommand> =>
  Option.fromUndefinedOr(
    brief.doneWhen.flatMap((criterion) =>
      criterion.judge.kind === "command"
        ? [
            {
              argv: [...criterion.judge.argv],
              expectExit: criterion.judge.expectExit,
              timeoutSec: criterion.judge.timeoutSec,
            },
          ]
        : []
    )[0]
  );

export const CheckWhy = {
  outcome: (outcome: Exclude<SettlementOutcome, "completed">) =>
    `the child's run ${outcome === "stopped" ? "was stopped" : "failed"}, so there was no finished work to check`,
  mode: (mode: RuntimeMode) =>
    `the child runs in ${runtimeModePresentation[mode].label} mode, where a command asks first, so Cairn did not run it unasked`,
  noFolder: "the child has no folder to run it in",
  restarted:
    "the brain restarted while the command ran, and Cairn never runs it twice; run it to check",
  threw: (why: string) => `the check failed before it finished (${why})`,
  aborted: "the check was stopped before it finished",
  superseded: "a later run of the child superseded it",
  stopped: "the child was stopped",
} as const;

export const checkNotRun = (
  command: CheckCommand,
  why: string,
  at: number
): CheckState => ({
  verdict: "notRun",
  argv: [...command.argv],
  expectExit: command.expectExit,
  why: displayCut(why),
  at,
});

interface StopState {
  [key: string]: JsonValue;
  why: string | null;
}

const StopDoc = defineDoc<StopState>({
  kind: "cairn.check-stop",
  version: 1,
  scope: "task",
  initial: () => ({ why: null }),
  checkpointWhen: () => true,
});

const CHECK_SCAN = 64;

const liveChecks = async (
  tx: Tx,
  child: ConversationId,
  below: Option.Option<number>
): Promise<ReadonlyArray<number>> => {
  const found: Array<number> = [];

  for (const status of ["pending", "running"] as const) {
    // oxlint-disable-next-line no-await-in-loop
    const page = await tx.scanTasks(
      { conversationId: child, kind: CHECK_TASK, status },
      CHECK_SCAN
    );

    for (const task of page.items) {
      const id = Number(task.id);

      if (
        Option.match(below, { onNone: () => true, onSome: (at) => id < at })
      ) {
        found.push(id);
      }
    }
  }

  return found.toSorted((a, b) => a - b);
};

const tellStop = async (
  tx: Tx,
  ids: ReadonlyArray<number>,
  why: string
): Promise<void> => {
  for (const id of ids) {
    // oxlint-disable-next-line no-await-in-loop
    const stop = await tx.doc(StopDoc, taskOf(id));

    stop.why ??= why;
  }
};

export const stopChecks = async (
  tx: Tx,
  child: ConversationId
): Promise<void> => {
  await tellStop(
    tx,
    await liveChecks(tx, child, Option.none()),
    CheckWhy.stopped
  );
};

export type CheckState = DocumentState<typeof SubagentCheck>;

const decodeCheck = Schema.decodeUnknownOption(SubagentCheck);

export const checkOfOutcome = (
  outcome: TaskOutcome<unknown>,
  command: CheckCommand,
  at: number
): CheckState => {
  if (outcome.status === "completed") {
    return Option.match(decodeCheck(outcome.result), {
      onNone: () =>
        checkNotRun(command, CheckWhy.threw("it left no verdict"), at),
      onSome: (check) => plainCopy(check),
    });
  }

  if (outcome.status === "aborted") {
    return checkNotRun(command, CheckWhy.aborted, at);
  }

  return checkNotRun(
    command,
    CheckWhy.threw(
      outcome.status === "orphaned" ? outcome.reason : outcome.error.message
    ),
    at
  );
};

const isAborted = (cause: unknown): boolean =>
  Predicate.hasProperty(cause, "code") && cause.code === "aborted";

export const checkTaskWith = (crashAt: (point: SubagentCrashPoint) => void) =>
  defineTask<CheckCommand, { phase: "run" }, CheckState>({
    name: CHECK_TASK,
    version: 1,
    initial: () => ({ phase: "run" }),
    phases: {
      run: async (task, runtime, context) => {
        const command = task.input;
        const self = Number(runtime.taskId);

        let stopped: string | null = null;

        const judge = async (): Promise<CheckState> => {
          if ((await runtime.memo<number>(STARTED, context)) !== undefined) {
            return checkNotRun(command, CheckWhy.restarted, runtime.now());
          }

          let earlier: ReadonlyArray<number> = [];

          await runtime.commit(async (tx) => {
            earlier = await liveChecks(
              tx,
              runtime.conversationId,
              Option.some(self)
            );

            await tellStop(tx, earlier, CheckWhy.superseded);
            await tx.doc(StopDoc, runtime.taskId);
          }, context);

          for (const id of earlier) {
            // oxlint-disable-next-line no-await-in-loop
            await runtime.waitForTask(taskOf(id), context);
          }

          const watch: DocumentWatch<StopState> | undefined =
            await runtime.watchDoc(StopDoc, runtime.taskId, context);

          try {
            stopped = watch?.value.why ?? null;

            if (stopped !== null) {
              return checkNotRun(command, stopped, runtime.now());
            }

            const permissions = await readPermissions(runtime, context);

            if (callAsks(permissions, "bash", "command")) {
              return checkNotRun(
                command,
                CheckWhy.mode(permissions.mode),
                runtime.now()
              );
            }

            await runtime.memo(STARTED, runtime.now(), context);

            const cancellable = withCancel(context);

            watch?.start(
              handOff((call: WatchCall<Readonly<StopState>>) => {
                for (const value of Option.toArray(documentCall(call))) {
                  if (value !== null && value.why !== null) {
                    stopped = value.why;
                    cancellable.cancel();
                  }
                }
              })
            );

            const ran = await runCommand(runtime, command, cancellable.context);

            return Option.match(ran, {
              onNone: () =>
                checkNotRun(command, CheckWhy.noFolder, runtime.now()),
              onSome: (found): CheckState => ({
                verdict: found.exit === command.expectExit ? "met" : "notMet",
                argv: [...command.argv],
                expectExit: command.expectExit,
                exit: found.exit,
                tail: found.tail === "" ? null : found.tail,
                sha: Option.getOrNull(found.sha),
                note: Option.getOrNull(Option.map(found.note, displayCut)),
                at: runtime.now(),
              }),
            });
          } finally {
            await watch?.stop();
          }
        };

        let check: CheckState;

        try {
          check = await judge();
        } catch (error) {
          if (stopped !== null && !runtime.signal.aborted) {
            check = checkNotRun(command, stopped, runtime.now());
          } else if (runtime.signal.aborted || isAborted(error)) {
            throw error;
          } else {
            check = checkNotRun(
              command,
              CheckWhy.threw(errorText(error)),
              runtime.now()
            );
          }
        }

        crashAt("check-judged");

        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: { status: "completed", result: check },
          }),
          context
        );
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context
      );
    },
  });

export type CheckTaskDefinition = ReturnType<typeof checkTaskWith>;
