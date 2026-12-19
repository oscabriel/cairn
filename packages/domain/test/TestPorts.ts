import { Story } from "@alchemy.run/domain/Story";
import {
  Clock,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import type { Duration } from "effect";
import { Headers } from "effect/http";

import {
  checkpointRefOf,
  CommitId,
  MAX_CHECKPOINT_FILES,
} from "../src/aggregates/Checkpoint.ts";
import type { ChangedFile } from "../src/aggregates/Checkpoint.ts";
import type { ForkPoint } from "../src/aggregates/Thread.ts";
import {
  Actor,
  AuthMiddleware,
  CurrentActor,
  Unauthenticated,
} from "../src/Auth.ts";
import { Cairn, CairnHandlers } from "../src/Cairn.ts";
import type {
  AttachmentId,
  BrainId,
  CriterionId,
  RunId,
  ThreadId,
} from "../src/Ids.ts";
import {
  AttachmentCleanupPort,
  BridgeStopPort,
  CheckpointPort,
  DoneWhenPort,
  HandPort,
  HarnessFailed,
  JudgePort,
  ModelCatalogPort,
  NO_RUN_OUTCOME,
  PeerDelegationFailed,
  PeerDelegationPort,
  PiHarnessPort,
  PushPort,
  TitlePort,
  WorkspaceFailed,
  WorkspacePort,
} from "../src/Ports.ts";
import type {
  AbortScope,
  ApprovalSignalOutcome,
  ApprovalSignalRequest,
  CheckpointOutcome,
  CheckpointRequest,
  ConversationSpec,
  DoneWhenCheck,
  DoneWhenRequest,
  HandAssignment,
  HandOpening,
  JudgeRequest,
  ModelAvailability,
  ModelChoice,
  NoteDelivery,
  PeerLaunch,
  PermissionsChoice,
  RoleRebind,
  ToolSwitchesChoice,
  PeerSettlement,
  PreparedWorkspace,
  PushDelivery,
  RequestId,
  RunOutcomeSummary,
  TitleRequest,
  TurnRequest,
} from "../src/Ports.ts";
import type {
  ModelSpec,
  Permissions,
  RunFailureClass,
  SubagentStopPolicy,
  Title,
  Verdict,
} from "../src/Types.ts";

export type PortCall =
  | { readonly _tag: "Prepare"; readonly request: PreparedWorkspace }
  | { readonly _tag: "Release"; readonly threadId: ThreadId }
  | { readonly _tag: "Discard"; readonly threadId: ThreadId }
  | { readonly _tag: "Open"; readonly spec: ConversationSpec }
  | {
      readonly _tag: "Fork";
      readonly from: ForkPoint;
      readonly spec: ConversationSpec;
    }
  | { readonly _tag: "Submit"; readonly request: TurnRequest }
  | {
      readonly _tag: "Signal";
      readonly request: ApprovalSignalRequest;
      readonly outcome: ApprovalSignalOutcome;
    }
  | {
      readonly _tag: "Abort";
      readonly threadId: ThreadId;
      readonly scope: AbortScope;
    }
  | { readonly _tag: "Note"; readonly delivery: NoteDelivery }
  | {
      readonly _tag: "ReadOutcome";
      readonly threadId: ThreadId;
      readonly runId: RunId;
    }
  | { readonly _tag: "SetModel"; readonly choice: ModelChoice }
  | { readonly _tag: "SetPermissions"; readonly choice: PermissionsChoice }
  | { readonly _tag: "SetToolSwitches"; readonly choice: ToolSwitchesChoice }
  | { readonly _tag: "RebindRole"; readonly rebind: RoleRebind }
  | { readonly _tag: "DoneWhen"; readonly request: DoneWhenRequest }
  | { readonly _tag: "Placement"; readonly threadId: ThreadId }
  | { readonly _tag: "PeerLaunch"; readonly request: PeerLaunch }
  | {
      readonly _tag: "PeerStop";
      readonly brainId: BrainId;
      readonly threadId: ThreadId;
      readonly subagents: SubagentStopPolicy;
    }
  | {
      readonly _tag: "PeerPermissions";
      readonly brainId: BrainId;
      readonly choice: PermissionsChoice;
    }
  | { readonly _tag: "PeerSettle"; readonly settlement: PeerSettlement }
  | { readonly _tag: "HandOpen"; readonly opening: HandOpening }
  | { readonly _tag: "HandBegin"; readonly assignment: HandAssignment }
  | { readonly _tag: "HandStop"; readonly threadId: ThreadId }
  | { readonly _tag: "HandPermissions"; readonly choice: PermissionsChoice }
  | { readonly _tag: "HandAnswer"; readonly request: ApprovalSignalRequest }
  | {
      readonly _tag: "HandOutcome";
      readonly threadId: ThreadId;
      readonly runId: RunId;
    }
  | { readonly _tag: "BridgeStop"; readonly threadId: ThreadId }
  | { readonly _tag: "Push"; readonly delivery: PushDelivery }
  | { readonly _tag: "ModelCheck"; readonly spec: ModelSpec }
  | { readonly _tag: "RemoveAttachment"; readonly attachmentId: AttachmentId }
  | { readonly _tag: "Checkpoint"; readonly request: CheckpointRequest }
  | { readonly _tag: "Title"; readonly request: TitleRequest }
  | { readonly _tag: "Judge"; readonly request: JudgeRequest }
  | { readonly _tag: "IdleCompactionAt"; readonly threadId: ThreadId }
  | { readonly _tag: "CompactIdle"; readonly threadId: ThreadId };

export type PortCallTag = PortCall["_tag"];

export type PortCallOf<Tag extends PortCallTag> = Extract<
  PortCall,
  { readonly _tag: Tag }
>;

export interface PortScript {
  readonly failingWorkspaces: ReadonlyArray<ThreadId>;
  readonly failingOpens: ReadonlyArray<readonly [ThreadId, RunFailureClass]>;
  readonly failingForks: ReadonlyArray<ThreadId>;
  readonly models: ReadonlyArray<readonly [ModelSpec, ModelAvailability]>;
  readonly placements: ReadonlyArray<readonly [ThreadId, BrainId]>;
  readonly signalOutcomes: ReadonlyArray<ApprovalSignalOutcome>;
  readonly doneWhen: Option.Option<DoneWhenCheck>;
  readonly failingPeerLaunches: ReadonlyArray<ThreadId>;
  readonly failingPeerPermissions: ReadonlyArray<readonly [ThreadId, boolean]>;
  readonly notesFailingOnce: ReadonlyArray<RequestId>;
  readonly outcomes: ReadonlyArray<readonly [ThreadId, RunOutcomeSummary]>;
  readonly repositories: ReadonlyArray<ThreadId>;
  readonly failingCheckpoints: ReadonlyArray<ThreadId>;
  readonly checkpointFiles: ReadonlyArray<ChangedFile>;
  readonly titles: ReadonlyArray<readonly [ThreadId, Title]>;
  readonly verdicts: ReadonlyArray<readonly [CriterionId, boolean]>;
  readonly idleCompactions: ReadonlyArray<
    readonly [ThreadId, Duration.Duration]
  >;
}

export const calmPorts: PortScript = {
  failingWorkspaces: [],
  failingOpens: [],
  failingForks: [],
  models: [],
  placements: [],
  signalOutcomes: [],
  doneWhen: Option.none(),
  failingPeerLaunches: [],
  failingPeerPermissions: [],
  notesFailingOnce: [],
  outcomes: [],
  repositories: [],
  failingCheckpoints: [],
  checkpointFiles: [],
  titles: [],
  verdicts: [],
  idleCompactions: [],
};

export interface TestPorts {
  readonly layer: Layer.Layer<
    | WorkspacePort
    | PiHarnessPort
    | DoneWhenPort
    | PeerDelegationPort
    | HandPort
    | BridgeStopPort
    | PushPort
    | ModelCatalogPort
    | AttachmentCleanupPort
    | CheckpointPort
    | TitlePort
    | JudgePort
  >;
  readonly calls: () => ReadonlyArray<PortCall>;
  readonly callsOf: <Tag extends PortCallTag>(
    tag: Tag
  ) => ReadonlyArray<PortCallOf<Tag>>;
  readonly duringPrepare: (hook: PrepareHook) => void;
  readonly duringCall: <Tag extends PortCallTag>(
    tag: Tag,
    hook: (call: PortCallOf<Tag>) => Effect.Effect<void>
  ) => void;
  readonly conversationPermissions: (
    threadId: ThreadId
  ) => Option.Option<Permissions>;
  readonly turnsUnder: (
    threadId: ThreadId
  ) => ReadonlyArray<Option.Option<Permissions>>;
}

export type PrepareHook = (threadId: ThreadId) => Effect.Effect<void>;

type CallHook = (call: PortCall) => Effect.Effect<void>;

const keptPermissions = (
  current: Permissions,
  next: Permissions
): Permissions => ({
  mode: next.mode,
  allow: [
    ...next.allow,
    ...current.allow.filter((tool) => !next.allow.includes(tool)),
  ],
});

const isCallOf =
  <Tag extends PortCallTag>(tag: Tag) =>
  (call: PortCall): call is PortCallOf<Tag> =>
    call._tag === tag;

const lookup = <K, V>(
  entries: ReadonlyArray<readonly [K, V]>,
  key: K
): Option.Option<V> =>
  Option.fromUndefinedOr(entries.find(([found]) => found === key)?.[1]);

export const fakeCommitOf = (threadId: ThreadId, turn: number): CommitId =>
  CommitId.make(
    `${turn.toString(16).padStart(8, "0")}${threadId.length.toString(16).padStart(8, "0")}`.padEnd(
      40,
      "c"
    )
  );

const fakeVerdictOf = (
  script: PortScript,
  request: JudgeRequest,
  at: DateTime.Utc
): Verdict => {
  const ok = Option.getOrElse(
    lookup(script.verdicts, request.criterion.id),
    () => false
  );
  const { judge } = request.criterion;

  return {
    ok,
    judge: judge._tag,
    judgeRunId: Option.some(request.judgeRunId),
    evidence: {
      exitCode:
        judge._tag === "command"
          ? Option.some(ok ? judge.expectExit : judge.expectExit + 1)
          : Option.none(),
      outputTail: Option.none(),
      commit: Option.none(),
      model: judge._tag === "model" ? judge.spec : Option.none(),
      note: Option.none(),
    },
    at,
  };
};

const fakeCheckpointOf = (
  script: PortScript,
  request: CheckpointRequest
): CheckpointOutcome => {
  if (request.workspace._tag === "ScratchDir") {
    return { _tag: "Unavailable", reason: "no_folder" };
  }

  if (script.failingCheckpoints.includes(request.threadId)) {
    return { _tag: "Failed", reason: "git_failed", detail: Option.none() };
  }

  if (!script.repositories.includes(request.threadId)) {
    return { _tag: "Unavailable", reason: "not_a_repository" };
  }

  const files = Option.isSome(request.previous) ? script.checkpointFiles : [];

  return {
    _tag: "Captured",
    ref: checkpointRefOf(request.threadId, request.turn),
    commit: fakeCommitOf(request.threadId, request.turn),
    since: request.previous,
    files: files.slice(0, MAX_CHECKPOINT_FILES),
    omittedFiles: Math.max(0, files.length - MAX_CHECKPOINT_FILES),
  };
};

const unopened = (threadId: ThreadId) =>
  new HarnessFailed({
    threadId,
    operation: "permissions",
    failureClass: "unknown",
    retryable: false,
  });

export const makeTestPorts = (script: PortScript): TestPorts => {
  const log: Array<PortCall> = [];
  const signals = { sent: 0 };
  const hooks: { prepare: PrepareHook } = { prepare: () => Effect.void };
  const callHooks = new Map<PortCallTag, CallHook>();
  const conversations = new Map<ThreadId, Permissions>();
  const placements = new Map<ThreadId, BrainId>(script.placements);
  const notesFailed = new Set<RequestId>();
  const turns: Array<{
    readonly threadId: ThreadId;
    readonly permissions: Option.Option<Permissions>;
  }> = [];

  const record = (call: PortCall) =>
    Effect.sync(() => {
      log.push(call);
    }).pipe(
      Effect.andThen(
        Effect.suspend(() => callHooks.get(call._tag)?.(call) ?? Effect.void)
      )
    );

  const opened = (spec: ConversationSpec) =>
    Effect.sync(() => {
      conversations.set(spec.threadId, spec.permissions);
    });

  const applyPermissions = (choice: PermissionsChoice) =>
    Effect.suspend(() => {
      const current = conversations.get(choice.threadId);

      if (current === undefined) {
        return Effect.fail(unopened(choice.threadId));
      }

      conversations.set(
        choice.threadId,
        keptPermissions(current, choice.permissions)
      );

      return Effect.void;
    });

  const nextSignalOutcome = Effect.sync(() => {
    const outcome = script.signalOutcomes[signals.sent] ?? "delivered";
    signals.sent += 1;

    return outcome;
  });

  const services = Effect.sync(() => {
    log.length = 0;
    signals.sent = 0;
    conversations.clear();
    turns.length = 0;
    notesFailed.clear();

    return Context.make(
      WorkspacePort,
      WorkspacePort.of({
        prepare: (request) =>
          Effect.gen(function* () {
            yield* record({ _tag: "Prepare", request });
            yield* hooks.prepare(request.threadId);

            if (script.failingWorkspaces.includes(request.threadId)) {
              return yield* new WorkspaceFailed({
                threadId: request.threadId,
                reason: "io",
                retryable: false,
              });
            }

            return request.workspace;
          }),
        release: (threadId) => record({ _tag: "Release", threadId }),
        discard: (threadId) => record({ _tag: "Discard", threadId }),
      })
    ).pipe(
      Context.add(
        PiHarnessPort,
        PiHarnessPort.of({
          open: (spec) =>
            record({ _tag: "Open", spec }).pipe(
              Effect.andThen(
                Option.match(lookup(script.failingOpens, spec.threadId), {
                  onNone: () => opened(spec),
                  onSome: (failureClass) =>
                    Effect.fail(
                      new HarnessFailed({
                        threadId: spec.threadId,
                        operation: "open",
                        failureClass,
                        retryable: false,
                      })
                    ),
                })
              )
            ),
          fork: (from, spec) =>
            record({ _tag: "Fork", from, spec }).pipe(
              Effect.andThen(
                script.failingForks.includes(spec.threadId)
                  ? Effect.fail(
                      new HarnessFailed({
                        threadId: spec.threadId,
                        operation: "fork",
                        failureClass: "unknown",
                        retryable: true,
                      })
                    )
                  : opened(spec)
              )
            ),
          setModel: (choice) => record({ _tag: "SetModel", choice }),
          setPermissions: (choice) =>
            record({ _tag: "SetPermissions", choice }).pipe(
              Effect.andThen(applyPermissions(choice))
            ),
          setToolSwitches: (choice) =>
            record({ _tag: "SetToolSwitches", choice }),
          rebindRole: (rebind) => record({ _tag: "RebindRole", rebind }),
          submitTurn: (request) =>
            record({ _tag: "Submit", request }).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  turns.push({
                    threadId: request.threadId,
                    permissions: Option.fromUndefinedOr(
                      conversations.get(request.threadId)
                    ),
                  });
                })
              )
            ),
          signalApproval: (request) =>
            Effect.gen(function* () {
              const outcome = yield* nextSignalOutcome;
              yield* record({ _tag: "Signal", request, outcome });

              return outcome;
            }),
          abort: (threadId, scope) =>
            record({ _tag: "Abort", threadId, scope }),
          deliverNote: (delivery) =>
            record({ _tag: "Note", delivery }).pipe(
              Effect.andThen(
                Effect.suspend(() => {
                  if (
                    !script.notesFailingOnce.includes(delivery.requestId) ||
                    notesFailed.has(delivery.requestId)
                  ) {
                    return Effect.void;
                  }

                  notesFailed.add(delivery.requestId);

                  return Effect.fail(
                    new HarnessFailed({
                      threadId: delivery.threadId,
                      operation: "note",
                      failureClass: "unknown",
                      retryable: true,
                    })
                  );
                })
              )
            ),
          readOutcome: (threadId, runId) =>
            record({ _tag: "ReadOutcome", threadId, runId }).pipe(
              Effect.as(
                Option.getOrElse(
                  lookup(script.outcomes, threadId),
                  () => NO_RUN_OUTCOME
                )
              )
            ),
          idleCompactionAt: (threadId) =>
            record({ _tag: "IdleCompactionAt", threadId }).pipe(
              Effect.andThen(
                Option.match(lookup(script.idleCompactions, threadId), {
                  onNone: () => Effect.succeed(Option.none<DateTime.Utc>()),
                  onSome: (after) =>
                    Effect.map(DateTime.now, (now) =>
                      Option.some(DateTime.addDuration(now, after))
                    ),
                })
              )
            ),
          compactIdle: (threadId) => record({ _tag: "CompactIdle", threadId }),
        })
      ),
      Context.add(
        DoneWhenPort,
        DoneWhenPort.of({
          check: (request) =>
            record({ _tag: "DoneWhen", request }).pipe(
              Effect.as(script.doneWhen)
            ),
        })
      ),
      Context.add(
        PeerDelegationPort,
        PeerDelegationPort.of({
          placementOf: (threadId) =>
            record({ _tag: "Placement", threadId }).pipe(
              Effect.andThen(
                Effect.sync(() =>
                  Option.fromUndefinedOr(placements.get(threadId))
                )
              )
            ),
          launch: (request) =>
            Effect.sync(() => {
              placements.set(request.threadId, request.brainId);
            }).pipe(
              Effect.andThen(record({ _tag: "PeerLaunch", request })),
              Effect.andThen(
                script.failingPeerLaunches.includes(request.threadId)
                  ? Effect.fail(
                      new PeerDelegationFailed({
                        brainId: Option.some(request.brainId),
                        threadId: request.threadId,
                        operation: "launch",
                        retryable: false,
                      })
                    )
                  : Effect.void
              )
            ),
          stop: (brainId, threadId, subagents) =>
            record({ _tag: "PeerStop", brainId, threadId, subagents }),
          setPermissions: (brainId, choice) =>
            record({ _tag: "PeerPermissions", brainId, choice }).pipe(
              Effect.andThen(
                Option.match(
                  lookup(script.failingPeerPermissions, choice.threadId),
                  {
                    onNone: () => Effect.void,
                    onSome: (retryable) =>
                      Effect.fail(
                        new PeerDelegationFailed({
                          brainId: Option.some(brainId),
                          threadId: choice.threadId,
                          operation: "permissions",
                          retryable,
                        })
                      ),
                  }
                )
              )
            ),
          settle: (settlement) => record({ _tag: "PeerSettle", settlement }),
        })
      ),
      Context.add(
        HandPort,
        HandPort.of({
          open: (opening) => record({ _tag: "HandOpen", opening }),
          begin: (assignment) => record({ _tag: "HandBegin", assignment }),
          stop: (threadId) => record({ _tag: "HandStop", threadId }),
          setPermissions: (choice) =>
            record({ _tag: "HandPermissions", choice }),
          answer: (request) =>
            record({ _tag: "HandAnswer", request }).pipe(
              Effect.as("delivered" as const)
            ),
          readOutcome: (threadId, runId) =>
            record({ _tag: "HandOutcome", threadId, runId }).pipe(
              Effect.as(
                Option.getOrElse(
                  lookup(script.outcomes, threadId),
                  () => NO_RUN_OUTCOME
                )
              )
            ),
        })
      ),
      Context.add(
        BridgeStopPort,
        BridgeStopPort.of({
          fire: (threadId) => record({ _tag: "BridgeStop", threadId }),
        })
      ),
      Context.add(
        PushPort,
        PushPort.of({
          deliver: (delivery) => record({ _tag: "Push", delivery }),
        })
      ),
      Context.add(
        ModelCatalogPort,
        ModelCatalogPort.of({
          check: (spec) =>
            record({ _tag: "ModelCheck", spec }).pipe(
              Effect.as(
                Option.getOrElse(
                  lookup(script.models, spec),
                  (): ModelAvailability => ({ _tag: "Runnable" })
                )
              )
            ),
        })
      ),
      Context.add(
        AttachmentCleanupPort,
        AttachmentCleanupPort.of({
          remove: (attachmentId) =>
            record({ _tag: "RemoveAttachment", attachmentId }),
        })
      ),
      Context.add(
        CheckpointPort,
        CheckpointPort.of({
          capture: (request) =>
            record({ _tag: "Checkpoint", request }).pipe(
              Effect.as(fakeCheckpointOf(script, request))
            ),
        })
      ),
      Context.add(
        TitlePort,
        TitlePort.of({
          generate: (request) =>
            record({ _tag: "Title", request }).pipe(
              Effect.as(lookup(script.titles, request.threadId))
            ),
        })
      ),
      Context.add(
        JudgePort,
        JudgePort.of({
          run: (request) =>
            record({ _tag: "Judge", request }).pipe(
              Effect.andThen(DateTime.now),
              Effect.map((at) => fakeVerdictOf(script, request, at))
            ),
        })
      )
    );
  });

  return {
    layer: Layer.effectContext(services),
    calls: () => [...log],
    callsOf: (tag) => log.filter(isCallOf(tag)),
    duringPrepare: (hook) => {
      hooks.prepare = hook;
    },
    duringCall: (tag, hook) => {
      callHooks.set(tag, (call) =>
        isCallOf(tag)(call) ? hook(call) : Effect.void
      );
    },
    conversationPermissions: (threadId) =>
      Option.fromUndefinedOr(conversations.get(threadId)),
    turnsUnder: (threadId) =>
      turns
        .filter((turn) => turn.threadId === threadId)
        .map((turn) => turn.permissions),
  };
};

export const frozenClock: Clock.Clock = {
  currentTimeMillisUnsafe: () => 0,
  currentTimeMillis: Effect.succeed(0),
  currentTimeNanosUnsafe: () => 0n,
  currentTimeNanos: Effect.succeed(0n),
  monotonicTimeNanosUnsafe: () => 0n,
  monotonicTimeNanos: Effect.succeed(0n),
  sleep: () => Effect.void,
};

export const withFrozenClock = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.provideService(effect, Clock.Clock, frozenClock);

export const cairnStory = (script: Partial<PortScript> = {}) => {
  const ports = makeTestPorts({ ...calmPorts, ...script });

  return {
    story: Story.make(Cairn, {
      layer: CairnHandlers.pipe(Layer.provide(ports.layer)),
    }),
    ports,
  };
};

export const { then: committed } = Story;

export const ACTOR_HEADER = "x-cairn-test-actor";

const ActorJson = Schema.fromJsonString(Actor);

const encodeActor = Schema.encodeSync(ActorJson);

const decodeActor = Schema.decodeUnknownOption(ActorJson);

export const actorHeaders = (actor: Actor): Headers.Input => ({
  [ACTOR_HEADER]: encodeActor(actor),
});

export const TestAuthMiddleware = Layer.succeed(
  AuthMiddleware,
  AuthMiddleware.of((effect, { headers }) =>
    Option.match(
      Option.flatMap(Headers.get(headers, ACTOR_HEADER), decodeActor),
      {
        onNone: () => Effect.fail(new Unauthenticated()),
        onSome: (actor) => Effect.provideService(effect, CurrentActor, actor),
      }
    )
  )
);
