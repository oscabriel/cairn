import {
  Approval,
  AnswerApproval,
  CancelApproval,
  RequestApproval,
} from "@cairn/domain/aggregates/Approval";
import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import {
  Capacity,
  ReleaseSlot,
  ReserveSlot,
} from "@cairn/domain/aggregates/Capacity";
import type { CapacityFull } from "@cairn/domain/aggregates/Capacity";
import { handConfigOf, handFolderFor } from "@cairn/domain/aggregates/Hand";
import {
  isScratchProject,
  Project,
  projectTitleOf,
} from "@cairn/domain/aggregates/Project";
import type { ProjectState } from "@cairn/domain/aggregates/Project";
import { Settings } from "@cairn/domain/aggregates/Settings";
import {
  InvalidModeCeiling,
  readOnlySpawnProblem,
  RequestSubagentStop,
  SetModel,
  shownTitleOf,
  StopReason,
  subagentModes,
  Thread,
  ThreadArchivedError,
  ThreadExists,
  ThreadNotFound,
  threadRunOnHand,
} from "@cairn/domain/aggregates/Thread";
import type {
  ThreadRecord,
  ThreadState,
} from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import {
  SpawnSubagent,
  SpawnSubagentDecision,
} from "@cairn/domain/decisions/SpawnSubagent";
import { handReadinessOf } from "@cairn/domain/HandStatus";
import type { HandConfig } from "@cairn/domain/HandStatus";
import { BRAIN_KEY, ThreadId } from "@cairn/domain/Ids";
import type { ApprovalId, BrainId } from "@cairn/domain/Ids";
import {
  ModelCatalogPort,
  NO_RUN_OUTCOME,
  RequestId,
} from "@cairn/domain/Ports";
import type { RunOutcomeSummary } from "@cairn/domain/Ports";
import { stopAsked } from "@cairn/domain/RunOnHand";
import {
  firstLaunchKeyOf,
  LaunchThread,
} from "@cairn/domain/sagas/LaunchThread";
import { parentAcceptsWake } from "@cairn/domain/sagas/SettleSubagent";
import {
  isSubagentLaunch,
  StartSubagent,
} from "@cairn/domain/sagas/StartSubagent";
import type {
  HandLocation,
  SubagentHandSide,
  SubagentLocationsDetails,
  SubagentQueueOutcome,
  SubagentReplyDetails,
  SubagentSendDetails,
  SubagentSpawnDetails,
  SubagentStopDetails,
  SpawnStatus,
} from "@cairn/domain/SubagentTools";
import {
  BranchName,
  handFolderOf,
  isModeWithin,
  isReadOnlyMode,
  READ_ONLY_MODE,
  threadRoleOf,
  Title,
} from "@cairn/domain/Types";
import type {
  ApprovalRoute,
  BudgetRequest,
  DisplayText,
  HandFolder,
  ModelSpec,
  PermissionMode,
  RunActivity,
  ThinkingLevel,
  Workspace,
} from "@cairn/domain/Types";
import { SettingsView } from "@cairn/domain/views/SettingsView";
import type { ProviderLine } from "@cairn/domain/views/SettingsView";
import { ThreadDetailView } from "@cairn/domain/views/ThreadDetailView";
import type { ApprovalLine } from "@cairn/domain/views/ThreadDetailView";
import type { HandThread } from "@cairn/harness/hands/HandLedger";
import { durable } from "@cairn/harness/pi/Durable";
import type { PiDurableError } from "@cairn/harness/pi/Durable";
import {
  modelRefOfSpec,
  thinkingLevelOfSpec,
} from "@cairn/harness/pi/HarnessModels";
import { PiHarness, ThreadIndexDoc } from "@cairn/harness/pi/PiHarness";
import type {
  NoModelConfigured,
  RoleRebound,
  ThreadNotOpen,
} from "@cairn/harness/pi/PiHarness";
import { piSubmissionId } from "@cairn/harness/pi/PiIds";
import { ProviderRegistry } from "@cairn/harness/providers/ProviderRegistry";
import { thinkingLevelsOf } from "@cairn/harness/providers/ThinkingLevels";
import { isSentByParent } from "@cairn/harness/tools/SubagentQueue";
import type {
  QueuedMessage,
  QueuedOwner,
  QueueSubagentRequest,
  SubagentQueueCommand,
  SubagentQueueResult,
} from "@cairn/harness/tools/SubagentQueue";
import {
  NoParentThread,
  NotAQuestion,
  NotYourSubagent,
  ReadOnlyCallerRefused,
  QuestionNotFound,
  QuestionNotYours,
  QuestionSettled,
  QuestionWithUser,
  SubagentArchived,
  SubagentAwaitsAnswer,
  SubagentBusy,
  SubagentHandFolderBad,
  SubagentHandFolderBusy,
  SubagentHandFolderUnset,
  SubagentHandNotReady,
  SubagentHandRefused,
  SubagentHandUnknown,
  SubagentLevelUnsupported,
  SubagentModelOnPeer,
  SubagentModelUnavailable,
  SubagentNotFound,
  SubagentOnHand,
  SubagentOperations,
  SubagentStillStopping,
  SubagentsUnavailable,
  SubagentWorktreeUnavailable,
} from "@cairn/harness/tools/SubagentTools";
import type {
  AskParentRequest,
  HandFolderProblem,
  HandPlace,
  HandRefusal,
  HandSendRefusal,
  InspectSubagentRequest,
  ModelChoice,
  ModelListing,
  ReplyToQuestionRequest,
  SendToSubagentRequest,
  SpawnSubagentRequest,
  StopSubagentRequest,
  SubagentInspection,
  SubagentOperation,
  SubagentOutput,
  SubagentSummary,
} from "@cairn/harness/tools/SubagentTools";
import type { QueuedRow } from "@cairn/harness/transcript/TranscriptQueue";
import {
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect";
import { ChildProcessSpawner } from "effect/process";

import { BrainConfig } from "../config/BrainConfig.ts";
import { HandAccess } from "../hand/HandAccess.ts";
import type { FolderFinding } from "../hand/HandProbe.ts";
import { HandRegistry } from "../hand/HandRegistry.ts";
import type { HandFolderBusy } from "../hand/Hands.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { firstLine, git, gitOk } from "../ports/Git.ts";
import { HarnessAccess } from "./HarnessAccess.ts";
import { providerStandingOf, unblockedLinesOf } from "./ProviderStanding.ts";
import type { ConnectedLine } from "./ProviderStanding.ts";

export const RUN_CATCH_UP = Duration.seconds(5);

const RUN_CATCH_UP_POLL = Schedule.spaced(Duration.millis(50));

export const RESTART_SETTLE = Duration.seconds(30);

const RESTART_POLL = Schedule.spaced(Duration.millis(100));

export const RESTART_REASON = StopReason.make("restart");

const decodeBranch = Schema.decodeUnknownOption(BranchName);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const SETTLED_ACTIVITIES: ReadonlySet<RunActivity> = new Set([
  "idle",
  "failed",
  "stopped",
]);

const recordOf = (state: ThreadState): Option.Option<ThreadRecord> =>
  state._tag === "Thread" && !state.deleted
    ? Option.some(state)
    : Option.none();

const parentOf = (thread: ThreadRecord): Option.Option<ThreadId> =>
  Option.map(thread.lineage, (lineage) => lineage.parentThreadId);

const isLive = (thread: ThreadRecord): boolean =>
  !thread.archived &&
  (thread.run.activity === "working" || thread.run.activity === "preparing");

const hasRecordedRun = (thread: ThreadRecord): boolean =>
  Option.isSome(thread.run.runId);

const needsOwnRun = (request: SendToSubagentRequest): boolean =>
  request.freshContext || Option.isSome(request.outputSchema);

const busyFor = (request: SendToSubagentRequest): SubagentBusy =>
  new SubagentBusy({
    threadId: request.childThreadId,
    reason: request.freshContext ? "fresh_context" : "output_schema",
  });

const workingRefusalOf = (
  request: SendToSubagentRequest,
  child: ThreadRecord,
  inMotion: boolean
): Option.Option<SubagentBusy | SubagentStillStopping> => {
  if (request.mode === "restart" || !inMotion) {
    return Option.none();
  }

  if (needsOwnRun(request)) {
    return Option.some(busyFor(request));
  }

  return child.stopRequested
    ? Option.some(
        new SubagentStillStopping({ threadId: request.childThreadId })
      )
    : Option.none();
};

const deliveryOf = (
  startsRun: boolean,
  restarted: boolean
): SubagentSendDetails["delivery"] => {
  if (!startsRun) {
    return "queued";
  }

  return restarted ? "restarted" : "started";
};

const repeatedDeliveryOf = (
  request: SendToSubagentRequest,
  child: ThreadRecord
): SubagentSendDetails["delivery"] => {
  if (request.mode === "restart") {
    return "restarted";
  }

  if (needsOwnRun(request)) {
    return "started";
  }

  if (request.mode === "steer") {
    return "steered";
  }

  return isLive(child) ? "queued" : "started";
};

const withParent = (approval: RequestedApproval): boolean =>
  approval.route === "parent" && Option.isNone(approval.escalation);

const pendingOf = (
  threadId: ThreadId,
  lines: ReadonlyArray<ApprovalLine>
): ReadonlyArray<ApprovalLine> =>
  lines.filter(
    ({ approval }) =>
      approval.threadId === threadId && approval.status === "pending"
  );

const handSideOf = (
  threadId: ThreadId,
  thread: ThreadRecord,
  title: Option.Option<Title>,
  model: Option.Option<Title>
): Option.Option<SubagentHandSide> =>
  Option.map(handFolderOf(thread.workspace), ({ hand, folder }) => ({
    hand,
    title,
    folder,
    activity: thread.run.activity,
    errorClass: thread.run.errorClass,
    standing: threadRunOnHand(threadId, thread),
    ...Option.match(model, {
      onNone: () => ({}),
      onSome: (known) => ({ model: known }),
    }),
  }));

interface CheckedPlace {
  readonly folder: HandFolder;
  readonly title: Title;
  readonly config: HandConfig;
}

const folderBusyOn = (
  { folder: { hand }, title }: CheckedPlace,
  { folder }: HandFolderBusy,
  titles: SubagentHandFolderBusy["titles"]
) => new SubagentHandFolderBusy({ hand, title, folder, titles });

const movedHand = ({ folder: { hand }, title }: CheckedPlace) =>
  new SubagentHandNotReady({
    hand,
    title,
    readiness: { _tag: "Unknown", reason: "cannot_tell" },
    detail: Option.some(
      "Its registration changed while the work was being placed. Try again."
    ),
  });

const decodeModelName = Schema.decodeUnknownOption(Title);

const handModelOf = (runs: HandThread["runs"]): Option.Option<Title> =>
  decodeModelName(runs.findLast(({ model }) => model !== null)?.model);

export const summaryOf = (
  threadId: ThreadId,
  thread: ThreadRecord,
  requests: ReadonlyArray<ApprovalLine>,
  onHand: Option.Option<SubagentHandSide>
): SubagentSummary => {
  const pending = pendingOf(threadId, requests);

  return {
    threadId,
    title: thread.title,
    activity: thread.run.activity,
    stopRequested: stopAsked(thread),
    archived: thread.archived,
    model: thread.model,
    workspace: thread.workspace,
    questions: pending.flatMap(({ approvalId, approval }) =>
      approval.payload._tag === "question" && withParent(approval)
        ? [{ approvalId, question: approval.payload.question }]
        : []
    ),
    approvalsWithUser: pending.filter(
      ({ approval }) =>
        approval.payload._tag !== "question" || !withParent(approval)
    ).length,
    onHand,
  };
};

const baseSpecOf = (spec: ModelSpec): string =>
  Option.match(modelRefOfSpec(spec), {
    onNone: () => spec,
    onSome: (ref) => `${ref.provider}/${ref.modelId}`,
  });

interface LocalModel {
  readonly spec: ModelSpec;
  readonly label: DisplayText;
}

export const localModelsOf = (
  providers: ReadonlyArray<ProviderLine>
): ReadonlyArray<LocalModel> => {
  const seen = new Map<ModelSpec, LocalModel>();

  for (const { account } of providers) {
    if (account._tag !== "Connected" || account.health === "failing") {
      continue;
    }

    for (const spec of [...account.availableModels, ...account.enabledModels]) {
      if (!seen.has(spec)) {
        seen.set(spec, { spec, label: account.label });
      }
    }
  }

  return [...seen.values()];
};

export const isFavorite = (
  favorites: ReadonlyArray<ModelSpec>,
  spec: ModelSpec
): boolean => favorites.includes(spec);

const projectRootOf = (project: ProjectState): Option.Option<string> =>
  project._tag === "Absent" ? Option.none() : Option.some(project.root);

const budgetOver = (
  request: SpawnSubagentRequest,
  settings: { readonly defaultBudget: BudgetRequest }
): Option.Option<BudgetRequest> =>
  Option.map(request.budget, (budget) => ({
    maxListMicros: Option.orElse(
      budget.maxListMicros,
      () => settings.defaultBudget.maxListMicros
    ),
    maxTokens: Option.orElse(
      budget.maxTokens,
      () => settings.defaultBudget.maxTokens
    ),
    warnPercent: settings.defaultBudget.warnPercent,
  }));

export const queuedOwnerOf = (
  row: QueuedRow,
  requestId: Option.Option<string>
): QueuedOwner => {
  if (row.from === "user") {
    return "user";
  }

  if (row.from === "note") {
    return "note";
  }

  return Option.exists(requestId, isSentByParent) ? "parent" : "brain";
};

type QueueChange = Extract<
  SubagentQueueCommand,
  { readonly _tag: "Withdraw" | "Promote" | "Edit" }
>;

type QueueEdit = Extract<SubagentQueueCommand, { readonly _tag: "Edit" }>;

interface QueueChanged {
  readonly outcome: SubagentQueueOutcome;
  readonly newItem: Option.Option<number>;
}

const handRefusalOf = (
  request: SpawnSubagentRequest,
  mode: PermissionMode
): Option.Option<HandRefusal> => {
  if (isReadOnlyMode(mode)) {
    return Option.some("read_only");
  }

  if (Option.isSome(request.doneWhen)) {
    return Option.some("done_when");
  }

  if (Option.isSome(request.model)) {
    return Option.some("model");
  }

  if (request.workspace === "worktree") {
    return Option.some("worktree");
  }

  return Option.map(request.budget, () => "budget" as const);
};

const folderProblemOf = (
  finding: FolderFinding
): Option.Option<HandFolderProblem> => {
  switch (finding._tag) {
    case "Found": {
      return Option.none();
    }
    case "Missing": {
      return Option.some("missing");
    }
    case "NotDirectory": {
      return Option.some("not_a_directory");
    }
    case "Unknown": {
      return Option.some("unknown");
    }
    default: {
      return finding satisfies never;
    }
  }
};

const handSendRefusalOf = (
  request: SendToSubagentRequest,
  child: ThreadRecord
): Option.Option<HandSendRefusal> => {
  if (request.freshContext) {
    return Option.some("fresh_context");
  }

  if (Option.isSome(request.model)) {
    return Option.some("model");
  }

  if (Option.isSome(request.outputSchema)) {
    return Option.some("output_schema");
  }

  return isReadOnlyMode(child.permissions.mode)
    ? Option.some("read_only")
    : Option.none();
};

const unnumbered = (outcome: SubagentQueueOutcome): QueueChanged => ({
  outcome,
  newItem: Option.none(),
});

const questionCommandIdOf = (approvalId: ApprovalId): string =>
  `question:${approvalId}`;

const unavailable =
  (operation: SubagentOperation, retryable: boolean) => (cause: unknown) =>
    Effect.logWarning("a subagent operation could not finish", cause).pipe(
      Effect.annotateLogs({ operation }),
      Effect.andThen(
        Effect.fail(new SubagentsUnavailable({ operation, retryable, cause }))
      )
    );

export const worktreeBaseOf = Effect.fn("SubagentOperations.worktreeBaseOf")(
  function* (parentThreadId: ThreadId, root: Option.Option<string>) {
    const refuse = (reason: SubagentWorktreeUnavailable["reason"]) =>
      new SubagentWorktreeUnavailable({ parentThreadId, reason });

    if (Option.isNone(root)) {
      return yield* refuse("not_a_git_checkout");
    }

    const inRepo = yield* git(root.value, [
      "rev-parse",
      "--is-inside-work-tree",
    ]);

    if (!gitOk(inRepo)) {
      return yield* refuse("not_a_git_checkout");
    }

    const commit = yield* git(root.value, [
      "rev-parse",
      "--verify",
      "--quiet",
      "HEAD^{commit}",
    ]);
    const headCommit = gitOk(commit)
      ? decodeBranch(firstLine(commit.stdout))
      : Option.none();

    if (Option.isNone(headCommit)) {
      return yield* refuse("no_base_branch");
    }

    const head = yield* git(root.value, [
      "symbolic-ref",
      "--quiet",
      "--short",
      "HEAD",
    ]);
    const branch = gitOk(head)
      ? decodeBranch(firstLine(head.stdout))
      : Option.none();

    return Option.getOrElse(branch, () => headCommit.value);
  }
);

export const SubagentOperationsLive = Layer.effect(
  SubagentOperations,
  Effect.gen(function* () {
    const access = yield* DomainAccess;
    const harnessAccess = yield* HarnessAccess;
    const handAccess = yield* HandAccess;
    const handRegistry = yield* HandRegistry;
    const config = yield* BrainConfig;
    const catalog = yield* ModelCatalogPort;
    const registry = yield* ProviderRegistry;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    const threadState = (threadId: ThreadId) =>
      access.run(
        Effect.gen(function* () {
          const threads = yield* Thread;

          return yield* threads.get(threadId);
        })
      );

    const projectState = (thread: ThreadRecord) =>
      access.run(
        Effect.gen(function* () {
          const projects = yield* Project;

          return yield* projects.get(thread.projectId);
        })
      );

    const brainSettings = access.run(
      Effect.gen(function* () {
        const settings = yield* Settings;

        return yield* settings.get(BRAIN_KEY);
      })
    );

    const detailOf = (threadId: ThreadId) =>
      access.run(
        Effect.gen(function* () {
          const details = yield* ThreadDetailView;

          return yield* details.get(Thread.ref(threadId));
        })
      );

    const ownedChild = Effect.fn("SubagentOperations.ownedChild")(function* (
      callerThreadId: ThreadId,
      childThreadId: ThreadId
    ) {
      const child = recordOf(yield* threadState(childThreadId));

      if (Option.isNone(child)) {
        return yield* new SubagentNotFound({ threadId: childThreadId });
      }

      if (!Option.contains(parentOf(child.value), callerThreadId)) {
        return yield* new NotYourSubagent({
          threadId: childThreadId,
          callerThreadId,
        });
      }

      return child.value;
    });

    const readOnlyReach = Effect.fn("SubagentOperations.readOnlyReach")(
      function* (
        operation: SubagentOperation,
        callerThreadId: ThreadId,
        target: ThreadRecord,
        targetId: ThreadId
      ) {
        const caller = recordOf(yield* threadState(callerThreadId));

        if (Option.isNone(caller)) {
          return yield* unavailable(
            operation,
            false
          )(new ThreadNotFound({ threadId: callerThreadId }));
        }

        if (
          isReadOnlyMode(caller.value.permissions.mode) &&
          !isModeWithin(target.permissions.mode, READ_ONLY_MODE)
        ) {
          return yield* new ReadOnlyCallerRefused({
            callerThreadId,
            threadId: targetId,
            mode: target.permissions.mode,
          });
        }

        return target;
      }
    );

    const worktreeBase = (
      parentThreadId: ThreadId,
      root: Option.Option<string>
    ) =>
      worktreeBaseOf(parentThreadId, root).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)
      );

    const placeChecked = Effect.fn("SubagentOperations.placeChecked")(
      function* (
        request: SpawnSubagentRequest,
        { hand: name, folder: asked }: HandPlace,
        mode: PermissionMode,
        parent: ThreadRecord,
        project: ProjectState
      ) {
        yield* handAccess.hands;

        const hand = yield* handRegistry.find(name);

        if (hand._tag !== "Registered") {
          const known = yield* handRegistry.list;

          return yield* new SubagentHandUnknown({
            hand: name,
            known: known.map((held) => ({
              name: held.name,
              title: held.hand.title,
            })),
          });
        }

        const reason = handRefusalOf(request, mode);

        if (Option.isSome(reason)) {
          return yield* new SubagentHandRefused({
            hand: name,
            reason: reason.value,
          });
        }

        const { title } = hand;
        const folder = Option.orElse(asked, () =>
          Option.map(
            handFolderFor(hand, parent.projectId),
            (held) => held.folder
          )
        );

        if (Option.isNone(folder)) {
          return yield* new SubagentHandFolderUnset({
            hand: name,
            title,
            project: isScratchProject(project)
              ? Option.none()
              : projectTitleOf(project),
          });
        }

        const checked = yield* handRegistry.check({ name, hand }, folder);
        const readiness = handReadinessOf(checked.status);

        if (readiness._tag !== "Ready") {
          return yield* new SubagentHandNotReady({
            hand: name,
            title,
            readiness,
            detail: checked.status.detail,
          });
        }

        const problem = folderProblemOf(checked.folder);

        return Option.isSome(problem)
          ? yield* new SubagentHandFolderBad({
              hand: name,
              title,
              folder: folder.value,
              registered: Option.isNone(asked),
              problem: problem.value,
            })
          : {
              folder: {
                _tag: "HandFolder",
                hand: name,
                folder: folder.value,
              } satisfies HandFolder,
              title,
              config: handConfigOf(hand),
            };
      }
    );

    const workspaceFor = Effect.fn("SubagentOperations.workspaceFor")(
      function* (
        request: SpawnSubagentRequest,
        parent: ThreadRecord,
        project: ProjectState
      ) {
        if (
          isScratchProject(project) ||
          parent.workspace._tag === "ScratchDir"
        ) {
          return {
            _tag: "ScratchDir",
            path: Option.none(),
          } satisfies Workspace;
        }

        if (request.workspace === "project") {
          return {
            _tag: "ProjectCheckout",
            branch: Option.none(),
            path: Option.none(),
          } satisfies Workspace;
        }

        const baseRef = yield* worktreeBase(
          request.parentThreadId,
          projectRootOf(project)
        );

        return {
          _tag: "GitWorktree",
          baseRef,
          branch: Option.none(),
          path: Option.none(),
        } satisfies Workspace;
      }
    );

    const caughtUp = (parentThreadId: ThreadId) =>
      threadState(parentThreadId).pipe(
        Effect.map(
          (state) => state._tag === "Thread" && state.run.activity === "working"
        ),
        Effect.repeat({
          until: (working) => working,
          schedule: RUN_CATCH_UP_POLL,
        }),
        Effect.timeoutOption(RUN_CATCH_UP),
        Effect.map(Option.isSome)
      );

    const sendSpawn = (command: SpawnSubagent, commandId: RequestId) => {
      const once = access
        .run(
          Effect.gen(function* () {
            const decision = yield* SpawnSubagentDecision;

            return yield* decision.send(command, { commandId });
          })
        )
        .pipe(Effect.as<SpawnStatus>("starting"));

      return once.pipe(
        Effect.catchTag("CannotSpawnSubagent", (refused) =>
          refused.reason === "not_working"
            ? Effect.flatMap(caughtUp(command.parentThreadId), (working) =>
                working ? once : Effect.fail(refused)
              )
            : Effect.fail(refused)
        ),
        Effect.catchTag("SubagentAlreadySpawned", () =>
          Effect.succeed<SpawnStatus>("already_started")
        )
      );
    };

    const handTitleOf = ({ hand }: HandFolder) =>
      Effect.map(handRegistry.find(hand), (state) =>
        state._tag === "Absent" ? Option.none() : Option.some(state.title)
      );

    const handTitleFor = (
      thread: ThreadRecord
    ): Effect.Effect<Option.Option<Title>> =>
      Option.match(handFolderOf(thread.workspace), {
        onNone: () => Effect.succeedNone,
        onSome: handTitleOf,
      });

    const handModelFor = Effect.fn("SubagentOperations.handModelFor")(
      function* (threadId: ThreadId, thread: ThreadRecord) {
        if (Option.isNone(handFolderOf(thread.workspace))) {
          return Option.none();
        }

        const hands = yield* handAccess.hands;

        return yield* hands.threadOf(threadId).pipe(
          Effect.map(({ runs }) => handModelOf(runs)),
          Effect.catchCause((cause) =>
            Effect.logDebug("a hand thread's model is not known", cause).pipe(
              Effect.as(Option.none())
            )
          )
        );
      }
    );

    const sideFor = Effect.fnUntraced(function* (
      threadId: ThreadId,
      thread: ThreadRecord
    ) {
      return handSideOf(
        threadId,
        thread,
        yield* handTitleFor(thread),
        yield* handModelFor(threadId, thread)
      );
    });

    const sideNow = Effect.fnUntraced(function* (
      threadId: ThreadId,
      known: ThreadRecord
    ) {
      const thread = Option.getOrElse(
        recordOf(yield* threadState(threadId)),
        () => known
      );

      return yield* sideFor(threadId, thread);
    });

    const spawnDetails = Effect.fn("SubagentOperations.spawnDetails")(
      function* (request: SpawnSubagentRequest, status: SpawnStatus) {
        const child = recordOf(yield* threadState(request.childThreadId));
        const model = Option.orElse(
          Option.flatMap(child, (thread) => thread.model),
          () => request.model
        );

        if (
          Option.isNone(child) ||
          (Option.isNone(model) && Option.isNone(request.place))
        ) {
          return yield* unavailable(
            "spawn",
            true
          )("the spawned child has no record or model yet");
        }

        const place = handFolderOf(child.value.workspace);

        return {
          childThreadId: request.childThreadId,
          title: Option.getOrElse(child.value.title, () => request.title),
          model,
          workspaceKind: child.value.workspace._tag,
          place,
          handTitle: Option.isSome(place)
            ? yield* handTitleOf(place.value)
            : Option.none(),
          mode: child.value.permissions.mode,
          status,
        } satisfies SubagentSpawnDetails;
      }
    );

    const knownLevelsOf = (spec: ModelSpec) =>
      registry.resolve(spec).pipe(
        Effect.map((resolved) => Option.some(thinkingLevelsOf(resolved.model))),
        Effect.orElseSucceed(() => Option.none<ReadonlyArray<ThinkingLevel>>())
      );

    const levelChecked = Effect.fn("SubagentOperations.levelChecked")(
      function* (model: ModelSpec) {
        const level = thinkingLevelOfSpec(model);
        const levels = Option.isSome(level)
          ? yield* knownLevelsOf(model)
          : Option.none<ReadonlyArray<ThinkingLevel>>();

        if (
          Option.isSome(level) &&
          Option.isSome(levels) &&
          !levels.value.includes(level.value)
        ) {
          return yield* new SubagentLevelUnsupported({
            model,
            level: level.value,
            levels: levels.value,
          });
        }

        return model;
      }
    );

    const spawnChecked = Effect.fn("SubagentOperations.spawnChecked")(
      function* (request: SpawnSubagentRequest) {
        const parent = recordOf(yield* threadState(request.parentThreadId));

        if (Option.isNone(parent)) {
          return yield* new ThreadNotFound({
            threadId: request.parentThreadId,
          });
        }

        if (parent.value.archived) {
          return yield* new ThreadArchivedError({
            threadId: request.parentThreadId,
          });
        }

        const existing = recordOf(yield* threadState(request.childThreadId));

        if (Option.isSome(existing)) {
          return Option.contains(
            parentOf(existing.value),
            request.parentThreadId
          )
            ? yield* spawnDetails(request, "already_started")
            : yield* new ThreadExists({ threadId: request.childThreadId });
        }

        const modes = subagentModes(
          parent.value.permissions.mode,
          Option.getOrElse(request.mode, () => parent.value.permissions.mode)
        );

        if (!isModeWithin(modes.mode, modes.modeCeiling)) {
          return yield* new InvalidModeCeiling({
            reason: "above_ceiling",
            mode: modes.mode,
            ceiling: modes.modeCeiling,
          });
        }

        const project = yield* projectState(parent.value);
        const place = Option.isSome(request.place)
          ? Option.some(
              yield* placeChecked(
                request,
                request.place.value,
                modes.mode,
                parent.value,
                project
              )
            )
          : Option.none();

        const readOnly = readOnlySpawnProblem(
          modes.mode,
          request.workspace === "worktree" ? "GitWorktree" : "ProjectCheckout",
          request.doneWhen
        );

        if (Option.isSome(readOnly)) {
          return yield* readOnly.value;
        }

        if (Option.isSome(request.model)) {
          const availability = yield* catalog.check(request.model.value);

          if (availability._tag === "Unavailable") {
            return yield* new SubagentModelUnavailable({
              model: request.model.value,
              reason: availability.reason,
            });
          }

          if (availability._tag === "Runnable") {
            yield* levelChecked(request.model.value);
          }
        }

        const workspace = Option.isSome(place)
          ? place.value.folder
          : yield* workspaceFor(request, parent.value, project);
        const settings = yield* brainSettings;
        const spawned = sendSpawn(
          new SpawnSubagent({
            parentThreadId: request.parentThreadId,
            childThreadId: request.childThreadId,
            title: request.title,
            task: request.task,
            model: request.model,
            workspace,
            mode: request.mode,
            budget: budgetOver(request, settings),
            doneWhen: request.doneWhen,
          }),
          request.commandId
        ).pipe(
          Effect.catchTag("InvalidHandSpawn", (refused) =>
            Option.match(place, {
              onNone: () => Effect.die(refused),
              onSome: ({ folder: { hand } }) =>
                Effect.fail(
                  new SubagentHandRefused({ hand, reason: refused.reason })
                ),
            })
          )
        );
        const status = Option.isSome(place)
          ? yield* handAccess.hands.pipe(
              Effect.flatMap((hands) =>
                hands.placing(
                  request.childThreadId,
                  place.value.folder,
                  place.value.config,
                  spawned
                )
              ),
              Effect.catchTags({
                HandFolderBusy: (busy) =>
                  Effect.forEach(busy.threadIds, (threadId) =>
                    Effect.map(threadState(threadId), shownTitleOf)
                  ).pipe(
                    Effect.flatMap((titles) =>
                      Effect.fail(folderBusyOn(place.value, busy, titles))
                    )
                  ),
                HandMoved: () => Effect.fail(movedHand(place.value)),
                ThreadNotOpen: unavailable("spawn", true),
                NotOnHand: unavailable("spawn", false),
                PiDurableError: unavailable("spawn", true),
              })
            )
          : yield* spawned;

        return yield* spawnDetails(request, status);
      }
    );

    const spawn = (request: SpawnSubagentRequest) =>
      spawnChecked(request).pipe(
        Effect.catchTag("PlatformError", unavailable("spawn", true)),
        Effect.catchDefect(unavailable("spawn", false))
      );

    const reserveSlot = (threadId: ThreadId) =>
      access
        .run(
          Effect.gen(function* () {
            const capacity = yield* Capacity;

            yield* capacity.send(new ReserveSlot({ threadId }));
          })
        )
        .pipe(
          Effect.as(true),
          Effect.catchTag("SlotAlreadyReserved", () => Effect.succeed(false))
        );

    const releaseSlot = (threadId: ThreadId) =>
      access
        .run(
          Effect.gen(function* () {
            const capacity = yield* Capacity;

            yield* capacity.send(new ReleaseSlot({ threadId }));
          })
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("could not release a follow-up's slot", cause)
          )
        );

    const sendModelChecked = Effect.fn("SubagentOperations.sendModelChecked")(
      function* (model: ModelSpec) {
        const availability = yield* catalog.check(model);

        if (availability._tag === "Unavailable") {
          return yield* new SubagentModelUnavailable({
            model,
            reason: availability.reason,
          });
        }

        if (availability._tag === "OnPeer") {
          return yield* new SubagentModelOnPeer({
            model,
            brainId: availability.brainId,
          });
        }

        return yield* levelChecked(model);
      }
    );

    const questionWaiting = Effect.fn("SubagentOperations.questionWaiting")(
      function* (childThreadId: ThreadId) {
        const detail = yield* detailOf(childThreadId);
        const requests = Option.match(detail, {
          onNone: (): ReadonlyArray<ApprovalLine> => [],
          onSome: (view) => view.approvals,
        });

        return Option.fromUndefinedOr(
          pendingOf(childThreadId, requests).flatMap(
            ({ approvalId, approval }) =>
              approval.payload._tag === "question"
                ? [
                    new SubagentAwaitsAnswer({
                      threadId: childThreadId,
                      question: {
                        approvalId,
                        question: approval.payload.question,
                      },
                      withUser: !withParent(approval),
                    }),
                  ]
                : []
          )[0]
        );
      }
    );

    const launchOver = (childThreadId: ThreadId, child: ThreadRecord) =>
      access
        .run(
          Effect.gen(function* () {
            const starts = yield* StartSubagent;
            const launches = yield* LaunchThread;

            return yield* isSubagentLaunch(child.lineage)
              ? starts.get(childThreadId).status
              : launches.get(firstLaunchKeyOf(childThreadId)).status;
          })
        )
        .pipe(
          Effect.map(
            (launch) =>
              launch._tag !== "NotStarted" && launch._tag !== "Running"
          )
        );

    const diedPreparing = Effect.fn("SubagentOperations.diedPreparing")(
      function* (childThreadId: ThreadId, child: ThreadRecord) {
        if (
          child.run.activity !== "preparing" ||
          !(yield* launchOver(childThreadId, child))
        ) {
          return false;
        }

        const now = yield* threadState(childThreadId);

        return now._tag === "Thread" && now.run.activity === "preparing";
      }
    );

    const isInMotion = Effect.fn("SubagentOperations.isInMotion")(function* (
      childThreadId: ThreadId,
      child: ThreadRecord
    ) {
      return isLive(child) && !(yield* diedPreparing(childThreadId, child));
    });

    const holdsBrief = Effect.fn("SubagentOperations.holdsBrief")(function* (
      childThreadId: ThreadId,
      child: ThreadRecord
    ) {
      if (!isSubagentLaunch(child.lineage)) {
        return false;
      }

      const pi = yield* harnessAccess.harness;

      return yield* pi.readEntries(childThreadId).pipe(
        Effect.map((entries) => entries.length > 0),
        Effect.catchTag("ThreadNotOpen", () => Effect.succeed(false))
      );
    });

    const aheadOfBrief = Effect.fn("SubagentOperations.aheadOfBrief")(
      function* (childThreadId: ThreadId, child: ThreadRecord) {
        return (
          !hasRecordedRun(child) &&
          !(yield* holdsBrief(childThreadId, child)) &&
          !(yield* launchOver(childThreadId, child))
        );
      }
    );

    const settledIn = Effect.fn("SubagentOperations.settledIn")(function* (
      childThreadId: ThreadId,
      child: ThreadRecord
    ) {
      if (yield* isInMotion(childThreadId, child)) {
        return false;
      }

      return (
        hasRecordedRun(child) ||
        ((yield* launchOver(childThreadId, child)) &&
          !(yield* holdsBrief(childThreadId, child)))
      );
    });

    const settledAfterStop = (childThreadId: ThreadId) =>
      threadState(childThreadId).pipe(
        Effect.flatMap((state) =>
          state._tag === "Thread"
            ? settledIn(childThreadId, state)
            : Effect.succeed(true)
        ),
        Effect.repeat({ until: (settled) => settled, schedule: RESTART_POLL }),
        Effect.timeoutOption(RESTART_SETTLE),
        Effect.map(Option.isSome)
      );

    const stopForRestart = Effect.fn("SubagentOperations.stopForRestart")(
      function* (request: SendToSubagentRequest, child: ThreadRecord) {
        if (!child.stopRequested) {
          yield* access
            .run(
              Effect.gen(function* () {
                const threads = yield* Thread;

                yield* threads
                  .send(
                    new RequestSubagentStop({
                      threadId: request.childThreadId,
                      parentThreadId: request.callerThreadId,
                      reason: Option.some(RESTART_REASON),
                    }),
                    {
                      commandId: RequestId.make(`${request.requestId}:restart`),
                    }
                  )
                  .pipe(asSystem("subagent-send"));
              })
            )
            .pipe(
              Effect.catchTags({
                ThreadArchivedError: () =>
                  Effect.fail(
                    new SubagentArchived({ threadId: request.childThreadId })
                  ),
                ThreadNotFound: () =>
                  Effect.fail(
                    new SubagentNotFound({ threadId: request.childThreadId })
                  ),
              })
            );
        }

        if (!(yield* settledAfterStop(request.childThreadId))) {
          return yield* new SubagentStillStopping({
            threadId: request.childThreadId,
          });
        }

        return true;
      }
    );

    const switchModel = Effect.fn("SubagentOperations.switchModel")(function* (
      childThreadId: ThreadId,
      child: ThreadRecord,
      model: ModelSpec
    ) {
      yield* access
        .run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads
              .send(new SetModel({ threadId: childThreadId, model }))
              .pipe(asSystem("subagent-send"));
          })
        )
        .pipe(
          Effect.catchTags({
            ThreadArchivedError: () =>
              Effect.fail(new SubagentArchived({ threadId: childThreadId })),
            ThreadNotFound: () =>
              Effect.fail(new SubagentNotFound({ threadId: childThreadId })),
          })
        );

      const pi = yield* harnessAccess.harness;

      yield* pi.setModel({
        threadId: childThreadId,
        lineage: child.lineage,
        model: Option.some(model),
      });
    });

    const alreadySent = Effect.fn("SubagentOperations.alreadySent")(function* (
      request: SendToSubagentRequest
    ) {
      const pi = yield* harnessAccess.harness;
      const admitted = pi.admittedRequest(
        request.childThreadId,
        request.requestId
      );

      return yield* request.mode === "restart" || request.freshContext
        ? admitted
        : admitted.pipe(
            Effect.catchTag("ThreadNotOpen", () => Effect.succeed(false))
          );
    });

    const sendToHand = Effect.fn("SubagentOperations.sendToHand")(function* (
      request: SendToSubagentRequest,
      child: ThreadRecord,
      { hand }: HandFolder
    ) {
      const threadId = request.childThreadId;
      const machine = yield* handRegistry.find(hand);
      const title =
        machine._tag === "Absent" ? Option.none() : Option.some(machine.title);
      const onHand = (reason: HandSendRefusal) =>
        new SubagentOnHand({
          threadId,
          subagent: child.title,
          hand,
          title,
          reason,
        });
      const restarting = request.mode === "restart";
      const reason = handSendRefusalOf(request, child);

      if (Option.isSome(reason)) {
        return yield* onHand(reason.value);
      }

      const hands = yield* handAccess.hands;
      const { runs } = yield* hands.threadOf(threadId);
      const sent = (delivery: SubagentSendDetails["delivery"]) =>
        ({
          childThreadId: threadId,
          title: child.title,
          delivery,
          model: Option.none(),
          freshContext: false,
          onHand: Option.map(
            handSideOf(threadId, child, title, handModelOf(runs)),
            (side): SubagentHandSide => ({ ...side, standing: Option.none() })
          ),
        }) satisfies SubagentSendDetails;

      if (runs.some((run) => run.requestId === request.requestId)) {
        return sent(restarting ? "restarted" : "started");
      }

      if (machine._tag !== "Registered") {
        return yield* onHand("removed");
      }

      const inMotion = yield* isInMotion(threadId, child);

      if (inMotion && !restarting) {
        return yield* onHand(stopAsked(child) ? "stopping" : "working");
      }

      const restarted =
        inMotion && hasRecordedRun(child)
          ? yield* stopForRestart(request, child).pipe(
              Effect.catchTag("SubagentStillStopping", () => onHand("stopping"))
            )
          : false;

      if (!restarted && (yield* aheadOfBrief(threadId, child))) {
        return yield* unavailable(
          "send",
          true
        )("the subagent has not started on its brief yet");
      }

      const reserved = yield* reserveSlot(threadId);
      const release = reserved ? releaseSlot(threadId) : Effect.void;
      const { outcome } = yield* hands
        .send({
          threadId,
          requestId: request.requestId,
          text: request.message,
          from: "brain",
        })
        .pipe(Effect.tapError(() => release));

      if (outcome === "admitted" || outcome === "known") {
        return sent(restarted ? "restarted" : "started");
      }

      yield* release;

      return yield* onHand(outcome === "busy" ? "working" : outcome);
    });

    const sendHere = Effect.fn("SubagentOperations.sendHere")(function* (
      request: SendToSubagentRequest,
      child: ThreadRecord
    ) {
      const sent = (delivery: SubagentSendDetails["delivery"]) =>
        ({
          childThreadId: request.childThreadId,
          title: child.title,
          delivery,
          model: request.model,
          freshContext: request.freshContext,
          onHand: Option.none(),
        }) satisfies SubagentSendDetails;
      const restarting = request.mode === "restart";

      if (yield* alreadySent(request)) {
        return sent(repeatedDeliveryOf(request, child));
      }

      if (Option.isSome(request.model)) {
        yield* sendModelChecked(request.model.value);
      }

      if (!restarting) {
        const question = yield* questionWaiting(request.childThreadId);

        if (Option.isSome(question)) {
          return yield* question.value;
        }
      }

      const inMotion = yield* isInMotion(request.childThreadId, child);
      const refusal = workingRefusalOf(request, child, inMotion);

      if (Option.isSome(refusal)) {
        return yield* refusal.value;
      }

      const restarted =
        restarting && inMotion ? yield* stopForRestart(request, child) : false;

      if (!restarted && (yield* aheadOfBrief(request.childThreadId, child))) {
        return yield* unavailable(
          "send",
          true
        )("the subagent has not started on its brief yet");
      }

      if (Option.isSome(request.model)) {
        yield* switchModel(request.childThreadId, child, request.model.value);
      }

      const pi = yield* harnessAccess.harness;

      if (request.freshContext) {
        const reset = yield* pi.resetAsBrain(
          request.childThreadId,
          request.requestId
        );

        if (!reset) {
          return yield* busyFor(request);
        }
      }

      if (request.mode === "steer" && !needsOwnRun(request)) {
        const steered = yield* pi.steerAsBrain({
          threadId: request.childThreadId,
          requestId: request.requestId,
          text: request.message,
        });

        if (Option.isSome(steered)) {
          return sent("steered");
        }
      }

      const reserved = yield* reserveSlot(request.childThreadId);
      const admitted = yield* pi
        .submitAsBrain({
          threadId: request.childThreadId,
          requestId: request.requestId,
          text: request.message,
          outputSchema: request.outputSchema,
          whenBusy: needsOwnRun(request) ? "refuse" : "queue",
        })
        .pipe(
          Effect.tapError(() =>
            reserved ? releaseSlot(request.childThreadId) : Effect.void
          )
        );

      if (Option.isNone(admitted)) {
        return yield* busyFor(request);
      }

      return sent(
        deliveryOf(needsOwnRun(request) || admitted.value.startsRun, restarted)
      );
    });

    const sendChecked = Effect.fn("SubagentOperations.sendChecked")(function* (
      request: SendToSubagentRequest
    ) {
      const child = yield* ownedChild(
        request.callerThreadId,
        request.childThreadId
      );

      if (child.archived) {
        return yield* new SubagentArchived({ threadId: request.childThreadId });
      }

      yield* readOnlyReach(
        "send",
        request.callerThreadId,
        child,
        request.childThreadId
      );

      return yield* child.workspace._tag === "HandFolder"
        ? sendToHand(request, child, child.workspace)
        : sendHere(request, child);
    });

    const send = (request: SendToSubagentRequest) =>
      sendChecked(request).pipe(
        Effect.catchTags({
          ThreadNotOpen: unavailable("send", true),
          NotOnHand: unavailable("send", false),
          HandChoosesModel: unavailable("send", false),
          NoModelConfigured: unavailable("send", false),
          ModelUnresolved: unavailable("send", false),
          PiDurableError: unavailable("send", true),
          ConsistencyTimeout: unavailable("send", true),
          CommandIdReused: unavailable("send", false),
          Forbidden: unavailable("send", false),
        }),
        Effect.catchDefect(unavailable("send", false))
      );

    const listChecked = Effect.fn("SubagentOperations.listChecked")(function* (
      callerThreadId: ThreadId
    ) {
      const detail = yield* detailOf(callerThreadId);

      return yield* Option.match(detail, {
        onNone: () => Effect.succeed<ReadonlyArray<SubagentSummary>>([]),
        onSome: (view) =>
          Effect.forEach(view.children, (line) =>
            Effect.map(sideFor(line.threadId, line.thread), (onHand) =>
              summaryOf(
                line.threadId,
                line.thread,
                view.descendantRequests,
                onHand
              )
            )
          ),
      });
    });

    const list = (callerThreadId: ThreadId) =>
      listChecked(callerThreadId).pipe(
        Effect.catchTags({
          ConsistencyTimeout: unavailable("list", true),
        }),
        Effect.catchDefect(unavailable("list", false))
      );

    const outputOf = Effect.fn("SubagentOperations.outputOf")(function* (
      child: ThreadRecord,
      childThreadId: ThreadId
    ) {
      if (Option.isNone(child.run.runId)) {
        return NO_RUN_OUTCOME;
      }

      if (child.workspace._tag === "HandFolder") {
        const hands = yield* handAccess.hands;

        return yield* hands
          .outcomeOf(childThreadId, child.run.runId.value)
          .pipe(
            Effect.catchTag(["ThreadNotOpen", "NotOnHand"], () =>
              Effect.succeed(NO_RUN_OUTCOME)
            )
          );
      }

      const pi = yield* harnessAccess.harness;

      return yield* pi
        .readOutcome(childThreadId, child.run.runId.value)
        .pipe(
          Effect.catchTag("ThreadNotOpen", () => Effect.succeed(NO_RUN_OUTCOME))
        );
    });

    const acknowledgeRead = Effect.fn("SubagentOperations.acknowledgeRead")(
      function* (
        request: InspectSubagentRequest,
        child: ThreadRecord,
        outcome: RunOutcomeSummary
      ) {
        if (
          (Option.isNone(outcome.summary) && Option.isNone(outcome.result)) ||
          !SETTLED_ACTIVITIES.has(child.run.activity) ||
          Option.isNone(child.run.runId)
        ) {
          return;
        }

        const pi = yield* harnessAccess.harness;
        const runId = child.run.runId.value;

        yield* pi
          .withdrawSettlementWake(
            request.callerThreadId,
            request.childThreadId,
            runId
          )
          .pipe(
            Effect.catchTags({
              ThreadNotOpen: (cause) =>
                Effect.logWarning("could not withdraw a read wake", cause),
              PiDurableError: (cause) =>
                Effect.logWarning("could not withdraw a read wake", cause),
            }),
            Effect.annotateLogs({
              threadId: request.callerThreadId,
              childThreadId: request.childThreadId,
              runId,
            })
          );
      }
    );

    const inspectChecked = Effect.fn("SubagentOperations.inspectChecked")(
      function* (request: InspectSubagentRequest) {
        const child = yield* ownedChild(
          request.callerThreadId,
          request.childThreadId
        );
        const detail = yield* detailOf(request.childThreadId);
        const requests = Option.match(detail, {
          onNone: (): ReadonlyArray<ApprovalLine> => [],
          onSome: (view) => view.approvals,
        });
        const outcome = request.includeOutput
          ? yield* outputOf(child, request.childThreadId)
          : NO_RUN_OUTCOME;

        yield* acknowledgeRead(request, child, outcome);

        return {
          subagent: summaryOf(
            request.childThreadId,
            child,
            requests,
            yield* sideFor(request.childThreadId, child)
          ),
          output: Option.map(outcome.summary, (summary): SubagentOutput => ({
            text: summary.text,
            from: summary.from,
          })),
          result: outcome.result,
          resultMissing: outcome.resultMissing,
        } satisfies SubagentInspection;
      }
    );

    const inspect = (request: InspectSubagentRequest) =>
      inspectChecked(request).pipe(
        Effect.catchTags({
          ConsistencyTimeout: unavailable("inspect", true),
          PiDurableError: unavailable("inspect", true),
        }),
        Effect.catchDefect(unavailable("inspect", false))
      );

    const stopChecked = Effect.fn("SubagentOperations.stopChecked")(function* (
      request: StopSubagentRequest
    ) {
      const child = yield* ownedChild(
        request.callerThreadId,
        request.childThreadId
      );
      const stopped = Effect.fnUntraced(function* (
        alreadyStopped: boolean,
        alreadyAsked: boolean
      ) {
        return {
          childThreadId: request.childThreadId,
          title: child.title,
          alreadyStopped,
          alreadyAsked,
          onHand: yield* sideNow(request.childThreadId, child),
          hand: Option.map(
            handFolderOf(child.workspace),
            (place) => place.hand
          ),
        } satisfies SubagentStopDetails;
      });

      if (!isLive(child)) {
        return yield* stopped(true, false);
      }

      if (stopAsked(child)) {
        return yield* stopped(false, true);
      }

      return yield* access
        .run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads
              .send(
                new RequestSubagentStop({
                  threadId: request.childThreadId,
                  parentThreadId: request.callerThreadId,
                  reason: request.reason,
                }),
                { commandId: request.commandId }
              )
              .pipe(asSystem("subagent-stop"));
          })
        )
        .pipe(
          Effect.andThen(stopped(false, false)),
          Effect.catchTags({
            ThreadArchivedError: () => stopped(true, false),
            ThreadNotFound: () =>
              Effect.fail(
                new SubagentNotFound({ threadId: request.childThreadId })
              ),
          })
        );
    });

    const stop = (request: StopSubagentRequest) =>
      stopChecked(request).pipe(
        Effect.catchTags({
          CommandIdReused: unavailable("stop", false),
        }),
        Effect.catchDefect(unavailable("stop", false))
      );

    const queuedRecordOf = Effect.fn("SubagentOperations.queuedRecordOf")(
      function* (item: number) {
        const pi = yield* harnessAccess.harness;
        const id = piSubmissionId(item);

        if (Option.isNone(id)) {
          return Option.none();
        }

        return yield* durable("queued-submission", async (context) => {
          const found = await pi.harness.submission(id.value, context);

          if (found === undefined) {
            return Option.none();
          }

          const record = await found.status(context);

          return Option.some({
            conversationId: record.conversationId,
            input: record.type === "input",
            status: record.status,
            requestId: Option.fromUndefinedOr(record.requestId),
          });
        });
      }
    );

    const queuedMessagesOf = Effect.fn("SubagentOperations.queuedMessagesOf")(
      function* (childThreadId: ThreadId) {
        const pi = yield* harnessAccess.harness;
        const rows = yield* pi.listQueued(childThreadId);

        return yield* Effect.forEach(rows, (row) =>
          Effect.map(
            row.from === "brain"
              ? Effect.map(queuedRecordOf(row.submissionId), (record) =>
                  Option.flatMap(record, (found) => found.requestId)
                )
              : Effect.succeedNone,
            (requestId): QueuedMessage => ({
              item: row.submissionId,
              owner: queuedOwnerOf(row, requestId),
              mode: row.mode,
              text: row.text,
            })
          )
        );
      }
    );

    const goneOutcomeOf = Effect.fn("SubagentOperations.goneOutcomeOf")(
      function* (childThreadId: ThreadId, item: number) {
        const pi = yield* harnessAccess.harness;
        const conversationId = yield* pi.conversationOf(childThreadId);
        const record = yield* queuedRecordOf(item);

        if (
          Option.isNone(record) ||
          record.value.conversationId !== conversationId ||
          !record.value.input ||
          record.value.status === "queued"
        ) {
          return "not_found" satisfies SubagentQueueOutcome;
        }

        return record.value.status === "placed"
          ? ("already_placed" satisfies SubagentQueueOutcome)
          : ("settled" satisfies SubagentQueueOutcome);
      }
    );

    const requeued = Effect.fn("SubagentOperations.requeued")(function* (
      childThreadId: ThreadId,
      command: QueueEdit,
      steer: boolean
    ) {
      const pi = yield* harnessAccess.harness;

      if (steer) {
        const steered = yield* pi.steerAsBrain({
          threadId: childThreadId,
          requestId: command.requestId,
          text: command.text,
        });

        if (Option.isSome(steered)) {
          return steered;
        }
      }

      const reserved = steer ? yield* reserveSlot(childThreadId) : false;
      const admitted = yield* pi
        .submitAsBrain({
          threadId: childThreadId,
          requestId: command.requestId,
          text: command.text,
          outputSchema: Option.none(),
          whenBusy: "queue",
        })
        .pipe(
          Effect.tapError(() =>
            reserved ? releaseSlot(childThreadId) : Effect.void
          )
        );

      return Option.map(admitted, (message) => message.submissionId);
    });

    const editQueued = Effect.fn("SubagentOperations.editQueued")(function* (
      child: ThreadRecord,
      childThreadId: ThreadId,
      target: QueuedMessage,
      command: QueueEdit
    ) {
      if (child.archived) {
        return yield* new SubagentArchived({ threadId: childThreadId });
      }

      const id = piSubmissionId(command.item);

      if (!isLive(child) || Option.isNone(id)) {
        return unnumbered(isLive(child) ? "not_found" : "idle");
      }

      const pi = yield* harnessAccess.harness;
      const steer = target.mode === "steer";
      const reserved = steer ? false : yield* reserveSlot(childThreadId);
      const release = reserved ? releaseSlot(childThreadId) : Effect.void;
      const withdrawn = yield* pi
        .withdrawQueued(childThreadId, id.value)
        .pipe(Effect.tapError(() => release));

      if (withdrawn !== "aborted") {
        yield* release;

        return unnumbered(withdrawn);
      }

      const unsent = (
        error: ThreadNotOpen | NoModelConfigured | PiDurableError | CapacityFull
      ) =>
        Effect.as(
          Effect.logWarning(
            "subagent queue edit withdrew a message and could not queue its new text",
            error
          ).pipe(
            Effect.annotateLogs({
              event: "subagent.queue_edit_unsent",
              childThreadId,
              submissionId: command.item,
              requestId: command.requestId,
            })
          ),
          unnumbered("edit_unsent")
        );

      return yield* requeued(childThreadId, command, steer).pipe(
        Effect.map((newItem): QueueChanged => ({ outcome: "edited", newItem })),
        Effect.tapError(() => release),
        Effect.catchTags({
          ThreadNotOpen: unsent,
          NoModelConfigured: unsent,
          PiDurableError: unsent,
          CapacityFull: unsent,
        })
      );
    });

    const changeQueued = Effect.fn("SubagentOperations.changeQueued")(
      function* (
        child: ThreadRecord,
        childThreadId: ThreadId,
        target: QueuedMessage,
        command: QueueChange
      ) {
        if (command._tag === "Edit") {
          return yield* editQueued(child, childThreadId, target, command);
        }

        const pi = yield* harnessAccess.harness;
        const id = piSubmissionId(command.item);

        if (Option.isNone(id)) {
          return unnumbered("not_found");
        }

        if (command._tag === "Withdraw") {
          const withdrawn = yield* pi.withdrawQueued(childThreadId, id.value);

          return unnumbered(withdrawn === "aborted" ? "withdrawn" : withdrawn);
        }

        return unnumbered(yield* pi.promoteQueued(childThreadId, id.value));
      }
    );

    const queueChecked = Effect.fn("SubagentOperations.queueChecked")(
      function* (request: QueueSubagentRequest) {
        const { command, childThreadId } = request;
        const child = yield* ownedChild(request.callerThreadId, childThreadId);
        const before = yield* queuedMessagesOf(childThreadId);
        const resultOf = (
          outcome: SubagentQueueOutcome,
          queue: ReadonlyArray<QueuedMessage>,
          target: Option.Option<QueuedMessage>,
          newItem: Option.Option<number> = Option.none()
        ): SubagentQueueResult => ({
          childThreadId,
          title: child.title,
          working: isLive(child),
          outcome,
          queue,
          target,
          newItem,
        });

        if (command._tag === "List") {
          return resultOf("listed", before, Option.none());
        }

        const target = Option.fromUndefinedOr(
          before.find((message) => message.item === command.item)
        );

        if (Option.isNone(target)) {
          const gone = yield* goneOutcomeOf(childThreadId, command.item);

          return resultOf(gone, before, Option.none());
        }

        if (command._tag === "Read") {
          return resultOf("read", before, target);
        }

        if (command._tag === "Edit" || command._tag === "Promote") {
          yield* readOnlyReach(
            "queue",
            request.callerThreadId,
            child,
            childThreadId
          );
        }

        const changed =
          target.value.owner === "parent"
            ? yield* changeQueued(child, childThreadId, target.value, command)
            : unnumbered("not_yours");

        yield* Effect.logInfo("subagent queue answered").pipe(
          Effect.annotateLogs({
            event: "subagent.queue_answered",
            threadId: request.callerThreadId,
            childThreadId,
            action: command._tag,
            submissionId: command.item,
            outcome: changed.outcome,
            owner: target.value.owner,
          })
        );

        const after =
          changed.outcome === "not_yours"
            ? before
            : yield* queuedMessagesOf(childThreadId);

        return resultOf(changed.outcome, after, target, changed.newItem);
      }
    );

    const queue = (request: QueueSubagentRequest) =>
      queueChecked(request).pipe(
        Effect.catchTags({
          ThreadNotOpen: unavailable("queue", true),
          PiDurableError: unavailable("queue", true),
        }),
        Effect.catchDefect(unavailable("queue", false))
      );

    const approvalState = (approvalId: ApprovalId) =>
      access.run(
        Effect.gen(function* () {
          const approvals = yield* Approval;

          return yield* approvals.get(approvalId);
        })
      );

    const replyChecked = Effect.fn("SubagentOperations.replyChecked")(
      function* (request: ReplyToQuestionRequest) {
        const { approvalId, callerThreadId } = request;
        const approval = yield* approvalState(approvalId);

        if (approval._tag === "Absent") {
          return yield* new QuestionNotFound({ approvalId });
        }

        if (approval.kind !== "question") {
          return yield* new NotAQuestion({ approvalId, kind: approval.kind });
        }

        const asker = recordOf(yield* threadState(approval.threadId));

        if (
          Option.isNone(asker) ||
          !Option.contains(parentOf(asker.value), callerThreadId)
        ) {
          return yield* new QuestionNotYours({
            approvalId,
            threadId: approval.threadId,
            callerThreadId,
          });
        }

        yield* readOnlyReach(
          "reply",
          callerThreadId,
          asker.value,
          approval.threadId
        );

        if (approval.status !== "pending") {
          return yield* new QuestionSettled({
            approvalId,
            status: approval.status,
          });
        }

        if (!withParent(approval)) {
          return yield* new QuestionWithUser({ approvalId });
        }

        yield* access
          .run(
            Effect.gen(function* () {
              const approvals = yield* Approval;

              yield* approvals
                .send(
                  new AnswerApproval({
                    approvalId,
                    answer: {
                      _tag: "question",
                      decision: "answer",
                      text: request.answer,
                      reason: Option.none(),
                      answers: Option.none(),
                    },
                    decider: Option.some({
                      _tag: "ParentThread",
                      threadId: callerThreadId,
                    }),
                  }),
                  { commandId: request.commandId }
                )
                .pipe(asSystem("subagent-reply"));
            })
          )
          .pipe(
            Effect.catchTags({
              ApprovalNotFound: () =>
                Effect.fail(new QuestionNotFound({ approvalId })),
              AlreadySettled: (settled) =>
                settled.status === "pending"
                  ? Effect.fail(new QuestionWithUser({ approvalId }))
                  : Effect.fail(
                      new QuestionSettled({
                        approvalId,
                        status: settled.status,
                      })
                    ),
              InvalidDecision: (invalid) =>
                invalid.reason === "route_mismatch"
                  ? Effect.fail(new QuestionWithUser({ approvalId }))
                  : unavailable("reply", false)(invalid),
            })
          );

        return {
          approvalId,
          childThreadId: approval.threadId,
        } satisfies SubagentReplyDetails;
      }
    );

    const reply = (request: ReplyToQuestionRequest) =>
      replyChecked(request).pipe(
        Effect.catchTags({
          CommandIdReused: unavailable("reply", false),
          Forbidden: unavailable("reply", false),
        }),
        Effect.catchDefect(unavailable("reply", false))
      );

    const routeOf = Effect.fn("SubagentOperations.routeOf")(function* (
      child: ThreadRecord,
      parentThreadId: ThreadId
    ) {
      if (Option.isSome(child.origin)) {
        return "parent" satisfies ApprovalRoute;
      }

      const parent = yield* threadState(parentThreadId);

      return parentAcceptsWake(Option.some(parent))
        ? ("parent" satisfies ApprovalRoute)
        : ("user" satisfies ApprovalRoute);
    });

    const recordQuestion = (
      request: AskParentRequest,
      child: ThreadRecord,
      parentThreadId: ThreadId,
      rootThreadId: ThreadId,
      route: ApprovalRoute
    ) =>
      access.run(
        Effect.gen(function* () {
          const approvals = yield* Approval;

          yield* approvals
            .send(
              new RequestApproval({
                approvalId: request.approvalId,
                threadId: request.threadId,
                parentThreadId: Option.some(parentThreadId),
                rootThreadId,
                origin: child.origin,
                route,
                payload: {
                  _tag: "question",
                  question: request.question,
                  options: request.options,
                  reasonFor: [],
                  questions: request.questions,
                  blocking: true,
                },
              }),
              { commandId: questionCommandIdOf(request.approvalId) }
            )
            .pipe(
              Effect.catchTag("ApprovalExists", () =>
                Effect.logDebug("the question was already recorded")
              )
            );

          const stored = yield* approvals.get(request.approvalId);

          return stored._tag === "Requested" ? stored.route : route;
        })
      );

    const withdrawQuestion = (approvalId: ApprovalId) =>
      access
        .run(
          Effect.gen(function* () {
            const approvals = yield* Approval;

            yield* approvals.send(
              new CancelApproval({ approvalId, reason: "superseded" })
            );
          })
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "could not withdraw an undelivered question",
              cause
            )
          )
        );

    const askParentChecked = Effect.fn("SubagentOperations.askParentChecked")(
      function* (request: AskParentRequest) {
        const child = recordOf(yield* threadState(request.threadId));
        const lineage = Option.flatMap(child, (thread) => thread.lineage);

        if (Option.isNone(child) || Option.isNone(lineage)) {
          return yield* new NoParentThread({ threadId: request.threadId });
        }

        const { parentThreadId, rootThreadId } = lineage.value;
        const wanted = yield* routeOf(child.value, parentThreadId);
        const route = yield* recordQuestion(
          request,
          child.value,
          parentThreadId,
          rootThreadId,
          wanted
        );

        if (route === "parent" && Option.isNone(child.value.origin)) {
          const pi = yield* harnessAccess.harness;

          yield* pi
            .deliverNote({
              threadId: parentThreadId,
              requestId: RequestId.make(
                questionCommandIdOf(request.approvalId)
              ),
              note: {
                _tag: "Question",
                childThreadId: request.threadId,
                approvalId: request.approvalId,
                title: child.value.title,
                question: request.question,
                options: request.options,
                questions: request.questions,
              },
              wake: true,
            })
            .pipe(Effect.tapError(() => withdrawQuestion(request.approvalId)));
        }

        yield* Effect.logInfo("subagent.question_routed").pipe(
          Effect.annotateLogs({
            threadId: request.threadId,
            parentThreadId,
            approvalId: request.approvalId,
            route,
          })
        );

        return { route };
      }
    );

    const askParent = (request: AskParentRequest) =>
      askParentChecked(request).pipe(
        Effect.catchTags({
          CommandIdReused: unavailable("ask_parent", false),
          InvalidRoute: unavailable("ask_parent", false),
          ThreadNotOpen: unavailable("ask_parent", true),
          PiDurableError: unavailable("ask_parent", true),
        }),
        Effect.catchDefect(unavailable("ask_parent", false))
      );

    const levelsOf = (spec: ModelSpec) =>
      Effect.map(
        knownLevelsOf(spec),
        Option.getOrElse(() => [])
      );

    const peerChoice = (spec: ModelSpec, favorites: ReadonlyArray<ModelSpec>) =>
      catalog.check(spec).pipe(
        Effect.map((availability) =>
          availability._tag === "OnPeer"
            ? Option.some<ModelChoice>({
                spec,
                label: Option.none(),
                thinkingLevels: [],
                favorite: isFavorite(favorites, spec),
                peer: Option.some<BrainId>(availability.brainId),
              })
            : Option.none<ModelChoice>()
        )
      );

    const lacksCredential = ({ account }: ConnectedLine) =>
      Option.match(
        Option.fromUndefinedOr(
          [...account.availableModels, ...account.enabledModels][0]
        ),
        {
          onNone: () => Effect.succeed(false),
          onSome: (spec) =>
            registry.resolve(spec).pipe(
              Effect.as(false),
              Effect.catchTag("ModelRefused", (refused) =>
                Effect.succeed(
                  refused.reason === "no_credential" ||
                    refused.reason === "refused_credential"
                )
              )
            ),
        }
      );

    const listModelsChecked = Effect.fn("SubagentOperations.listModelsChecked")(
      function* (callerThreadId: ThreadId) {
        const view = yield* access.run(
          Effect.gen(function* () {
            const settings = yield* SettingsView;

            return yield* settings.get(BRAIN_KEY);
          })
        );
        const settings = yield* brainSettings;
        const caller = recordOf(yield* threadState(callerThreadId));
        const lines = Option.match(view, {
          onNone: (): ReadonlyArray<ProviderLine> => [],
          onSome: (found) => found.providers,
        });
        const now = yield* DateTime.now;
        const keyless = yield* Effect.filter(
          unblockedLinesOf(lines, now),
          lacksCredential
        );
        const standing = providerStandingOf(
          lines,
          now,
          keyless.map((entry) => entry.line.accountId)
        );
        const local = localModelsOf(standing.open.map((entry) => entry.line));
        const favorites = settings.favoriteModels;
        const localChoices = yield* Effect.forEach(local, (model) =>
          Effect.map(levelsOf(model.spec), (thinkingLevels): ModelChoice => ({
            spec: model.spec,
            label: Option.some(model.label),
            thinkingLevels,
            favorite: isFavorite(favorites, model.spec),
            peer: Option.none(),
          }))
        );
        const localBases = new Set<string>(local.map((model) => model.spec));
        const elsewhere = [
          ...new Set([...favorites, ...Option.toArray(settings.lastUsedModel)]),
        ].filter((spec) => !localBases.has(baseSpecOf(spec)));
        const peerChoices = yield* Effect.forEach(elsewhere, (spec) =>
          peerChoice(spec, favorites)
        );

        return {
          models: [...localChoices, ...peerChoices.flatMap(Option.toArray)],
          currentModel: Option.flatMap(caller, (thread) => thread.model),
          lastUsedModel: settings.lastUsedModel,
          unavailable: standing.unavailable,
        } satisfies ModelListing;
      }
    );

    const listModels = (callerThreadId: ThreadId) =>
      listModelsChecked(callerThreadId).pipe(
        Effect.catchTags({
          ConsistencyTimeout: unavailable("list_models", true),
        }),
        Effect.catchDefect(unavailable("list_models", false))
      );

    const listLocationsChecked = Effect.fn(
      "SubagentOperations.listLocationsChecked"
    )(function* (callerThreadId: ThreadId) {
      yield* handAccess.hands;

      const caller = recordOf(yield* threadState(callerThreadId));

      if (Option.isNone(caller)) {
        return yield* unavailable(
          "list_locations",
          false
        )(new ThreadNotFound({ threadId: callerThreadId }));
      }

      const { projectId } = caller.value;
      const project = yield* projectState(caller.value);
      const settings = yield* brainSettings;
      const hands = yield* handRegistry.listFresh;

      return {
        here: {
          name: Option.orElse(settings.name, () => Option.some(config.name)),
          root: isScratchProject(project)
            ? Option.none()
            : projectRootOf(project),
        },
        hands: hands.map(({ name, hand }): HandLocation => ({
          name,
          title: hand.title,
          folder: handFolderFor(hand, projectId),
          status: hand.status,
          readiness: handReadinessOf(hand.status),
        })),
      } satisfies SubagentLocationsDetails;
    });

    const listLocations = (callerThreadId: ThreadId) =>
      listLocationsChecked(callerThreadId).pipe(
        Effect.catchDefect(unavailable("list_locations", false))
      );

    return SubagentOperations.of({
      spawn,
      send,
      list,
      inspect,
      stop,
      reply,
      askParent,
      listModels,
      listLocations,
      queue,
    });
  })
);

export interface RolePassCounts {
  readonly changed: number;
  readonly unchanged: number;
  readonly skipped: number;
  readonly failed: number;
}

type RolePassOutcome = RoleRebound | "skipped" | "failed";

const rebindThread = Effect.fn("RolePass.rebindThread")(function* (
  threadId: ThreadId
) {
  const access = yield* DomainAccess;
  const pi = yield* PiHarness;
  const read = yield* access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;
      const projects = yield* Project;
      const thread = recordOf(yield* threads.get(threadId));

      if (Option.isNone(thread)) {
        return Option.none<readonly [ThreadRecord, ProjectState]>();
      }

      const project = yield* projects.get(thread.value.projectId);

      return Option.some([thread.value, project] as const);
    })
  );

  if (Option.isNone(read) || read.value[0].archived) {
    return "skipped" satisfies RolePassOutcome;
  }

  const [thread, project] = read.value;

  return yield* pi.rebindRole({
    threadId,
    role: threadRoleOf(thread.lineage, isScratchProject(project)),
    origin: thread.origin,
    projectTitle: projectTitleOf(project),
    heldByPlanMode: Option.isSome(thread.heldByPlanMode),
  });
});

export const rebindThreadRoles = Effect.gen(function* () {
  const pi = yield* PiHarness;
  const index = yield* durable(
    "thread-index",
    async (context) => await pi.harness.snapshot(ThreadIndexDoc, context)
  );
  const threadIds = Object.keys(index?.items ?? {}).flatMap((key) =>
    Option.toArray(decodeThreadId(key))
  );
  const outcomes = yield* Effect.forEach(threadIds, (threadId) =>
    rebindThread(threadId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not give a thread its role", cause).pipe(
          Effect.annotateLogs({ threadId }),
          Effect.as<RolePassOutcome>("failed")
        )
      )
    )
  );
  const count = (outcome: RolePassOutcome) =>
    outcomes.filter((one) => one === outcome).length;
  const counts = {
    changed: count("changed"),
    unchanged: count("unchanged"),
    skipped: count("skipped"),
    failed: count("failed"),
  } satisfies RolePassCounts;

  yield* Effect.logInfo("thread roles bound").pipe(Effect.annotateLogs(counts));

  return counts;
});
