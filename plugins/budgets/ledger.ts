import type { Context, RequestId } from "@earendil-works/pi-roam/v1";
import { obj } from "@earendil-works/pi-roam/v1";
import { defineDoc, defineSignal } from "@earendil-works/pi-roam/v1/worker";
import type { TaskId, Tx, UsageState } from "@earendil-works/pi-roam/v1/worker";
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
  round: number;
  waiting: Array<number>;
  stopped: boolean;
  applied: Array<string>;
};

const APPLIED_KEPT = 200;

const LineMoved = defineSignal({
  name: budgetsPlugin.id("line-moved"),
  version: 1,
  schema: obj({}),
});

const lineKey = (round: number): string => `line:${round}`;

export const roundEnds = (round: number) => LineMoved.key(lineKey(round));

const LedgerDoc = defineDoc<Ledger>({
  kind: budgetsPlugin.id("ledger"),
  version: 2,
  scope: "session",
  initial: () => ({
    under: "",
    line: { dollars: null, tokens: null },
    asker: null,
    round: 0,
    waiting: [],
    stopped: false,
    applied: [],
  }),
  migrate: (old) => ({ ...(old as Omit<Ledger, "round">), round: 0 }),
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
  readonly round: number;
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
      round: ledger.round,
      applied: [...ledger.applied],
    };
  }, context);

export type Turn = "asks" | "waits" | "moved";

const isOver = async (
  durable: Durable,
  task: number,
  context: Context
): Promise<boolean> => {
  const record = await durable.getTask(task as TaskId, context);

  return record === undefined || record.state.status === "terminal";
};

const askerOf = async (
  durable: Durable,
  context: Context
): Promise<number | null> =>
  await durable.commit(async (tx) => (await tx.doc(LedgerDoc)).asker, context);

const endRound = async (tx: Tx, ledger: Ledger): Promise<void> => {
  const { round } = ledger;
  const tasks = [...ledger.waiting] as Array<TaskId>;
  ledger.round = round + 1;
  ledger.waiting = [];

  await Promise.all(
    tasks.map(async (task) => tx.signal(task, LineMoved, lineKey(round), {}))
  );
};

export const takeAsking = async (
  durable: Durable,
  { task, round }: { readonly task: TaskId; readonly round: number },
  context: Context
): Promise<Turn> => {
  const asker = await askerOf(durable, context);

  const isFree = asker === null || (await isOver(durable, asker, context));

  return await durable.commit(async (tx) => {
    const ledger = await tx.doc(LedgerDoc);

    if (ledger.round !== round || ledger.asker !== asker) {
      return "moved";
    }

    if (isFree) {
      ledger.asker = task;
    }

    if (ledger.asker === task) {
      return "asks";
    }

    if (!ledger.waiting.includes(task)) {
      ledger.waiting.push(task);
    }

    return "waits";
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
): Promise<void> => {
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

    await endRound(tx, ledger);
  }, context);
};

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

export const giveUpAsking = async (
  durable: Durable,
  task: TaskId,
  context: Context
): Promise<void> => {
  await durable.commit(async (tx) => {
    const ledger = await tx.doc(LedgerDoc);

    if (ledger.asker === task) {
      ledger.asker = null;
      await endRound(tx, ledger);
    }
  }, context);
};

export const dropLostAsker = async (
  durable: Durable,
  context: Context
): Promise<void> => {
  const asker = await askerOf(durable, context);

  if (asker !== null && (await isOver(durable, asker, context))) {
    await giveUpAsking(durable, asker as TaskId, context);
  }
};
