import { ThreadId } from "@cairn/protocol/Ids";
import { copyJson } from "@earendil-works/chord/json";
import type {
  AgentChange,
  ConversationId,
  InputSubmissionDraft,
  Session,
  Tx,
} from "@earendil-works/pi-durable";
import { defineExtension, LiveDoc } from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Option, Predicate, Result } from "effect";

import { BriefTtl } from "../brain/BriefTtl.ts";
import type { ApprovalRecord } from "../brain/CairnDocs.ts";
import { durable, durableRunner, runnerOf } from "../brain/Durable.ts";
import type { DurableCallError, DurableRunner } from "../brain/Durable.ts";
import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { ChildDoc, isLinked, SubagentsDoc } from "../brain/SubagentDocs.ts";
import {
  NO_SUBAGENT_CRASHES,
  NO_SUBAGENT_FAULTS,
  SubagentCrashes,
  SubagentFaults,
} from "../brain/SubagentFaults.ts";
import type {
  SubagentCrashHooks,
  SubagentFaultSet,
} from "../brain/SubagentFaults.ts";
import { ModelHealth } from "../models/ModelHealth.ts";
import { ModelSpecs } from "../models/ModelSpecs.ts";
import { SettingsStore } from "../models/SettingsStore.ts";
import { BudgetBook } from "../usage/BudgetBook.ts";
import { gateDecision } from "../usage/Budgets.ts";
import {
  defaultBudgetAccess,
  NO_DEFAULT_BUDGET,
} from "../usage/DefaultBudget.ts";
import type { DefaultBudgetAccess } from "../usage/DefaultBudget.ts";
import { ChildWorkspaces } from "../workspaces/ChildWorkspaces.ts";
import { listParent, SPAWN_TOOL } from "./BrainCap.ts";
import { BriefFaults, NO_BRIEF_FAULTS } from "./BriefFaults.ts";
import type { BriefFaultHooks } from "./BriefFaults.ts";
import { conversationOf } from "./Delivery.ts";
import { inputPartsOf, subagentTaskSet } from "./SubagentTasks.ts";
import type {
  BudgetAccess,
  ChildWorkspaceAccess,
  ModelAccess,
  SubagentTasks,
} from "./SubagentTasks.ts";
import {
  childAgentOf,
  nodeAgentOf,
  DEFAULT_TOOL_OPTIONS,
  subagentToolSet,
} from "./SubagentTools.ts";
import type { SubagentToolOptions } from "./SubagentTools.ts";

export const SUBAGENTS_EXTENSION = "cairn.subagents";

interface ChildAgentHolder {
  agent: (typed: boolean) => AgentChange;
}

export const workspaceAccess = (
  workspaces: ChildWorkspaces["Service"],
  context: Context.Context<never>
): ChildWorkspaceAccess => {
  const run = Effect.runPromiseWith(context);

  return {
    prepare: async (input) =>
      await run(
        workspaces
          .prepare(input)
          .pipe(
            Effect.result,
            Effect.map(Result.mapError((error) => error.message))
          )
      ),
  };
};

export const modelAccess = (
  specs: ModelSpecs["Service"],
  context: Context.Context<never>
): ModelAccess => {
  const run = Effect.runPromiseWith(context);

  return {
    resolve: async (spec) =>
      await run(
        specs.resolve(spec).pipe(
          Effect.result,
          Effect.map(
            Result.mapError((error) => ({
              retry: Predicate.isTagged(error, "ModelSpecsUnavailable"),
              why: error.message,
            }))
          )
        )
      ),
  };
};

export const budgetAccess = (
  book: BudgetBook["Service"],
  context: Context.Context<never>
): BudgetAccess => {
  const run = Effect.runPromiseWith(context);

  return {
    admit: async (parentThreadId) =>
      await run(
        book.coveringOf(ThreadId.make(parentThreadId)).pipe(
          Effect.map((covering) =>
            Option.match(gateDecision(SPAWN_TOOL, covering, []), {
              onNone: () => Result.void,
              onSome: (text) => Result.fail(text),
            })
          )
        )
      ),
  };
};

const ADMIT_ALL: BudgetAccess = {
  admit: async () => await Promise.resolve(Result.void),
};

const NO_MODELS: ModelAccess = {
  resolve: async () =>
    await Promise.resolve(
      Result.fail({
        retry: false,
        why: "This brain checks no models; leave model out.",
      })
    ),
};

const NO_WORKSPACES: ChildWorkspaceAccess = {
  prepare: async () =>
    await Promise.resolve(
      Result.fail("This copy of the subagent tasks makes no workspaces.")
    ),
};

const build = (
  faults: SubagentFaultSet,
  tuning: SubagentToolOptions,
  workspaces: ChildWorkspaceAccess,
  briefFaults: BriefFaultHooks,
  models: ModelAccess,
  crashes: SubagentCrashHooks,
  budgets: BudgetAccess,
  defaults: DefaultBudgetAccess,
  run: DurableRunner
) => {
  const child: ChildAgentHolder = { agent: () => ({}) };

  const tasks: SubagentTasks = subagentTaskSet({
    run,
    faults,
    childAgent: (typed) => child.agent(typed),
    workspaces,
    settleDelayMillis: tuning.settleDelayMillis,
    wakeDelayMillis: tuning.wakeDelayMillis,
    wokenDelayMillis: tuning.wokenDelayMillis,
    briefFaults,
    models,
    budgets,
    maxLivePerBrain: tuning.maxLivePerBrain,
    questionTtlMillis: tuning.questionTtlMillis,
    questionWindowMillis: tuning.questionWindowMillis,
    crashAt: crashes.at,
  });

  const tools = subagentToolSet(
    faults,
    tasks,
    models,
    run,
    tuning,
    crashes.at,
    defaults
  );

  child.agent = childAgentOf(tools);

  return {
    tasks,
    tools,
    extension: defineExtension({
      name: SUBAGENTS_EXTENSION,
      tools: [...tools.parent, ...tools.child],
      tasks: [
        tasks.Anchor,
        tasks.Brief,
        tasks.StartChild,
        tasks.BriefTell,
        tasks.Reporter,
        tasks.Check,
      ],
    }),
  };
};

export const subagentsExtension = (
  faults: SubagentFaultSet,
  workspaces: ChildWorkspaceAccess,
  run: DurableRunner,
  tuning: SubagentToolOptions = DEFAULT_TOOL_OPTIONS,
  briefFaults: BriefFaultHooks = NO_BRIEF_FAULTS,
  models: ModelAccess = NO_MODELS,
  crashes: SubagentCrashHooks = NO_SUBAGENT_CRASHES,
  budgets: BudgetAccess = ADMIT_ALL,
  defaults: DefaultBudgetAccess = NO_DEFAULT_BUDGET
): CairnExtension => ({
  order: ExtensionOrder.subagents,
  extension: build(
    faults,
    tuning,
    workspaces,
    briefFaults,
    models,
    crashes,
    budgets,
    defaults,
    run
  ).extension,
});

const host = build(
  NO_SUBAGENT_FAULTS,
  DEFAULT_TOOL_OPTIONS,
  NO_WORKSPACES,
  NO_BRIEF_FAULTS,
  NO_MODELS,
  NO_SUBAGENT_CRASHES,
  ADMIT_ALL,
  NO_DEFAULT_BUDGET,
  // oxlint-disable-next-line automation/no-bare-effect-run
  runnerOf(Context.empty())
);

const hostTasks = host.tasks;

export const nodeChildTools = nodeAgentOf(host.tools);

export const answerBrief =
  (faults: BriefFaultHooks) =>
  async (
    tx: Tx,
    parent: ConversationId,
    record: ApprovalRecord
  ): Promise<void> => {
    await hostTasks.briefAnswered(tx, parent, record);
    faults.at("go-commit");
  };

export const steerReporter = (
  session: Pick<Session, "commit" | "snapshot">,
  conversationId: ConversationId,
  input: InputSubmissionDraft
): Effect.Effect<boolean, DurableCallError> =>
  durable("subagents.steer", async (context) => {
    const link = await session.snapshot(ChildDoc, conversationId, context);
    const { requestId } = input;

    if (!isLinked(link) || requestId === undefined) {
      return false;
    }

    const parent = conversationOf(link.parentConversationId);

    return await session.commit(async (tx) => {
      const registry = await tx.doc(SubagentsDoc, parent);
      const item = registry.items[link.key];

      if (item === undefined || item.inputs[requestId] !== undefined) {
        return false;
      }

      const live = await tx.doc(LiveDoc, conversationId);

      if (input.whenBusy === "reject" && live.run !== undefined) {
        return false;
      }

      await listParent(tx, parent);

      const taskId = await tx.createTask(
        hostTasks.Reporter,
        {
          key: link.key,
          child: conversationId,
          childThreadId: item.threadId,
          requestId,
          content: inputPartsOf(input.content),
          entry:
            input.entry === undefined
              ? null
              : {
                  kind: input.entry.kind,
                  data:
                    input.entry.data === undefined
                      ? null
                      : copyJson(input.entry.data),
                },
          whenBusy: input.whenBusy ?? "followUp",
          quiet: true,
        },
        {
          ownership: { kind: "conversation" },
          background: true,
          conversationId: parent,
        }
      );

      item.inputs[requestId] = taskId;
      item.status = "working";

      return true;
    }, context);
  });

export class Subagents extends Context.Service<
  Subagents,
  {
    readonly extension: CairnExtension;
  }
>()("cairn/server/subagents/Subagents") {
  static readonly layerWith = (
    faults: SubagentFaultSet,
    tuning: SubagentToolOptions = DEFAULT_TOOL_OPTIONS
  ) =>
    Layer.effect(
      Subagents,
      Effect.gen(function* () {
        const workspaces = workspaceAccess(
          yield* ChildWorkspaces,
          yield* Effect.context()
        );

        return Subagents.of({
          extension: subagentsExtension(
            faults,
            workspaces,
            yield* durableRunner,
            tuning,
            yield* BriefFaults,
            modelAccess(yield* ModelSpecs, yield* Effect.context()),
            NO_SUBAGENT_CRASHES,
            budgetAccess(yield* BudgetBook, yield* Effect.context()),
            defaultBudgetAccess(yield* SettingsStore, yield* Effect.context())
          ),
        });
      })
    ).pipe(
      Layer.provide(ModelSpecs.layerNoDeps),
      Layer.provide(BudgetBook.layer)
    );

  static readonly layer = Layer.effect(
    Subagents,
    Effect.gen(function* () {
      const faults = yield* SubagentFaults;
      const briefFaults = yield* BriefFaults;
      const briefTtlMillis = yield* BriefTtl;
      const crashes = yield* SubagentCrashes;

      const workspaces = workspaceAccess(
        yield* ChildWorkspaces,
        yield* Effect.context()
      );

      return Subagents.of({
        extension: subagentsExtension(
          faults,
          workspaces,
          yield* durableRunner,
          { ...DEFAULT_TOOL_OPTIONS, briefTtlMillis },
          briefFaults,
          modelAccess(yield* ModelSpecs, yield* Effect.context()),
          crashes,
          budgetAccess(yield* BudgetBook, yield* Effect.context()),
          defaultBudgetAccess(yield* SettingsStore, yield* Effect.context())
        ),
      });
    })
  ).pipe(
    Layer.provide(ModelSpecs.layerNoDeps),
    Layer.provide(BudgetBook.layer)
  );

  static readonly layerTest = Subagents.layer.pipe(
    Layer.provide(ChildWorkspaces.layerTest),
    Layer.provide(SettingsStore.layerTest),
    Layer.provide(ModelHealth.layerTest)
  );
}
