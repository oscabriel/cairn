import type { ThreadId } from "@cairn/domain/Ids";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Exit, Layer, Option, Ref, Scope } from "effect";

import { PiHarness, runIdOfTask } from "../src/pi/PiHarness.ts";
import { RunLedger } from "../src/pi/RunLedger.ts";
import { RunRecorder } from "../src/pi/RunRecorder.ts";
import type { RunRecord, RunRecording } from "../src/pi/RunRecorder.ts";
import { RunSettler } from "../src/pi/RunSettler.ts";
import {
  runTurn,
  settle,
  specOf,
  startKit,
  textTurn,
  thread,
} from "./PiTestKit.ts";
import type { Kit } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const SETTLER_LIMIT = testLimit(30_000);

const makeRecords = Effect.gen(function* () {
  const taken = yield* Ref.make<ReadonlyMap<string, RunRecord>>(new Map());
  const answer = yield* Ref.make<RunRecording>("recorded");
  const asked = yield* Ref.make(0);

  return {
    answer,
    asked,
    lines: Effect.map(Ref.get(taken), (records) =>
      [...records.values()].map(({ threadId, report }) =>
        report._tag === "Settled"
          ? `${threadId} ${report.outcome}`
          : `${threadId} ${report._tag}`
      )
    ),
    layer: Layer.succeed(
      RunRecorder,
      RunRecorder.of({
        record: Effect.fnUntraced(function* (run) {
          const now = yield* Ref.get(answer);

          yield* Ref.update(asked, (count) => count + 1);

          if (now === "recorded") {
            yield* Ref.update(taken, (records) =>
              records.has(run.commandId)
                ? records
                : new Map([...records, [run.commandId, run] as const])
            );
          }

          return now;
        }),
      })
    ),
  };
});

type Records = Effect.Success<typeof makeRecords>;

const openSettler = Effect.fnUntraced(function* (kit: Kit, records: Records) {
  const { pi } = yield* kit.current;
  const scope = yield* Scope.make();
  const services = yield* Layer.buildWithScope(
    RunSettler.layerNoDeps.pipe(
      Layer.provideMerge(RunLedger.layerNoDeps),
      Layer.provide(records.layer),
      Layer.provide(Layer.succeed(PiHarness, pi))
    ),
    scope
  );

  return {
    settler: Context.get(services, RunSettler),
    ledger: Context.get(services, RunLedger),
    close: Scope.close(scope, Exit.void),
  };
});

const openThread = Effect.fnUntraced(function* (kit: Kit, threadId: ThreadId) {
  const { pi } = yield* kit.current;

  yield* pi.createConversation(specOf(threadId, kit.dir));
});

const turn = Effect.fnUntraced(function* (
  kit: Kit,
  threadId: ThreadId,
  requestId: string
) {
  const { pi } = yield* kit.current;

  kit.faux.setResponses([textTurn("Done.")]);
  yield* runTurn(pi, threadId, requestId, "Go on.");
});

const linesOnce = (records: Records, count: number) =>
  settle(records.lines, (lines) => lines.length >= count);

describe("the run settler", () => {
  it.live(
    "records a run that started and ended while nothing listened",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const records = yield* makeRecords;
        const threadId = thread("t-missed");

        yield* openThread(kit, threadId);
        yield* (yield* openSettler(kit, records)).close;
        yield* turn(kit, threadId, "missed");
        yield* kit.crashAndReopen;

        const before = yield* records.lines;
        const reopened = yield* openSettler(kit, records);
        const after = yield* linesOnce(records, 2);

        yield* reopened.close;

        expect({ before, after }).toStrictEqual({
          before: [],
          after: ["t-missed Started", "t-missed completed"],
        });
      }).pipe(Effect.scoped),
    SETTLER_LIMIT
  );

  it.live(
    "holds a thread's later runs behind one that was not taken, and lets other threads pass",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const records = yield* makeRecords;
        const first = thread("t-first");
        const second = thread("t-second");
        const { settler, ledger, close } = yield* openSettler(kit, records);

        yield* openThread(kit, first);
        yield* openThread(kit, second);
        yield* Ref.set(records.answer, "failed");
        yield* turn(kit, first, "one");
        yield* turn(kit, first, "two");
        yield* turn(kit, second, "three");

        const askedBefore = yield* Ref.get(records.asked);
        const behind = yield* settler.catchUp;
        const asked = (yield* Ref.get(records.asked)) - askedBefore;
        const open = (yield* ledger.unsettled).length;

        yield* Ref.set(records.answer, "recorded");
        const caughtUp = yield* settler.catchUp;
        const lines = yield* records.lines;
        const left = (yield* ledger.unsettled).length;

        yield* close;

        expect({
          behind,
          asked,
          open,
          caughtUp,
          left,
          lines,
        }).toStrictEqual({
          behind: "behind",
          asked: 2,
          open: 3,
          caughtUp: "done",
          left: 0,
          lines: [
            "t-first Started",
            "t-first completed",
            "t-first Started",
            "t-first completed",
            "t-second Started",
            "t-second completed",
          ],
        });
      }).pipe(Effect.scoped),
    SETTLER_LIMIT
  );

  it.live(
    "leaves alone the runs that ended before the ledger was first opened, and can still repair one by name",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const records = yield* makeRecords;
        const threadId = thread("t-before");

        yield* openThread(kit, threadId);
        yield* turn(kit, threadId, "before");

        const { settler, ledger, close } = yield* openSettler(kit, records);
        const progress = yield* settler.catchUp;
        const untouched = yield* records.lines;
        const { pi } = yield* kit.current;
        const { harness } = pi;
        const tasks = yield* Effect.promise(
          async () =>
            await harness.commit(async (tx) => {
              const page = await tx.scanTasks({ kind: "pi.generation" }, 5);

              return page.items.map((task) => Number(task.id));
            }, BACKGROUND_CONTEXT)
        );
        const repaired = yield* Effect.forEach(tasks, (id) =>
          settler.repair(threadId, runIdOfTask(id))
        );
        const lines = yield* records.lines;

        yield* close;

        expect({
          progress,
          untouched,
          repaired,
          lines,
          open: (yield* ledger.unsettled).length,
        }).toStrictEqual({
          progress: "done",
          untouched: [],
          repaired: ["settled"],
          lines: ["t-before completed"],
          open: 0,
        });
      }).pipe(Effect.scoped),
    SETTLER_LIMIT
  );

  it.live(
    "stops asking about a thread the domain does not hold",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const records = yield* makeRecords;
        const threadId = thread("t-gone");
        const { settler, ledger, close } = yield* openSettler(kit, records);

        yield* openThread(kit, threadId);
        yield* Ref.set(records.answer, "no_thread");
        yield* turn(kit, threadId, "gone");

        const progress = yield* settler.catchUp;
        const open = (yield* ledger.unsettled).length;

        yield* close;

        expect({ progress, open }).toStrictEqual({ progress: "done", open: 0 });
      }).pipe(Effect.scoped),
    SETTLER_LIMIT
  );

  it.live(
    "calls a run lost only when pi-durable has no record of it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const records = yield* makeRecords;
        const threadId = thread("t-lost");

        yield* openThread(kit, threadId);

        const { settler, ledger, close } = yield* openSettler(kit, records);
        const repair = yield* settler.repair(threadId, runIdOfTask(9999));
        const lines = yield* records.lines;
        const found = yield* ledger.find(runIdOfTask(9999));

        yield* close;

        expect({ repair, lines, found }).toStrictEqual({
          repair: "settled",
          lines: ["t-lost failed"],
          found: Option.none(),
        });
      }).pipe(Effect.scoped),
    SETTLER_LIMIT
  );
});
