import type { ThreadId } from "@cairn/domain/Ids";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import { ShellSidebarView } from "@cairn/domain/views/ShellSidebarView";
import { isHandRun } from "@cairn/harness/hands/HandRun";
import { ExecutorMcp } from "@cairn/harness/mcp/ExecutorMcp";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { RunLedger, runTaskOfChange } from "@cairn/harness/pi/RunLedger";
import { RunSettler } from "@cairn/harness/pi/RunSettler";
import { Context, Effect, Layer, Option, Result, Stream } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { superviseForever } from "../ops/Supervise.ts";
import { WorkspaceAdmin } from "../ports/WorkspacePortLive.ts";
import { BridgeSessions, providerSessionOf } from "./BridgeSessions.ts";
import { RunRecorderLive } from "./RunRecorderLive.ts";

type PiService = PiHarness["Service"];

type Publication = Stream.Success<Effect.Success<PiService["commits"]>>;

export interface ReconcileReport {
  readonly settled: ReadonlyArray<ThreadId>;
  readonly resumed: ReadonlyArray<ThreadId>;
  readonly guardPreserved: number;
  readonly guardEnded: number;
  readonly scratchRemoved: number;
}

export class CommitFeed extends Context.Service<
  CommitFeed,
  {
    readonly bootReconcile: Effect.Effect<ReconcileReport>;
  }
>()("cairn/server/rim/CommitFeed") {
  static readonly layerNoDeps = Layer.effect(
    CommitFeed,
    Effect.gen(function* () {
      const pi = yield* PiHarness;
      const access = yield* DomainAccess;
      const bridgeSessions = yield* BridgeSessions;
      const executor = yield* ExecutorMcp;
      const workspaces = yield* WorkspaceAdmin;
      const ledger = yield* RunLedger;
      const settler = yield* RunSettler;

      const readSidebarThreads = access
        .run(
          Effect.gen(function* () {
            const view = yield* ShellSidebarView;

            return yield* view.get(BRAIN_KEY);
          })
        )
        .pipe(
          Effect.map(
            Option.match({
              onNone: () => [],
              onSome: (sidebar) => sidebar.threads,
            })
          ),
          Effect.option
        );

      const noteSession = (session: {
        readonly conversationId: number;
        readonly sessionId: string;
      }) =>
        Effect.flatMap(ledger.threadOf(session.conversationId), (threadId) =>
          Option.match(threadId, {
            onNone: () => Effect.void,
            onSome: (id) => bridgeSessions.note(id, session.sessionId),
          })
        );

      const handle = Effect.fnUntraced(function* (publication: Publication) {
        const runs = publication.changes.flatMap((change) =>
          Option.toArray(runTaskOfChange(change))
        );

        if (runs.length > 0) {
          yield* settler.observe(runs);
        }

        yield* Effect.forEach(
          publication.changes.flatMap((change) =>
            Option.toArray(providerSessionOf(change))
          ),
          noteSession,
          { discard: true }
        );
      });

      yield* superviseForever(
        "the commit feed",
        Effect.scoped(
          Effect.gen(function* () {
            const commits = yield* pi.commits;

            yield* settler.observe([]);
            yield* Stream.runForEach(commits, handle);
          })
        )
      ).pipe(Effect.forkScoped);

      const bootReconcile = Effect.gen(function* () {
        const { guard } = pi;
        const caughtUp = yield* settler.catchUp.pipe(
          Effect.tapError((error) =>
            Effect.logWarning(
              "the runs that ended while the brain was down could not be read at boot; the settler tries again",
              error
            )
          ),
          Effect.result
        );
        const read = yield* readSidebarThreads;
        const known = Option.getOrElse(read, () => []);
        const working = known.flatMap((thread) =>
          thread.run.activity === "working"
            ? Option.toArray(thread.run.runId)
                .filter((runId) => !isHandRun(runId))
                .map((runId) => ({ threadId: thread.threadId, runId }))
            : []
        );
        const repairs = yield* Effect.forEach(
          Result.isSuccess(caughtUp) ? working : [],
          ({ threadId, runId }) =>
            settler
              .repair(threadId, runId)
              .pipe(Effect.map((repair) => ({ threadId, repair })))
        ).pipe(
          Effect.catchTag("PiDurableError", (error) =>
            Effect.logWarning(
              "the runs left working at boot could not be checked",
              error
            ).pipe(Effect.as([]))
          )
        );
        const sweep = yield* executor.bootSweep([]);
        const scratchRemoved = yield* Option.match(read, {
          onNone: () =>
            Effect.logWarning(
              "the sidebar could not be read at boot; orphaned scratch folders stay until the next boot"
            ).pipe(Effect.as(0)),
          onSome: (threadsKnown) =>
            Effect.map(
              workspaces.repairOrphanedScratch(
                threadsKnown.map((thread) => thread.threadId)
              ),
              (scratch) => scratch.removed.length
            ),
        });
        const report: ReconcileReport = {
          settled: repairs
            .filter((item) => item.repair === "settled")
            .map((item) => item.threadId),
          resumed: repairs
            .filter((item) => item.repair === "live")
            .map((item) => item.threadId),
          guardPreserved: guard.preserved.length,
          guardEnded: guard.ended.length,
          scratchRemoved,
        };

        yield* Effect.logInfo("boot reconcile finished").pipe(
          Effect.annotateLogs({
            event: "boot_reconcile",
            settled: report.settled.length,
            resumed: report.resumed.length,
            guardPreserved: report.guardPreserved,
            guardEnded: report.guardEnded,
            executorSwept: sweep.found,
            scratchRemoved: report.scratchRemoved,
          })
        );

        return report;
      });

      return CommitFeed.of({ bootReconcile });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(RunSettler.layerNoDeps.pipe(Layer.provide(RunRecorderLive))),
    Layer.provide(RunLedger.layerNoDeps)
  );
}
