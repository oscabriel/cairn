import { narrowerMode } from "@cairn/client-logic/EffectiveMode";
import { ConversationId } from "@cairn/protocol/Ids";
import { DEFAULT_RUNTIME_MODE } from "@cairn/protocol/Policy";
import type { RuntimeMode } from "@cairn/protocol/Policy";
import { MAX_SUBAGENT_DEPTH } from "@cairn/protocol/Subagents";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { Effect, Option } from "effect";

import type { ApprovalLedgerError } from "../approvals/ApprovalLedger.ts";
import { settlementText, approvalLedger } from "../approvals/ApprovalLedger.ts";
import { Permissions } from "./CairnDocs.ts";
import type { DurableRunner } from "./Durable.ts";
import { piConversationId } from "./PiIds.ts";
import { ChildDoc, isLinked } from "./SubagentDocs.ts";

export type GatedAction = "read" | "edit" | "command" | "executor";

export const modeAsks = (mode: RuntimeMode, action: GatedAction): boolean => {
  if (action === "read" || mode === "full-access") {
    return false;
  }

  return mode === "approval-required" || action !== "edit";
};

export interface ThreadPermissions {
  readonly mode: RuntimeMode;
  readonly allow: ReadonlyArray<string>;
}

export const DEFAULT_PERMISSIONS: ThreadPermissions = {
  mode: DEFAULT_RUNTIME_MODE,
  allow: [],
};

export const callAsks = (
  permissions: ThreadPermissions,
  tool: string,
  action: GatedAction
): boolean =>
  modeAsks(permissions.mode, action) && !permissions.allow.includes(tool);

const ANCESTOR_HOPS = MAX_SUBAGENT_DEPTH + 2;

export const readPermissions = async (
  api: Pick<ToolExecutionApi, "snapshot" | "conversationId">,
  context: ChordContext,
  from: ToolExecutionApi["conversationId"] = api.conversationId
): Promise<ThreadPermissions> => {
  const doc = await api.snapshot(Permissions, from, context);

  const own =
    doc === undefined
      ? DEFAULT_PERMISSIONS
      : { mode: doc.mode, allow: [...doc.allow] };

  let { mode } = own;
  let conversationId = from;

  for (let hop = 0; hop < ANCESTOR_HOPS; hop += 1) {
    // oxlint-disable-next-line no-await-in-loop
    const link = await api.snapshot(ChildDoc, conversationId, context);

    if (!isLinked(link)) {
      break;
    }

    conversationId = piConversationId(
      ConversationId.make(link.parentConversationId)
    );

    // oxlint-disable-next-line no-await-in-loop
    const parent = await api.snapshot(Permissions, conversationId, context);

    mode = narrowerMode(mode, parent?.mode ?? DEFAULT_RUNTIME_MODE);
  }

  return { mode, allow: own.allow };
};

export const parentCeiling = async (
  api: Pick<ToolExecutionApi, "snapshot" | "conversationId">,
  context: ChordContext
): Promise<Option.Option<RuntimeMode>> => {
  const link = await api.snapshot(ChildDoc, api.conversationId, context);

  if (!isLinked(link)) {
    return Option.none();
  }

  const parent = await readPermissions(
    api,
    context,
    piConversationId(ConversationId.make(link.parentConversationId))
  );

  return Option.some(parent.mode);
};

export const EFFECT_MARK = "cairn.effect";

export const MAY_HAVE_RUN =
  "Interrupted after it started, so it may have run. Not retried. Check its result with a read before calling it again.";

export const GATED_APPROVAL_TTL_MILLIS = 24 * 60 * 60 * 1000;

export const GATED_SUMMARY_MAX = 2000;

export const cutSummary = (text: string): string =>
  text.length > GATED_SUMMARY_MAX
    ? `${text.slice(0, GATED_SUMMARY_MAX)}... (${text.length - GATED_SUMMARY_MAX} more characters)`
    : text;

const errorResult = (text: string): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  isError: true,
});

const approve = (
  api: ToolExecutionApi,
  tool: string,
  summary: string
): Effect.Effect<Option.Option<string>> => {
  const ledger = approvalLedger(api);

  return Effect.gen(function* () {
    yield* ledger.ask({
      tool,
      kind: "tool-call",
      summary: cutSummary(summary),
      ttlMillis: GATED_APPROVAL_TTL_MILLIS,
      payload: Option.none(),
      acceptedBy: Option.none(),
    });

    const settlement = yield* ledger.awaitSettlement;

    return settlement.status === "accepted"
      ? Option.none<string>()
      : Option.some(
          `Not run: the approval for this call was ${settlementText(settlement)}.`
        );
  }).pipe(
    Effect.catchTag("ApprovalLedgerError", (failure: ApprovalLedgerError) =>
      Effect.succeedSome(`${failure.message} Nothing ran.`)
    )
  );
};

export type Summarize<A> = (args: A) => string;

export const gatedTool = <T extends ToolRegistration>(
  tool: T,
  action: GatedAction,
  summarize: Summarize<Parameters<T["execute"]>[0]>,
  run: DurableRunner
): T => ({
  ...tool,
  replay: "safe",
  execute: async (args, api, context) => {
    const mark = await api.memo<string>(EFFECT_MARK, context);

    if (mark !== undefined) {
      return errorResult(MAY_HAVE_RUN);
    }

    const permissions = await readPermissions(api, context);

    if (callAsks(permissions, tool.name, action)) {
      const refusal = await run.promise(
        approve(api, tool.name, summarize(args)),
        { signal: context.abortSignal }
      );

      if (Option.isSome(refusal)) {
        return errorResult(refusal.value);
      }
    }

    await api.memo(EFFECT_MARK, "started", context);

    return await tool.execute(args, api, context);
  },
});
