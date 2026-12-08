import { once } from "node:events";
import { appendFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";

import type { ConversationId } from "@earendil-works/pi-durable";
import { NodeRuntime } from "@effect/platform-node";
import {
  Cause,
  Config,
  Context,
  Deferred,
  Effect,
  Layer,
  Match,
  Option,
} from "effect";

import * as DomainSqlite from "../../src/DomainSqlite.ts";
import {
  BOUNDARY_LOG,
  CRASH_AT_VARIABLE,
  DATA_DIR_VARIABLE,
  decodeEnvelope,
  encodeLine,
  PAUSE_AT_VARIABLE,
  PORT_VARIABLE,
} from "./KillGateProtocol.ts";
import type { PiTask, WorkerLine, WorkerRequest } from "./KillGateProtocol.ts";
import { DeviceGrants, SpikeServerUrl } from "./SpikeAuth.ts";
import { PWA_ORIGIN } from "./SpikeClient.ts";
import {
  Approval,
  ApprovalId,
  StartSubagent,
  SubagentSettled,
  Thread,
} from "./SpikeModel.ts";
import {
  commandScript,
  CrashPoint,
  piContext,
  piTaskId,
  SPIKE_MODEL,
  SpikeBoundary,
  SpikePiHarness,
  threadIdOf,
} from "./SpikePiHarness.ts";
import { spikeWorld } from "./SpikeWorld.ts";

const emit = (line: WorkerLine) =>
  Effect.sync(() => {
    process.stdout.write(encodeLine(line));
  });

class PauseGate extends Context.Service<
  PauseGate,
  Deferred.Deferred<boolean>
>()("cairn/domain-sqlite/kill-gate/PauseGate") {}

interface Stops {
  readonly crashAt: Option.Option<CrashPoint>;
  readonly pauseAt: Option.Option<CrashPoint>;
  readonly resumed: Deferred.Deferred<boolean>;
}

const boundaryAt = (dataDir: string, stops: Stops) =>
  SpikeBoundary.of({
    reach: async (point) => {
      appendFileSync(path.join(dataDir, BOUNDARY_LOG), `${point}\n`);

      if (Option.contains(stops.crashAt, point)) {
        process.stdout.write(encodeLine({ _tag: "Boundary", point }));
        await Effect.runPromise(Effect.never);
      }

      if (
        Option.contains(stops.pauseAt, point) &&
        !Deferred.isDoneUnsafe(stops.resumed)
      ) {
        process.stdout.write(encodeLine({ _tag: "Boundary", point }));
        await Effect.runPromise(Deferred.await(stops.resumed));
      }
    },
  });

interface PiRecord {
  readonly id: number;
  readonly kind: string;
  readonly restarts?: number;
  readonly conversationId: ConversationId;
  readonly state: {
    readonly status: string;
    readonly outcome?: { readonly status: string };
  };
}

const summarize = (record: PiRecord): PiTask => ({
  id: record.id,
  kind: record.kind,
  status: record.state.status,
  restarts: record.restarts ?? 0,
  conversationId: String(record.conversationId),
  ...(record.state.outcome === undefined
    ? {}
    : { outcome: record.state.outcome.status }),
});

const pi = <A>(run: () => Promise<A>) => Effect.promise(run);

const handle = (request: WorkerRequest) =>
  Match.valueTags(request, {
    Converse: ({ command }) =>
      Effect.gen(function* () {
        const { harness } = yield* SpikePiHarness;
        const conversation = yield* pi(
          async () =>
            await harness.createConversation(
              {
                ownership: { kind: "ownerless" },
                agent: { model: SPIKE_MODEL },
              },
              piContext
            )
        );

        yield* pi(
          async () =>
            await conversation.submit(
              { type: "input", content: command, requestId: "turn" },
              piContext
            )
        );

        return {
          conversationId: String(conversation.id),
          threadId: threadIdOf(conversation.id),
        };
      }),
    Tasks: () =>
      Effect.gen(function* () {
        const { harness } = yield* SpikePiHarness;
        const inspection = yield* pi(
          async () => await harness.inspect(piContext)
        );

        return inspection.tasks.map((task) => summarize(task.record));
      }),
    Task: ({ taskId }) =>
      Effect.gen(function* () {
        const { harness } = yield* SpikePiHarness;
        const record = yield* pi(
          async () => await harness.getTask(piTaskId(taskId), piContext)
        );

        return record === undefined ? null : summarize(record);
      }),
    Abort: ({ taskId }) =>
      Effect.gen(function* () {
        const { harness } = yield* SpikePiHarness;

        return yield* pi(
          async () => await harness.abortTask(piTaskId(taskId), piContext)
        );
      }),
    ApprovalOf: ({ approvalId }) =>
      Effect.gen(function* () {
        const approvals = yield* Approval;
        const approval = yield* approvals.get(ApprovalId.make(approvalId));

        return approval._tag === "Requested"
          ? { requested: true, state: approval.state }
          : { requested: false };
      }),
    ThreadOf: ({ threadId }) =>
      Effect.gen(function* () {
        const threads = yield* Thread;
        const thread = yield* threads.get(threadId);

        return { allow: thread.permissions.allow, activity: thread.activity };
      }),
    StartSubagent: ({ key, threadId, task }) =>
      Effect.gen(function* () {
        const subagents = yield* StartSubagent;

        yield* subagents.start(key, { threadId, task });

        return null;
      }),
    SubagentStatus: ({ key }) =>
      Effect.gen(function* () {
        const subagents = yield* StartSubagent;
        const status = yield* subagents.get(key).status;

        return status._tag;
      }),
    SignalSubagent: ({ key, outcome }) =>
      Effect.gen(function* () {
        const subagents = yield* StartSubagent;

        yield* subagents.get(key).signal(SubagentSettled, outcome);

        return null;
      }),
    SubagentResult: ({ key }) =>
      Effect.gen(function* () {
        const subagents = yield* StartSubagent;

        return yield* subagents.get(key).result;
      }),
    Resume: () =>
      Effect.gen(function* () {
        const gate = yield* PauseGate;

        return yield* Deferred.succeed(gate, true);
      }),
    Revoke: ({ deviceId }) =>
      Effect.gen(function* () {
        const grants = yield* DeviceGrants;

        return yield* grants.revoke(deviceId);
      }),
  });

const answer = (line: string) =>
  decodeEnvelope(line).pipe(
    Effect.flatMap(({ id, request }) =>
      handle(request).pipe(
        Effect.matchCauseEffect({
          onSuccess: (value) => emit({ _tag: "Reply", id, value }),
          onFailure: (cause) =>
            emit({ _tag: "Failed", id, message: Cause.pretty(cause) }),
        })
      )
    ),
    Effect.catchCause((cause) =>
      Effect.logError("kill-gate worker could not read a request", cause)
    )
  );

const serve = Effect.gen(function* () {
  const { http } = yield* SpikeServerUrl;
  const grants = yield* DeviceGrants;
  const pairingCode = yield* grants.issuePairingCode;
  const context =
    yield* Effect.context<Effect.Services<ReturnType<typeof answer>>>();
  const fork = Effect.runForkWith(context);

  yield* emit({
    _tag: "Ready",
    pid: process.pid,
    port: Number(new URL(http).port),
    pairingCode,
  });

  const lines = createInterface({ input: process.stdin });

  lines.on("line", (line) => {
    fork(answer(line));
  });

  yield* Effect.promise(async () => {
    await once(lines, "close");
  });
});

const main = Effect.gen(function* () {
  const dataDir = yield* Config.String(DATA_DIR_VARIABLE);
  const crashAt = yield* Config.option(
    Config.schema(CrashPoint, CRASH_AT_VARIABLE)
  );
  const pauseAt = yield* Config.option(
    Config.schema(CrashPoint, PAUSE_AT_VARIABLE)
  );
  const port = yield* Config.option(Config.Int(PORT_VARIABLE));
  const resumed = yield* Deferred.make<boolean>();

  const world = spikeWorld({
    platform: DomainSqlite.layer({
      domainPath: path.join(dataDir, "domain.sqlite"),
      workflowsPath: path.join(dataDir, "workflows.sqlite"),
    }),
    dataDir,
    brainId: "home-kill-gate",
    allowedOrigins: [PWA_ORIGIN],
    script: commandScript,
    ...Option.match(port, {
      onNone: () => ({}),
      onSome: (value) => ({ port: value }),
    }),
  }).pipe(
    Layer.provide(
      Layer.succeed(
        SpikeBoundary,
        boundaryAt(dataDir, { crashAt, pauseAt, resumed })
      )
    ),
    Layer.provideMerge(Layer.succeed(PauseGate, resumed))
  );

  yield* serve.pipe(Effect.provide(world));
});

NodeRuntime.runMain(main);
