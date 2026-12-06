import { EntryId } from "@cairn/protocol/Ids";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  ConversationId,
  Harness,
  TaskRecord,
} from "@earendil-works/pi-durable";
import { DEFAULT_RESTART_LIMIT } from "@earendil-works/pi-durable";
import { Effect, Function, Option, Schema } from "effect";

import { approvalIdOf } from "../approvals/ApprovalLedger.ts";
import { Brain } from "./Brain.ts";
import { Approvals } from "./CairnDocs.ts";
import { durable, errorText } from "./Durable.ts";
import { piEntryId } from "./PiIds.ts";
import { WorkflowsDoc } from "./WorkflowsDoc.ts";

export const CRASH_LIMIT = DEFAULT_RESTART_LIMIT;

export const TOOL_TASK = "pi.tool";

export type CountedTask = Pick<
  TaskRecord<JsonValue, unknown, unknown>,
  | "id"
  | "kind"
  | "conversationId"
  | "abortRequested"
  | "restarts"
  | "owner"
  | "input"
>;

export interface KeptWaits {
  readonly kinds: ReadonlySet<string>;
  readonly tools: ReadonlySet<string>;
}

const ToolInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("nested"),
    call: Schema.Struct({ name: Schema.String }),
  }),
  Schema.Struct({
    kind: Schema.Literal("model"),
    assistant: Schema.Finite,
    callId: Schema.String,
  }),
]);

const decodeToolInput = Schema.decodeUnknownOption(ToolInput);

const AssistantCalls = Schema.Struct({
  content: Schema.Array(Schema.Unknown),
});

const decodeAssistantCalls = Schema.decodeUnknownOption(AssistantCalls);

const decodeToolCall = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("toolCall"),
    id: Schema.String,
    name: Schema.String,
  })
);

export const namedWaits = (
  tasks: ReadonlyArray<CountedTask>,
  tools: ReadonlySet<string>
): ReadonlySet<number> =>
  new Set(
    tasks.flatMap((task) => {
      const input = decodeToolInput(task.input);

      return task.kind === TOOL_TASK &&
        Option.isSome(input) &&
        input.value.kind === "nested" &&
        tools.has(input.value.call.name)
        ? [Number(task.id)]
        : [];
    })
  );

const callName = async (
  harness: Harness,
  task: CountedTask,
  context: ChordContext
): Promise<Option.Option<string>> => {
  const input = decodeToolInput(task.input);

  if (Option.isNone(input)) {
    return Option.none();
  }

  if (input.value.kind === "nested") {
    return Option.some(input.value.call.name);
  }

  const { assistant, callId } = input.value;
  const entryId = piEntryId(EntryId.make(assistant));
  const conversation = await harness.conversation(task.conversationId, context);

  const page = await conversation?.entries(
    { minEntryId: entryId, maxEntryId: entryId },
    1,
    undefined,
    context
  );

  const [message] = page?.items[0]?.model ?? [];

  return Option.flatMap(decodeAssistantCalls(message), ({ content }) =>
    Option.map(
      Option.fromUndefinedOr(
        content
          .map((part) => decodeToolCall(part))
          .flatMap(Option.toArray)
          .find((call) => call.id === callId)
      ),
      (call) => call.name
    )
  );
};

const perConversation = <A>(
  read: (conversationId: ConversationId) => Promise<A>
) => {
  const held = new Map<ConversationId, Promise<A>>();

  return async (conversationId: ConversationId): Promise<A> => {
    const known = held.get(conversationId);

    if (known !== undefined) {
      return await known;
    }

    const next = read(conversationId);

    held.set(conversationId, next);

    return await next;
  };
};

export const toolWaits = async (
  harness: Harness,
  tasks: ReadonlyArray<CountedTask>,
  tools: ReadonlySet<string>,
  context: ChordContext
): Promise<ReadonlySet<number>> => {
  const recordsOf = perConversation(async (conversationId) => {
    const doc = await harness.snapshot(Approvals, conversationId, context);

    return new Set(Object.keys(doc?.items ?? {}));
  });

  const scriptsOf = perConversation(async (conversationId) => {
    const doc = await harness.snapshot(WorkflowsDoc, conversationId, context);

    return new Set(
      Object.values(doc?.items ?? {}).flatMap((row) =>
        row.codemodeTaskId === null ? [] : [row.codemodeTaskId]
      )
    );
  });

  const named = namedWaits(tasks, tools);

  const waits = async (task: CountedTask): Promise<boolean> => {
    const id = Number(task.id);

    if (named.has(id)) {
      return true;
    }

    const records = await recordsOf(task.conversationId);

    if (records.has(approvalIdOf(id))) {
      return true;
    }

    const scripts = await scriptsOf(task.conversationId);

    if (scripts.has(id)) {
      return true;
    }

    if (tools.size === 0) {
      return false;
    }

    const name = await callName(harness, task, context);

    return Option.exists(name, (found) => tools.has(found));
  };

  const calls = tasks.filter((task) => task.kind === TOOL_TASK);
  const waiting = await Promise.all(calls.map(waits));

  return new Set(
    calls.flatMap((task, index) =>
      waiting[index] === true ? [Number(task.id)] : []
    )
  );
};

const keptToolCalls = (
  tasks: ReadonlyArray<CountedTask>,
  waits: ReadonlySet<number>
): ReadonlySet<number> => {
  const byId = new Map(tasks.map((task) => [Number(task.id), task]));
  const kept = new Set<number>();

  for (const wait of waits) {
    let current = Option.some(wait);

    while (Option.isSome(current) && !kept.has(current.value)) {
      kept.add(current.value);

      current = Option.flatMap(
        Option.fromUndefinedOr(byId.get(current.value)),
        (task) =>
          Option.filter(
            Option.map(Option.fromUndefinedOr(task.owner), Number),
            (owner) => byId.get(owner)?.kind === TOOL_TASK
          )
      );
    }
  }

  return kept;
};

export const crashLooped = (
  tasks: ReadonlyArray<CountedTask>,
  kept: {
    readonly kinds: ReadonlySet<string>;
    readonly waits: ReadonlySet<number>;
  }
): ReadonlyArray<CountedTask> => {
  const keptCalls = keptToolCalls(tasks, kept.waits);

  return tasks.filter(
    (task) =>
      !task.abortRequested &&
      (task.restarts ?? 0) >= CRASH_LIMIT &&
      !kept.kinds.has(task.kind) &&
      !(task.kind === TOOL_TASK && keptCalls.has(Number(task.id)))
  );
};

export interface CrashCount {
  readonly cutOff: number;
  readonly ended: ReadonlyArray<CountedTask>;
}

export const endCrashLoopedIn = async (
  harness: Harness,
  kept: KeptWaits,
  context: ChordContext,
  onFailed: (task: CountedTask, error: string) => void = Function.constVoid
): Promise<CrashCount> => {
  const inspection = await harness.inspect(context);
  const records = inspection.tasks.map((task) => task.record);
  const waits = await toolWaits(harness, records, kept.tools, context);
  const looped = crashLooped(records, { kinds: kept.kinds, waits });
  const ended: Array<CountedTask> = [];

  for (const task of looped) {
    try {
      // oxlint-disable-next-line no-await-in-loop
      await harness.abortTask(task.id, context);
      ended.push(task);
    } catch (error) {
      onFailed(task, errorText(error));
    }
  }

  return {
    cutOff: records.filter((task) => (task.restarts ?? 0) >= CRASH_LIMIT)
      .length,
    ended,
  };
};

export const endCrashLoopedTasks = (kept: KeptWaits) =>
  Effect.gen(function* () {
    const found = yield* Effect.serviceOption(Brain);

    if (Option.isNone(found)) {
      return;
    }

    const { harness } = yield* found.value.session;
    const failed: Array<{ task: CountedTask; error: string }> = [];

    const count = yield* durable(
      "crash-limit",
      async (context) =>
        await endCrashLoopedIn(harness, kept, context, (task, error) => {
          failed.push({ task, error });
        })
    );

    for (const { task, error } of failed) {
      yield* Effect.logWarning("crash-looped task was not ended").pipe(
        Effect.annotateLogs({
          event: "boot_crash_limit_failed",
          taskId: task.id,
          error,
        })
      );
    }

    for (const task of count.ended) {
      yield* Effect.logWarning("crash-looped task ended").pipe(
        Effect.annotateLogs({
          event: "boot_crash_limit",
          taskId: task.id,
          task: task.kind,
          conversationId: task.conversationId,
          restarts: task.restarts ?? 0,
        })
      );
    }

    yield* Effect.logInfo(
      `ended ${count.ended.length} crash-looped tasks`
    ).pipe(
      Effect.annotateLogs({
        event: "boot_crash_limit_done",
        ended: count.ended.length,
        cutOff: count.cutOff,
      })
    );
  });
