import type { Context, RequestId } from "@earendil-works/pi-roam/v1";
import { defineDoc } from "@earendil-works/pi-roam/v1/worker";
import type { TaskId, UsageState } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";

import type { Limits, Spent } from "./line.ts";
import { budgetsPlugin } from "./plugin.ts";

export type Durable = OpenHarness["durable"];

export interface Standing {
  readonly thing: string;
  readonly limits: Limits;
}

type Line = {
  dollars: number | null;
  tokens: number | null;
};

type Ledger = {
  under: string;
  line: Line;
  asker: number | null;
  waiting: Array<number>;
  stopped: boolean;
  applied: Array<string>;
};

const APPLIED_KEPT = 200;

const LedgerDoc = defineDoc<Ledger>({
  kind: budgetsPlugin.id("ledger"),
  version: 1,
  scope: "session",
  initial: () => ({
    under: "",
    line: { dollars: null, tokens: null },
    asker: null,
    waiting: [],
    stopped: false,
    applied: [],
  }),
  checkpointWhen: () => true,
});

export const underOf = ({ thing, limits }: Standing): string =>
  `${thing}:${limits.dollars}:${limits.tokens}`;

export const spentOf = (usage: UsageState): Spent => {
  let dollars = 0;
  let tokens = 0;

  for (const bucket of [usage.models, usage.tools]) {
    for (const each of Object.values(bucket)) {
      dollars += each.cost.total;
      tokens += each.totalTokens;
    }
  }

  return { dollars, tokens };
};

export interface Position {
  readonly line: Limits;
  readonly stopped: boolean;
  readonly applied: ReadonlyArray<string>;
}

export type Outcome =
  | { readonly kind: "line"; readonly line: Limits }
  | { readonly kind: "stopped" }
  | { readonly kind: "dropped" };

export const positionOf = async (
  durable: Durable,
  standing: Standing,
  context: Context
): Promise<Position> =>
  await durable.commit(async (tx) => {
    const ledger = await tx.doc(LedgerDoc);
    const under = underOf(standing);

    if (ledger.under !== under) {
      ledger.under = under;
      ledger.line = { ...standing.limits };
      ledger.stopped = false;
    }

    return {
      line: { ...ledger.line },
      stopped: ledger.stopped,
      applied: [...ledger.applied],
    };
  }, context);

export const takeAsking = async (
  durable: Durable,
  task: TaskId,
  context: Context
): Promise<boolean> => {
  const { asker } = await durable.commit(async (tx) => {
    const ledger = await tx.doc(LedgerDoc);

    return { asker: ledger.asker };
  }, context);

  const record =
    asker === null
      ? undefined
      : await durable.getTask(asker as TaskId, context);

  const alive = record !== undefined && record.state.status !== "terminal";

  return await durable.commit(async (tx) => {
    const ledger = await tx.doc(LedgerDoc);

    if (ledger.asker === asker && !alive) {
      ledger.asker = task;
    }

    const mine = ledger.asker === task;

    if (!mine && !ledger.waiting.includes(task)) {
      ledger.waiting.push(task);
    }

    return mine;
  }, context);
};

export const settleAsking = async (
  durable: Durable,
  settled: {
    readonly task: TaskId;
    readonly request: RequestId | undefined;
    readonly to: Outcome;
  },
  context: Context
): Promise<ReadonlyArray<TaskId>> =>
  await durable.commit(async (tx) => {
    const ledger = await tx.doc(LedgerDoc);

    const { request, to } = settled;

    if (to.kind === "stopped") {
      ledger.stopped = true;
    } else if (to.kind === "line") {
      ledger.line = { ...to.line };
    }

    if (request !== undefined && !ledger.applied.includes(request)) {
      ledger.applied = [...ledger.applied, request].slice(-APPLIED_KEPT);
    }

    if (ledger.asker === settled.task) {
      ledger.asker = null;
    }

    const waiting = [...ledger.waiting] as Array<TaskId>;
    ledger.waiting = [];

    return waiting;
  }, context);

export const releaseStop = async (
  durable: Durable,
  context: Context
): Promise<void> => {
  await durable.commit(async (tx) => {
    const ledger = await tx.doc(LedgerDoc);

    if (ledger.stopped) {
      ledger.stopped = false;
    }
  }, context);
};

export const orphanedWaiters = async (
  durable: Durable,
  context: Context
): Promise<ReadonlyArray<TaskId>> => {
  const { asker, waiting } = await durable.commit(async (tx) => {
    const ledger = await tx.doc(LedgerDoc);

    return {
      asker: ledger.asker,
      waiting: [...ledger.waiting] as Array<TaskId>,
    };
  }, context);

  if (asker === null || waiting.length === 0) {
    return [];
  }

  const record = await durable.getTask(asker as TaskId, context);

  return record === undefined || record.state.status === "terminal"
    ? waiting
    : [];
};
