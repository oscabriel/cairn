import { setTimeout as sleep } from "node:timers/promises";

import type { CriterionProposal } from "@cairn/protocol/Policy";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  createModels,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import type {
  Conversation,
  EntryRecord,
  Storage,
} from "@earendil-works/pi-durable";
import {
  createRegistry,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { Context, Option } from "effect";

import { ThreadMeta } from "../brain/CairnDocs.ts";
import { runnerOf } from "../brain/Durable.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { testLimit } from "../EventuallyTestKit.ts";
import { GoalDoc, JudgeRunsDoc } from "./GoalDocs.ts";
import type { GoalState, JudgeRunsState } from "./GoalDocs.ts";
import { goalsExtension } from "./GoalTools.ts";
import type { JudgeFaults, JudgeModels } from "./JudgeRun.ts";
import { VERDICT_NOTE } from "./JudgeRun.ts";
import { bindCriteria } from "./Verdicts.ts";

export const memoryStore = (): Storage => new MemoryStorage();

export interface KitModel {
  readonly provider: string;
  readonly modelId: string;
}

export interface KitOptions {
  readonly storage: Storage;
  readonly model: KitModel;
  readonly responses: ReadonlyArray<AssistantMessage>;
  readonly judges: JudgeModels;
  readonly faults: JudgeFaults;
}

export interface GoalKit {
  readonly harness: Harness;
  close(): Promise<void>;
}

export const callTool = (
  tool: string,
  args: Record<string, JsonValue>,
  id: string
): AssistantMessage =>
  fauxAssistantMessage(fauxToolCall(tool, args, { id }), {
    stopReason: "toolUse",
  });

export const say = (text: string): AssistantMessage =>
  fauxAssistantMessage(text);

export type KitBase = Omit<KitOptions, "judges" | "faults">;

export const openKitWith = async (
  options: KitBase,
  goals: CairnExtension,
  context: ChordContext
): Promise<GoalKit> => {
  const faux = fauxProvider({
    provider: options.model.provider,
    models: [{ id: options.model.modelId }],
  });

  faux.setResponses([
    ...options.responses,
    ...Array.from({ length: 20 }, () => say("done")),
  ]);

  const models = createModels();

  models.setProvider(faux.provider);

  const registry = createRegistry();

  registry.install(goals.extension);

  const harness = await Harness.open(
    options.storage,
    {
      models,
      registry,
      settings: { retry: { enabled: false } },
      env: (target) =>
        target.cwd === undefined
          ? undefined
          : new NodeExecutionEnv({ cwd: target.cwd }),
    },
    context
  );

  harness.resume();

  return {
    harness,
    close: async () => {
      await harness.close(context);
    },
  };
};

export const openGoalKit = async (
  options: KitOptions,
  context: ChordContext
): Promise<GoalKit> =>
  await openKitWith(
    options,
    goalsExtension(options.judges, options.faults, runnerOf(Context.empty())),
    context
  );

export const createGoalThread = async (
  kit: GoalKit,
  input: {
    readonly threadId: string;
    readonly cwd: string;
    readonly model: KitModel;
    readonly objective: string;
    readonly criteria: ReadonlyArray<CriterionProposal>;
    readonly now: number;
  },
  context: ChordContext
): Promise<Conversation> => {
  const conversation = await kit.harness.createConversation(
    {
      ownership: { kind: "ownerless" },
      agent: { model: input.model, cwd: input.cwd },
      init: async (tx, id) => {
        const meta = await tx.doc(ThreadMeta, id);

        meta.threadId = input.threadId;
      },
    },
    context
  );

  if (input.criteria.length > 0) {
    await kit.harness.commit(async (tx) => {
      await bindCriteria(
        tx,
        conversation.id,
        {
          objective: Option.some(input.objective),
          criteria: input.criteria,
          mode: "replace",
        },
        input.now
      );
    }, context);
  }

  return conversation;
};

export const send = async (
  conversation: Conversation,
  text: string,
  requestId: string,
  context: ChordContext
): Promise<void> => {
  await conversation.submit(
    { type: "input", content: text, requestId },
    context
  );
  await conversation.waitForIdle(context);
};

export const readGoal = async (
  kit: GoalKit,
  conversation: Conversation,
  context: ChordContext
): Promise<GoalState | undefined> =>
  await kit.harness.snapshot(GoalDoc, conversation.id, context);

export const readRuns = async (
  kit: GoalKit,
  conversation: Conversation,
  context: ChordContext
): Promise<JudgeRunsState | undefined> =>
  await kit.harness.snapshot(JudgeRunsDoc, conversation.id, context);

export const waitForJudges = async (
  kit: GoalKit,
  conversation: Conversation,
  limitMs: number,
  context: ChordContext
): Promise<boolean> => {
  const deadline = performance.now() + testLimit(limitMs);

  while (performance.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop
    const runs = await readRuns(kit, conversation, context);
    const items = Object.values(runs?.items ?? {});

    if (items.length > 0 && items.every((item) => item.settledAt !== null)) {
      return true;
    }

    // oxlint-disable-next-line no-await-in-loop
    await sleep(20);
  }

  return false;
};

export const verdictNotes = async (
  conversation: Conversation,
  context: ChordContext
): Promise<ReadonlyArray<EntryRecord>> => {
  const view = await conversation.context(context);

  return view.entries.filter((entry) => entry.kind === VERDICT_NOTE);
};

export const toolResults = async (
  conversation: Conversation,
  context: ChordContext
): Promise<ReadonlyMap<string, string>> => {
  const view = await conversation.context(context);

  return new Map(
    view.messages.flatMap((message: Message) =>
      message.role === "toolResult"
        ? [
            [
              message.toolCallId,
              message.content
                .map((part) => (part.type === "text" ? part.text : ""))
                .join(""),
            ] as const,
          ]
        : []
    )
  );
};
