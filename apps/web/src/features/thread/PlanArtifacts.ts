import {
  PROPOSE_PLAN_TOOL,
  ProposedPlan,
  TODO_WRITE_TOOL,
  TodoList,
} from "@cairn/domain/PlanTools";
import type { TodoItem, TodoStatus } from "@cairn/domain/PlanTools";
import { Option, Schema } from "effect";

import type { ParsedEntry } from "./TranscriptParse.ts";

export const IMPLEMENT_PLAN_TEXT = "Implement the plan above.";

export type PlanArtifact =
  | {
      readonly _tag: "ProposedPlan";
      readonly callId: string;
      readonly plan: ProposedPlan;
    }
  | {
      readonly _tag: "TodoList";
      readonly callId: string;
      readonly items: ReadonlyArray<TodoItem>;
    };

export interface PlannedCall {
  readonly tool: Option.Option<{
    readonly callId: string;
    readonly name: string;
    readonly args: Schema.Json;
  }>;
  readonly status: string;
}

const decodePlan = Schema.decodeUnknownOption(ProposedPlan);

const decodeTodos = Schema.decodeUnknownOption(TodoList);

export const proposedPlanOf = (
  args: Schema.Json
): Option.Option<ProposedPlan> => decodePlan(args);

export const todoItemsOf = (
  args: Schema.Json
): Option.Option<ReadonlyArray<TodoItem>> =>
  Option.map(decodeTodos(args), (list) => list.items);

const doneCount = (items: ReadonlyArray<Pick<TodoItem, "status">>): number =>
  items.filter((item) => item.status === "completed").length;

export const todoTally = (items: ReadonlyArray<TodoItem>): string => {
  const head = `Tasks ${String(doneCount(items))}/${String(items.length)}`;
  const current =
    items.find((item) => item.status === "in_progress") ??
    items.find((item) => item.status === "pending");

  return current === undefined ? head : `${head} · ${current.content.trim()}`;
};

const artifactOf = (call: PlannedCall): Option.Option<PlanArtifact> =>
  Option.flatMap(
    Option.filter(call.tool, () => call.status !== "failed"),
    (tool): Option.Option<PlanArtifact> => {
      if (tool.name === PROPOSE_PLAN_TOOL) {
        return Option.map(proposedPlanOf(tool.args), (plan) => ({
          _tag: "ProposedPlan",
          callId: tool.callId,
          plan,
        }));
      }

      return tool.name === TODO_WRITE_TOOL
        ? Option.map(todoItemsOf(tool.args), (items) => ({
            _tag: "TodoList",
            callId: tool.callId,
            items,
          }))
        : Option.none();
    }
  );

export const planArtifactsOf = (
  calls: ReadonlyArray<PlannedCall>
): ReadonlyArray<PlanArtifact> => {
  const artifacts = calls.flatMap((call) => Option.toArray(artifactOf(call)));
  const newestList = artifacts.findLast(
    (artifact) => artifact._tag === "TodoList"
  );

  return [
    ...(newestList === undefined ? [] : [newestList]),
    ...artifacts.filter((artifact) => artifact._tag === "ProposedPlan"),
  ];
};

export interface TodoStep {
  readonly content: string;
  readonly status: TodoStatus;
  readonly startedAtMs: Option.Option<number>;
  readonly durationMs: Option.Option<number>;
}

export interface TodoSteps {
  readonly callId: string;
  readonly steps: ReadonlyArray<TodoStep>;
}

interface TodoWrite {
  readonly callId: string;
  readonly items: ReadonlyArray<TodoItem>;
  readonly atMs: Option.Option<number>;
}

interface StepClock {
  readonly startedAtMs: Option.Option<number>;
  readonly endedAtMs: Option.Option<number>;
}

const UNTIMED: StepClock = {
  startedAtMs: Option.none(),
  endedAtMs: Option.none(),
};

const todoWritesOf = (
  entries: ReadonlyArray<ParsedEntry>
): ReadonlyArray<TodoWrite> => {
  const results = new Map(
    entries.flatMap((entry) =>
      entry._tag === "ToolResult" ? [[entry.callId, entry] as const] : []
    )
  );

  return entries.flatMap((entry) =>
    entry._tag === "Assistant"
      ? entry.parts.flatMap((part) => {
          if (part._tag !== "ToolCall" || part.name !== TODO_WRITE_TOOL) {
            return [];
          }

          const result = Option.fromUndefinedOr(results.get(part.callId));

          if (Option.exists(result, (shown) => shown.isError)) {
            return [];
          }

          return Option.toArray(
            Option.map(todoItemsOf(part.args), (items) => ({
              callId: part.callId,
              items,
              atMs: Option.orElse(
                Option.flatMap(result, (shown) => shown.timestampMs),
                () => entry.timestampMs
              ),
            }))
          );
        })
      : []
  );
};

const stepKey = (item: TodoItem): string => item.content.trim();

const clockAfter = (
  held: StepClock,
  item: TodoItem,
  write: TodoWrite,
  previousAtMs: Option.Option<number>
): StepClock => {
  if (item.status === "pending") {
    return UNTIMED;
  }

  if (item.status === "in_progress") {
    return {
      startedAtMs: Option.orElse(held.startedAtMs, () => write.atMs),
      endedAtMs: Option.none(),
    };
  }

  return Option.isSome(held.endedAtMs)
    ? held
    : {
        startedAtMs: Option.orElse(held.startedAtMs, () => previousAtMs),
        endedAtMs: write.atMs,
      };
};

export const latestTodoSteps = (
  entries: ReadonlyArray<ParsedEntry>
): Option.Option<TodoSteps> => {
  const writes = todoWritesOf(entries);
  const clocks = new Map<string, StepClock>();
  let previousAtMs: Option.Option<number> = Option.none();

  for (const write of writes) {
    for (const item of write.items) {
      const key = stepKey(item);

      clocks.set(
        key,
        clockAfter(clocks.get(key) ?? UNTIMED, item, write, previousAtMs)
      );
    }

    previousAtMs = write.atMs;
  }

  return Option.map(Option.fromUndefinedOr(writes.at(-1)), (latest) => ({
    callId: latest.callId,
    steps: latest.items.map((item) => {
      const clock = clocks.get(stepKey(item)) ?? UNTIMED;

      return {
        content: item.content.trim(),
        status: item.status,
        startedAtMs: clock.startedAtMs,
        durationMs: Option.flatMap(clock.startedAtMs, (started) =>
          Option.map(clock.endedAtMs, (ended) => Math.max(0, ended - started))
        ),
      };
    }),
  }));
};
