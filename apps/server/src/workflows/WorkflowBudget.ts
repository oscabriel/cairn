import { setTimeout as sleep } from "node:timers/promises";

import { EntryId } from "@cairn/protocol/Ids";
import type { ModelRef } from "@cairn/protocol/Models";
import { BudgetRaisePayload } from "@cairn/protocol/Policy";
import { Budget } from "@cairn/protocol/Spend";
import type { Budget as BudgetType } from "@cairn/protocol/Spend";
import { NOTICE_ENTRY_KIND } from "@cairn/protocol/Thread";
import type { NoticeEntryData } from "@cairn/protocol/Thread";
import type { JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage, Message, Models } from "@earendil-works/pi-ai";
import type {
  ConversationId,
  Cursor,
  EntryRecord,
  Tx,
} from "@earendil-works/pi-durable";
import { defineTask, InboxDoc, UsageDoc } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";

import { UNDECIDED, cancelRecord } from "../approvals/ApprovalLedger.ts";
import { Approvals, ThreadMeta } from "../brain/CairnDocs.ts";
import type {
  ApprovalPayloadState,
  ApprovalRecord,
} from "../brain/CairnDocs.ts";
import {
  emit,
  eventKind,
  isEventObject,
  reactor,
  UnreadableEvent,
} from "../brain/Events.ts";
import type { EventRecord, Reactor } from "../brain/Events.ts";
import { applyNote, hasQueuedReset, readNote } from "../brain/NoteAdmission.ts";
import { piEntryId } from "../brain/PiIds.ts";
import type { WorkflowItemState } from "../brain/WorkflowsDoc.ts";
import { WorkflowsDoc } from "../brain/WorkflowsDoc.ts";
import {
  catalogLookupOf,
  listMicrosOf,
  priceOf,
} from "../models/ModelPrice.ts";
import { conversationOf } from "../subagents/Delivery.ts";
import { failsVisibly } from "../subagents/TaskFailures.ts";
import { isWorkflowEnded, usageTotals } from "./WorkflowDocs.ts";
import type { BudgetState, NodeItemState } from "./WorkflowDocs.ts";

export const METER_INTERVAL_MILLIS = 1000;

export const STOP_RECHECK_MILLIS = 250;

export const HOLD_RETRY_MILLIS = 15 * 60_000;

export const MAX_HOLDS = 20;

export const STOPPER_TASK = "cairn.workflow-budget-stop";

export const PUSH_TASK = "cairn.workflow-budget-push";

export const BUDGET_REACTOR = "cairn.workflow-budget";

export const RAISE_TOOL = "budget_raise";

const RAISE_TTL_MILLIS = 7 * 24 * 3_600_000;

const ASSISTANT_ENTRY = "pi.assistant";

const SCAN_PAGE = 256;

export const workflowRaiseIdOf = (workflowId: string, epoch: number) =>
  `budget-raise-${workflowId}-${String(epoch)}`;

const noticeIdOf = (
  workflowId: string,
  line: "soft" | "spent",
  epoch: number
) => `${workflowId}-budget-${line}-${String(epoch)}`;

export interface NodeSpend {
  readonly tokens: number;
  readonly listMicros: number;
  readonly unpricedTokens: number;
  readonly turns: number;
  readonly pricedResponses: number;
}

export const NO_SPEND: NodeSpend = {
  tokens: 0,
  listMicros: 0,
  unpricedTokens: 0,
  turns: 0,
  pricedResponses: 0,
};

export interface ScannedResponses {
  readonly after: number;
  readonly responseTokens: number;
  readonly listMicros: number;
  readonly unpricedTokens: number;
  readonly turns: number;
  readonly pricedResponses: number;
}

const NOTHING_SCANNED: ScannedResponses = {
  after: 0,
  responseTokens: 0,
  listMicros: 0,
  unpricedTokens: 0,
  turns: 0,
  pricedResponses: 0,
};

const isAssistant = (
  message: Message | undefined
): message is AssistantMessage => message?.role === "assistant";

const count = (value: number) => Math.max(0, Math.round(value));

export const responsePrice = (
  models: Pick<Models, "getModel">,
  message: AssistantMessage
): Option.Option<number> => {
  const { usage } = message;

  if (usage.cost.total > 0) {
    return Option.some(Math.round(usage.cost.total * 1_000_000));
  }

  const model: ModelRef = {
    provider: message.provider,
    modelId: message.model,
  };

  return listMicrosOf(priceOf(model, catalogLookupOf(models)), {
    input: count(usage.input),
    output: count(usage.output),
    cacheRead: count(usage.cacheRead),
    cacheWrite: count(usage.cacheWrite),
    cacheWrite1h: count(usage.cacheWrite1h ?? 0),
  });
};

const addResponse = (
  scanned: ScannedResponses,
  entry: EntryRecord,
  models: Pick<Models, "getModel">
): ScannedResponses => {
  const message = entry.model?.[0];

  if (entry.kind !== ASSISTANT_ENTRY || !isAssistant(message)) {
    return { ...scanned, after: entry.id };
  }

  const tokens = message.usage.totalTokens;
  const price = responsePrice(models, message);

  return {
    after: entry.id,
    responseTokens: scanned.responseTokens + tokens,
    listMicros: scanned.listMicros + Option.getOrElse(price, () => 0),
    unpricedTokens:
      scanned.unpricedTokens + (Option.isSome(price) ? 0 : tokens),
    turns: scanned.turns + 1,
    pricedResponses: scanned.pricedResponses + (Option.isSome(price) ? 1 : 0),
  };
};

export class SpendCache {
  readonly #scanned = new Map<number, ScannedResponses>();

  async responses(
    tx: Tx,
    child: ConversationId,
    models: Pick<Models, "getModel">
  ): Promise<ScannedResponses> {
    let scanned = this.#scanned.get(child) ?? NOTHING_SCANNED;
    let page: Cursor | undefined;

    do {
      // oxlint-disable-next-line no-await-in-loop
      const read = await tx.scanEntries(
        {
          conversationId: child,
          minEntryId: piEntryId(EntryId.make(scanned.after + 1)),
          order: "ascending",
        },
        SCAN_PAGE,
        page
      );

      for (const entry of read.items) {
        scanned = addResponse(scanned, entry, models);
      }

      page = read.next;
    } while (page !== undefined);

    this.#scanned.set(child, scanned);

    return scanned;
  }
}

export const spendOf = (
  scanned: ScannedResponses,
  usage: Parameters<typeof usageTotals>[0]
): NodeSpend => {
  const tokens = Math.max(
    usageTotals(usage).totalTokens,
    scanned.responseTokens
  );

  return {
    tokens,
    listMicros: scanned.listMicros,
    unpricedTokens: scanned.unpricedTokens + (tokens - scanned.responseTokens),
    turns: scanned.turns,
    pricedResponses: scanned.pricedResponses,
  };
};

const childOf = (node: Readonly<NodeItemState>): Option.Option<number> =>
  Option.fromNullOr(node.conversationId);

export const readSpends = async (
  tx: Tx,
  row: Readonly<WorkflowItemState>,
  models: Pick<Models, "getModel">,
  cache: SpendCache
): Promise<Map<string, NodeSpend>> => {
  const scanned = new Map<string, ScannedResponses>();

  for (const node of Object.values(row.nodes)) {
    const child = childOf(node);

    if (Option.isSome(child)) {
      scanned.set(
        node.id,
        // oxlint-disable-next-line no-await-in-loop
        await cache.responses(tx, conversationOf(child.value), models)
      );
    }
  }

  const spends = new Map<string, NodeSpend>();

  for (const [nodeId, responses] of scanned) {
    const child = row.nodes[nodeId]?.conversationId ?? 0;

    spends.set(
      nodeId,
      // oxlint-disable-next-line no-await-in-loop
      spendOf(responses, await tx.doc(UsageDoc, conversationOf(child)))
    );
  }

  return spends;
};

export interface Meter {
  readonly tokens: number;
  readonly listMicros: number;
  readonly unpricedTokens: number;
  readonly turns: number;
}

export const meterOf = (spends: ReadonlyMap<string, NodeSpend>): Meter => {
  let tokens = 0;
  let listMicros = 0;
  let unpricedTokens = 0;
  let turns = 0;

  for (const spend of spends.values()) {
    tokens += spend.tokens;
    listMicros += spend.listMicros;
    unpricedTokens += spend.unpricedTokens;
    turns += spend.turns;
  }

  return { tokens, listMicros, unpricedTokens, turns };
};

export type WorkflowLimit = "tokens" | "dollars" | "turns" | "minutes";

export interface Standing {
  readonly reached: Option.Option<WorkflowLimit>;
  readonly warn: boolean;
  readonly fraction: number;
}

const fractionsOf = (
  budget: Readonly<BudgetState>,
  meter: Meter,
  elapsedMillis: number
): ReadonlyArray<readonly [WorkflowLimit, number]> => {
  const fractions: Array<readonly [WorkflowLimit, number]> = [];

  if (budget.maxTokens !== null) {
    fractions.push(["tokens", meter.tokens / budget.maxTokens]);
  }

  if (budget.maxListMicros !== null) {
    fractions.push([
      "dollars",
      budget.maxListMicros === 0
        ? Number.POSITIVE_INFINITY
        : meter.listMicros / budget.maxListMicros,
    ]);
  }

  if (budget.maxTurns !== null) {
    fractions.push(["turns", meter.turns / budget.maxTurns]);
  }

  if (budget.maxMinutes !== null) {
    fractions.push(["minutes", elapsedMillis / (budget.maxMinutes * 60_000)]);
  }

  return fractions;
};

export const standingOf = (
  budget: Readonly<BudgetState>,
  meter: Meter,
  elapsedMillis: number
): Standing => {
  const fractions = fractionsOf(budget, meter, elapsedMillis);
  const reached = fractions.find(([, fraction]) => fraction >= 1);
  const fraction = Math.max(0, ...fractions.map(([, used]) => used));

  return {
    reached: Option.map(Option.fromUndefinedOr(reached), ([limit]) => limit),
    warn: fractions.length > 0 && fraction >= budget.warnAt,
    fraction,
  };
};

const decodeRaise = Schema.decodeUnknownOption(BudgetRaisePayload);

const encodeBudget = Schema.encodeSync(Budget);

const budgetJson = (budget: BudgetType): BudgetState => {
  const encoded = encodeBudget(budget);

  return {
    maxListMicros: encoded.maxListMicros,
    maxTokens: encoded.maxTokens,
    maxTurns: encoded.maxTurns,
    maxMinutes: encoded.maxMinutes,
    planGuard: encoded.planGuard === null ? null : { ...encoded.planGuard },
    warnAt: encoded.warnAt,
  };
};

interface Raise {
  readonly record: Readonly<ApprovalRecord>;
  readonly payload: BudgetRaisePayload;
}

const raisesOf = (
  approvals: Readonly<Record<string, ApprovalRecord>>,
  workflowId: string
): ReadonlyArray<Raise> =>
  Object.values(approvals)
    .filter((record) => record.tool === RAISE_TOOL)
    .flatMap((record) =>
      Option.toArray(
        Option.map(
          Option.filter(
            decodeRaise(record.payload),
            (payload) => payload.scope === workflowId
          ),
          (payload) => ({ record, payload })
        )
      )
    )
    .toSorted((a, b) => a.record.askedAt - b.record.askedAt);

export interface Effective {
  readonly budget: BudgetState;
  readonly epoch: number;
  readonly raisedAt: Option.Option<number>;
}

export const effectiveBudget = (
  row: Readonly<Pick<WorkflowItemState, "id" | "budget">>,
  approvals: Readonly<Record<string, ApprovalRecord>>
): Effective => {
  let budget: BudgetState = { ...row.budget };
  let epoch = 0;
  let raisedAt = Option.none<number>();

  for (const raise of raisesOf(approvals, row.id)) {
    if (raise.record.status === "accepted") {
      budget = budgetJson(raise.payload.to);
      epoch += 1;
      raisedAt = Option.fromNullOr(raise.record.answeredAt);
    }
  }

  return { budget, epoch, raisedAt };
};

export const budgetStopped = (
  row: Readonly<Pick<WorkflowItemState, "id" | "budget" | "spentAt">>,
  approvals: Readonly<Record<string, ApprovalRecord>>
): boolean => {
  if (row.spentAt === null) {
    return false;
  }

  const { raisedAt } = effectiveBudget(row, approvals);

  return !Option.exists(raisedAt, (at) => at >= (row.spentAt ?? 0));
};

const raiseLine = (line: number | null, used: number) =>
  line === null || used < line ? line : Math.max(line * 2, used + line);

export const raisedBudget = (
  budget: Readonly<BudgetState>,
  meter: Meter,
  elapsedMillis: number
): BudgetState => {
  const minutes = Math.ceil(elapsedMillis / 60_000);

  return {
    ...budget,
    maxTokens: raiseLine(budget.maxTokens, meter.tokens),
    maxListMicros: raiseLine(budget.maxListMicros, meter.listMicros),
    maxTurns: raiseLine(budget.maxTurns, meter.turns),
    maxMinutes: raiseLine(budget.maxMinutes, minutes),
  };
};

export const minutesLineOf = (
  row: Readonly<WorkflowItemState> | undefined
): Option.Option<number> =>
  row === undefined || row.startedAt === null || row.budget.maxMinutes === null
    ? Option.none()
    : Option.some(row.startedAt + row.budget.maxMinutes * 60_000);

export interface MeterInput {
  readonly conversationId: ConversationId;
  readonly row: WorkflowItemState;
  readonly approvals: Readonly<Record<string, ApprovalRecord>>;
  readonly spends: ReadonlyMap<string, NodeSpend>;
  readonly at: number;
}

const lineData = (
  input: MeterInput,
  meter: Meter,
  effective: Effective,
  limit: Option.Option<WorkflowLimit>
): JsonValue => ({
  workflowId: input.row.id,
  conversationId: input.conversationId,
  epoch: effective.epoch,
  limit: Option.getOrNull(limit),
  spent: { ...meter },
  budget: { ...effective.budget },
});

export interface Metered {
  readonly standing: Standing;
  readonly stopped: boolean;
}

export const applyMeter = async (
  tx: Tx,
  input: MeterInput
): Promise<Metered> => {
  const { row, at } = input;
  const meter = meterOf(input.spends);
  const effective = effectiveBudget(row, input.approvals);
  const elapsed = Math.max(0, at - (row.startedAt ?? at));
  const standing = standingOf(effective.budget, meter, elapsed);

  if (
    row.spent.tokens !== meter.tokens ||
    row.spent.listMicros !== meter.listMicros ||
    row.spent.unpricedTokens !== meter.unpricedTokens
  ) {
    row.spent = {
      tokens: meter.tokens,
      listMicros: meter.listMicros,
      unpricedTokens: meter.unpricedTokens,
    };
  }

  if (isWorkflowEnded(row.state)) {
    return { standing, stopped: row.spentAt !== null };
  }

  if (
    row.spentAt !== null &&
    Option.exists(effective.raisedAt, (raised) => raised >= (row.spentAt ?? 0))
  ) {
    row.spentAt = null;
    row.softAt = null;
  }

  if (standing.warn && row.softAt === null) {
    row.softAt = at;

    await emit(tx, {
      name: "workflow.budget.soft",
      data: lineData(input, meter, effective, standing.reached),
      at,
      context: Option.none(),
    });
  }

  if (Option.isSome(standing.reached) && row.spentAt === null) {
    row.spentAt = at;

    await emit(tx, {
      name: "workflow.budget.spent",
      data: lineData(input, meter, effective, standing.reached),
      at,
      context: Option.none(),
    });
  }

  return { standing, stopped: row.spentAt !== null };
};

export const meterCommit = async (
  tx: Tx,
  conversationId: ConversationId,
  workflowId: string,
  at: number,
  models: Pick<Models, "getModel">,
  cache: SpendCache
): Promise<Option.Option<Metered>> => {
  const ledger = await tx.doc(WorkflowsDoc, conversationId);
  const approvals = await tx.doc(Approvals, conversationId);
  const row = ledger.items[workflowId];

  if (row === undefined) {
    return Option.none();
  }

  const spends = await readSpends(tx, row, models, cache);

  return Option.some(
    await applyMeter(tx, {
      conversationId,
      row,
      approvals: approvals.items,
      spends,
      at,
    })
  );
};

export const runningChildren = (
  row: Readonly<WorkflowItemState>
): ReadonlyArray<number> =>
  Object.values(row.nodes).flatMap((node) =>
    (node.state === "running" || node.state === "held") &&
    node.conversationId !== null
      ? [node.conversationId]
      : []
  );

const liveNodes = (row: Readonly<WorkflowItemState>) =>
  Object.values(row.nodes).filter(
    (node) =>
      node.state === "running" ||
      node.state === "held" ||
      node.state === "reserved"
  );

const atStoppersLine = (
  row: Readonly<WorkflowItemState> | undefined,
  approvals: Readonly<Record<string, ApprovalRecord>>,
  epoch: Option.Option<number>
): row is Readonly<WorkflowItemState> =>
  row !== undefined &&
  !isWorkflowEnded(row.state) &&
  budgetStopped(row, approvals) &&
  !Option.exists(epoch, (own) => effectiveBudget(row, approvals).epoch > own);

const pause = async (millis: number, signal: AbortSignal): Promise<void> => {
  await sleep(millis, null, { signal }).catch(() => null);
};

const STOP_RETRY_MILLIS = 30_000;

export const BudgetStopper = defineTask<
  { workflowId: string; epoch?: number },
  { phase: "stop" },
  null
>({
  name: STOPPER_TASK,
  version: 1,
  initial: () => ({ phase: "stop" }),
  phases: {
    stop: failsVisibly<
      { workflowId: string; epoch?: number },
      { phase: "stop" },
      null,
      object
    >(async (_tx, failed) => {
      await Promise.resolve();

      return {
        status: "sleeping",
        until: failed.at + STOP_RETRY_MILLIS,
        checkpoint: { phase: "stop" },
      };
    })(async (task, runtime, context) => {
      const { workflowId } = task.input;
      const epoch = Option.fromUndefinedOr(task.input.epoch);

      for (;;) {
        // oxlint-disable-next-line no-await-in-loop
        const ledger = await runtime.snapshot(
          WorkflowsDoc,
          runtime.conversationId,
          context
        );

        // oxlint-disable-next-line no-await-in-loop
        const approvals = await runtime.snapshot(
          Approvals,
          runtime.conversationId,
          context
        );

        const row = ledger?.items[workflowId];

        if (
          !atStoppersLine(row, approvals?.items ?? {}, epoch) ||
          liveNodes(row).length === 0
        ) {
          break;
        }

        for (const child of runningChildren(row)) {
          // oxlint-disable-next-line no-await-in-loop
          const handle = await runtime.conversation(
            conversationOf(child),
            context
          );

          // oxlint-disable-next-line no-await-in-loop
          await handle?.abort(context);
        }

        // oxlint-disable-next-line no-await-in-loop
        await pause(STOP_RECHECK_MILLIS, runtime.signal);
        runtime.signal.throwIfAborted();
      }

      await runtime.commit(async (tx) => {
        const ledger = await tx.doc(WorkflowsDoc, runtime.conversationId);
        const approvals = await tx.doc(Approvals, runtime.conversationId);
        const row = ledger.items[workflowId];

        if (atStoppersLine(row, approvals.items, epoch)) {
          row.outcome = { kind: "partial", reason: "budget_spent" };
        }

        return {
          status: "terminal",
          outcome: { status: "completed", result: null },
        };
      }, context);
    }),
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context
    );
  },
});

const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(2)}`;

const limitText = (
  limit: WorkflowLimit,
  meter: Meter,
  budget: Readonly<BudgetState>
): string => {
  const texts: Record<WorkflowLimit, () => string> = {
    tokens: () =>
      `${meter.tokens.toLocaleString("en-US")} of ${(budget.maxTokens ?? 0).toLocaleString("en-US")} tokens`,
    dollars: () =>
      `${dollars(meter.listMicros)} of ${dollars(budget.maxListMicros ?? 0)} at list price`,
    turns: () =>
      `${String(meter.turns)} of ${String(budget.maxTurns ?? 0)} model turns`,
    minutes: () => `its ${String(budget.maxMinutes ?? 0)} minutes`,
  };

  return texts[limit]();
};

const appendNotice = async (
  tx: Tx,
  conversationId: ConversationId,
  requestId: string,
  data: NoticeEntryData
): Promise<boolean> => {
  const reads = await readNote(tx, conversationId, requestId);

  if (reads.existing !== undefined) {
    return false;
  }

  const draft = { kind: NOTICE_ENTRY_KIND, data: { ...data } };
  const inbox = await tx.doc(InboxDoc, conversationId);

  if (hasQueuedReset(inbox)) {
    await applyNote(tx, conversationId, requestId, reads, draft);

    return true;
  }

  const appended = await tx.appendEntry(conversationId, draft);

  await tx.createSubmission({
    conversationId,
    requestId,
    type: "write",
    status: "done",
    entry: appended.id,
  });

  return true;
};

interface LineEvent {
  readonly workflowId: string;
  readonly conversationId: ConversationId;
  readonly epoch: number;
  readonly limit: Option.Option<WorkflowLimit>;
  readonly meter: Meter;
  readonly budget: BudgetState;
}

const LineEventData = Schema.Struct({
  workflowId: Schema.String,
  conversationId: Schema.Int,
  epoch: Schema.Int,
  limit: Schema.NullOr(
    Schema.Literals(["tokens", "dollars", "turns", "minutes"])
  ),
  spent: Schema.Struct({
    tokens: Schema.Finite,
    listMicros: Schema.Finite,
    unpricedTokens: Schema.Finite,
    turns: Schema.Finite,
  }),
  budget: Budget,
});

const LINE_DECODERS: ReadonlyMap<
  number,
  (data: JsonValue) => Option.Option<typeof LineEventData.Type>
> = new Map([[1, Schema.decodeUnknownOption(LineEventData)]]);

const lineOf = (event: EventRecord): LineEvent => {
  const decode = Option.fromUndefinedOr(LINE_DECODERS.get(event.v));

  const decoded = Option.flatMap(
    Option.filter(decode, () => isEventObject(event.data)),
    (read) => read(event.data)
  );

  return Option.getOrThrowWith(
    Option.map(decoded, (line) => ({
      workflowId: line.workflowId,
      conversationId: conversationOf(line.conversationId),
      epoch: line.epoch,
      limit: Option.fromNullOr(line.limit),
      meter: line.spent,
      budget: budgetJson(line.budget),
    })),
    () =>
      new UnreadableEvent({
        message: Option.isNone(decode)
          ? `Workflow budget event ${String(event.id)} (${event.name}) is at version ${String(event.v)}, which the budget reactor cannot read.`
          : `Workflow budget event ${String(event.id)} (${event.name}) holds data that is not the meter's at version ${String(event.v)}.`,
        eventId: event.id,
        kind: eventKind(event.name),
      })
  );
};

const raiseRecord = (
  line: LineEvent,
  name: string,
  at: number,
  elapsedMillis: number
): ApprovalRecord => {
  const payload: ApprovalPayloadState = {
    type: "budget-raise",
    scope: line.workflowId,
    title: name,
    spent: {
      tokens: Math.round(line.meter.tokens),
      listMicros: Math.round(line.meter.listMicros),
    },
    from: { ...line.budget },
    to: raisedBudget(line.budget, line.meter, elapsedMillis),
  };

  return {
    id: workflowRaiseIdOf(line.workflowId, line.epoch),
    toolTaskId: 0,
    tool: RAISE_TOOL,
    kind: "tool-call",
    summary: `Raise the budget of workflow ${name}?`,
    status: "pending",
    askedAt: at,
    expiresAt: at + RAISE_TTL_MILLIS,
    answeredAt: null,
    run: null,
    executorRequestId: null,
    ...UNDECIDED,
    payload,
  };
};

export interface WorkflowBudgetPush {
  readonly threadId: string;
  readonly workflowId: string;
  readonly text: string;
}

export type BudgetPushSink = (push: WorkflowBudgetPush) => Promise<void>;

export const NO_BUDGET_PUSH: BudgetPushSink = async () => {
  await Promise.resolve();
};

export const budgetPushTask = (send: BudgetPushSink) =>
  defineTask<{ workflowId: string; text: string }, { phase: "push" }, null>({
    name: PUSH_TASK,
    version: 1,
    initial: () => ({ phase: "push" }),
    phases: {
      push: async (task, runtime, context) => {
        const meta = await runtime.snapshot(
          ThreadMeta,
          runtime.conversationId,
          context
        );

        await runtime.commit(
          () => ({
            status: "terminal",
            outcome: { status: "completed", result: null },
          }),
          context
        );

        await send({
          threadId: meta?.threadId ?? "",
          workflowId: task.input.workflowId,
          text: task.input.text,
        }).catch(() => null);
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context
      );
    },
  });

const SoftPushTask = budgetPushTask(NO_BUDGET_PUSH);

const onSoft = async (tx: Tx, line: LineEvent, _at: number): Promise<void> => {
  const ledger = await tx.doc(WorkflowsDoc, line.conversationId);
  const row = ledger.items[line.workflowId];
  const name = row?.name ?? line.workflowId;
  const limit = Option.getOrElse(line.limit, (): WorkflowLimit => "tokens");
  const text = `Workflow ${name} has used ${limitText(limit, line.meter, line.budget)}.`;

  const wrote = await appendNotice(
    tx,
    line.conversationId,
    noticeIdOf(line.workflowId, "soft", line.epoch),
    { reason: "budget_warning", text }
  );

  if (wrote) {
    await tx.createTask(
      SoftPushTask,
      { workflowId: line.workflowId, text },
      {
        ownership: { kind: "conversation" },
        conversationId: line.conversationId,
        background: true,
      }
    );
  }
};

const onSpent = async (tx: Tx, line: LineEvent, at: number): Promise<void> => {
  const ledger = await tx.doc(WorkflowsDoc, line.conversationId);
  const approvals = await tx.doc(Approvals, line.conversationId);
  const row = ledger.items[line.workflowId];

  if (row === undefined) {
    return;
  }

  const limit = Option.getOrElse(line.limit, (): WorkflowLimit => "tokens");
  const raiseId = workflowRaiseIdOf(line.workflowId, line.epoch);
  const elapsed = Math.max(0, at - (row.startedAt ?? at));

  await appendNotice(
    tx,
    line.conversationId,
    noticeIdOf(line.workflowId, "spent", line.epoch),
    {
      reason: "budget_stopped",
      text: `Workflow ${row.name} stopped at ${limitText(limit, line.meter, line.budget)}. Its running nodes were stopped; raise the budget to let it start more.`,
    }
  );

  if (!isWorkflowEnded(row.state) && approvals.items[raiseId] === undefined) {
    approvals.items[raiseId] = raiseRecord(line, row.name, at, elapsed);
  }

  await tx.createTask(
    BudgetStopper,
    { workflowId: line.workflowId, epoch: line.epoch },
    {
      ownership: { kind: "conversation" },
      conversationId: line.conversationId,
      background: true,
    }
  );
};

export const workflowBudgetReactor: Reactor = reactor(
  BUDGET_REACTOR,
  { events: ["workflow.budget.soft", "workflow.budget.spent"], from: "now" },
  async (tx, event) => {
    const line = lineOf(event);

    const handle = event.name === "workflow.budget.spent" ? onSpent : onSoft;

    await handle(tx, line, event.at);
  }
);

export const cancelPendingRaises = (
  approvals: Record<string, ApprovalRecord>,
  workflowId: string,
  at: number
): void => {
  for (const raise of raisesOf(approvals, workflowId)) {
    const record = approvals[raise.record.id];

    if (record !== undefined) {
      cancelRecord(
        record,
        at,
        "run-stopped",
        Option.some("The workflow ended before the raise was answered.")
      );
    }
  }
};
