import type { RunId, ThreadId } from "@cairn/domain/Ids";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc } from "@earendil-works/pi-durable";
import type {
  CommitChange,
  Cursor,
  JsonObject,
  TaskRecord,
  Tx,
} from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Option } from "effect";

import { durable } from "./Durable.ts";
import type { PiDurableError } from "./Durable.ts";
import { PiHarness, taskIdOfRun } from "./PiHarness.ts";
import { piConversationId, piTaskId } from "./PiIds.ts";
import { readThreadBinding } from "./ThreadDoc.ts";

export type RunLedgerState = JsonObject & {
  through: number;
  open: Array<number>;
};

export const RunLedgerDoc = defineDoc<RunLedgerState>({
  kind: "cairn.run-ledger",
  version: 1,
  scope: "session",
  initial: () => ({ through: 0, open: [] }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
});

type StoredTask = TaskRecord<JsonValue, JsonValue, JsonValue>;

export interface RunTask {
  readonly id: number;
  readonly conversationId: number;
  readonly status: StoredTask["state"]["status"];
  readonly startedAt: Option.Option<number>;
  readonly endedAt: Option.Option<number>;
  readonly outcome: Option.Option<{
    readonly status: string;
    readonly message: Option.Option<string>;
  }>;
}

const GENERATION_TASK = "pi.generation";

const SCAN_PAGE = 16;

export const isEnded = (task: RunTask): boolean => task.status === "terminal";

const runTaskOf = (record: StoredTask): Option.Option<RunTask> => {
  if (record.kind !== GENERATION_TASK) {
    return Option.none();
  }

  const { outcome } = record.state;

  return Option.some({
    id: Number(record.id),
    conversationId: Number(record.conversationId),
    status: record.state.status,
    startedAt: Option.fromUndefinedOr(record.startedAt),
    endedAt: Option.fromUndefinedOr(record.endedAt),
    outcome: Option.map(Option.fromUndefinedOr(outcome), (found) => ({
      status: found.status,
      message:
        "error" in found
          ? Option.fromUndefinedOr(found.error?.message)
          : Option.none<string>(),
    })),
  });
};

export const runTaskOfChange = (change: CommitChange): Option.Option<RunTask> =>
  change.type === "task" ? runTaskOf(change.value) : Option.none();

const runsAfter = async (
  tx: Tx,
  through: number,
  cursor?: Cursor
): Promise<ReadonlyArray<RunTask>> => {
  const page = await tx.scanTasks(
    { kind: GENERATION_TASK, order: "descending" },
    SCAN_PAGE,
    cursor
  );
  const found = page.items
    .flatMap((record) => Option.toArray(runTaskOf(record)))
    .filter((task) => task.id > through);

  return page.next === undefined || found.length < page.items.length
    ? found
    : [...found, ...(await runsAfter(tx, through, page.next))];
};

const runsAt = async (
  tx: Tx,
  ids: ReadonlyArray<number>
): Promise<ReadonlyArray<RunTask>> => {
  const records = await Promise.all(
    ids
      .flatMap((id) => Option.toArray(piTaskId(id)))
      .map(async (taskId) => await tx.task(taskId))
  );

  return records.flatMap((record) =>
    record === undefined ? [] : Option.toArray(runTaskOf(record))
  );
};

const inOrder = (runs: ReadonlyArray<RunTask>): ReadonlyArray<RunTask> =>
  runs.toSorted((left, right) => left.id - right.id);

const sameIds = (
  left: ReadonlyArray<number>,
  right: ReadonlyArray<number>
): boolean =>
  left.length === right.length && left.every((id, at) => id === right[at]);

const readAll = (
  ledger: RunLedgerState,
  runs: ReadonlyArray<RunTask>,
  isSettled: (run: RunTask) => boolean
): void => {
  const open = inOrder(runs)
    .filter((run) => !isSettled(run))
    .map((run) => run.id);
  const through = Math.max(ledger.through, ...runs.map((run) => run.id));

  if (through !== ledger.through) {
    ledger.through = through;
  }

  if (!sameIds(open, ledger.open)) {
    ledger.open = open;
  }
};

export class RunLedger extends Context.Service<
  RunLedger,
  {
    readonly unsettled: Effect.Effect<ReadonlyArray<RunTask>, PiDurableError>;
    settle(
      read: ReadonlyArray<RunTask>,
      settled: ReadonlySet<number>
    ): Effect.Effect<void, PiDurableError>;
    find(runId: RunId): Effect.Effect<Option.Option<RunTask>, PiDurableError>;
    threadOf(
      conversationId: number
    ): Effect.Effect<Option.Option<ThreadId>, PiDurableError>;
  }
>()("cairn/harness/pi/RunLedger") {
  static readonly layerNoDeps = Layer.effect(
    RunLedger,
    Effect.gen(function* () {
      const { harness } = yield* PiHarness;

      yield* durable("open-run-ledger", async (context) => {
        if ((await harness.snapshot(RunLedgerDoc, context)) !== undefined) {
          return;
        }

        await harness.commit(async (tx) => {
          const runs = await runsAfter(tx, 0);

          readAll(await tx.doc(RunLedgerDoc), runs, isEnded);
        }, context);
      });

      const unsettled = durable(
        "read-run-ledger",
        async (context) =>
          await harness.commit(async (tx) => {
            const { through, open } = await tx.doc(RunLedgerDoc);

            return inOrder([
              ...(await runsAt(tx, [...open])),
              ...(await runsAfter(tx, through)),
            ]);
          }, context)
      );

      const settle = Effect.fn("RunLedger.settle")(function* (
        read: ReadonlyArray<RunTask>,
        settled: ReadonlySet<number>
      ) {
        yield* durable("write-run-ledger", async (context) => {
          await harness.commit(async (tx) => {
            readAll(await tx.doc(RunLedgerDoc), read, (run) =>
              settled.has(run.id)
            );
          }, context);
        });
      });

      const find = Effect.fn("RunLedger.find")(function* (runId: RunId) {
        const taskId = taskIdOfRun(runId);

        if (Option.isNone(taskId)) {
          return Option.none();
        }

        const found = yield* durable(
          "find-run",
          async (context) =>
            await harness.commit(
              async (tx) => await runsAt(tx, [Number(taskId.value)]),
              context
            )
        );

        return Option.fromUndefinedOr(found[0]);
      });

      const threadOf = Effect.fn("RunLedger.threadOf")(function* (
        conversationId: number
      ) {
        const id = piConversationId(conversationId);

        if (Option.isNone(id)) {
          return Option.none();
        }

        const binding = yield* durable(
          "read-thread",
          async (context) => await readThreadBinding(harness, id.value, context)
        );

        return binding.threadId;
      });

      return RunLedger.of({ unsettled, settle, find, threadOf });
    })
  );
}
