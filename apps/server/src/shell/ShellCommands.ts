import { hasLiveChildren } from "@cairn/client-logic/SubagentTally";
import {
  effectiveSnoozed,
  hasQueuedTurnStart,
} from "@cairn/client-logic/ThreadSettled";
import {
  CommandId,
  DisplayText,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@cairn/protocol/Ids";
import { ThinkingLevel } from "@cairn/protocol/Models";
import { RuntimeMode } from "@cairn/protocol/Policy";
import {
  BARE_ROW_FIELDS,
  ProjectShell,
  ThreadShell,
} from "@cairn/protocol/Shell";
import { ShellCommand } from "@cairn/protocol/ShellCommands";
import { ThreadLineage } from "@cairn/protocol/Subagents";
import { Array as Arr, DateTime, Match, Option, Result, Schema } from "effect";

import type { ProjectRow } from "../projects/Projects.ts";
import { isLiveThread } from "./ThreadRows.ts";
import type { ThreadRow } from "./ThreadRows.ts";

export const ProjectRegister = Schema.TaggedStruct("ProjectRegister", {
  commandId: CommandId,
  projectId: ProjectId,
  kind: ProjectShell.fields.kind,
  title: DisplayText.check(Schema.isMinLength(1)),
  workspaceRoot: TrimmedNonEmptyString,
  repository: ProjectShell.fields.repository,
});

export const ThreadCreate = Schema.TaggedStruct("ThreadCreate", {
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: DisplayText,
  provider: TrimmedNonEmptyString,
  modelId: TrimmedNonEmptyString,
  thinkingLevel: ThinkingLevel,
  runtimeMode: RuntimeMode,
  branch: ThreadShell.fields.branch,
  worktreePath: ThreadShell.fields.worktreePath,
  lineage: Schema.optionalKey(Schema.OptionFromNullOr(ThreadLineage)),
  projectThread: Schema.optionalKey(
    Schema.Struct({ replaces: Schema.OptionFromNullOr(ThreadId) })
  ),
});

const patchField = <S extends Schema.Top>(schema: S) =>
  Schema.OptionFromOptionalKey(schema);

export const ThreadActivityPatch = Schema.Struct({
  activity: patchField(ThreadShell.fields.activity),
  activeRunId: patchField(ThreadShell.fields.activeRunId),
  latestRunRequestedAt: patchField(ThreadShell.fields.latestRunRequestedAt),
  latestRunStartedAt: patchField(ThreadShell.fields.latestRunStartedAt),
  latestRunCompletedAt: patchField(ThreadShell.fields.latestRunCompletedAt),
  queueLength: patchField(ThreadShell.fields.queueLength),
  lastError: patchField(ThreadShell.fields.lastError),
  lastErrorClass: patchField(ThreadShell.fields.lastErrorClass),
  usageLimitResetAt: patchField(ThreadShell.fields.usageLimitResetAt),
  waitingFor: patchField(ThreadShell.fields.waitingFor),
  pendingRuntimeRequest: patchField(ThreadShell.fields.pendingRuntimeRequest),
  pendingCount: patchField(ThreadShell.fields.pendingCount),
  latestVisibleMessage: patchField(ThreadShell.fields.latestVisibleMessage),
  latestUserMessageAt: patchField(ThreadShell.fields.latestUserMessageAt),
  provider: patchField(ThreadShell.fields.provider),
  modelId: patchField(ThreadShell.fields.modelId),
  thinkingLevel: patchField(ThreadShell.fields.thinkingLevel),
  runtimeMode: patchField(ThreadShell.fields.runtimeMode),
  spend: patchField(ThreadShell.fields.spend),
  subagents: patchField(ThreadShell.fields.subagents),
  goal: patchField(ThreadShell.fields.goal),
});

export type ThreadActivityPatch = typeof ThreadActivityPatch.Type;

export const emptyActivityPatch: ThreadActivityPatch = {
  activity: Option.none(),
  activeRunId: Option.none(),
  latestRunRequestedAt: Option.none(),
  latestRunStartedAt: Option.none(),
  latestRunCompletedAt: Option.none(),
  queueLength: Option.none(),
  lastError: Option.none(),
  lastErrorClass: Option.none(),
  usageLimitResetAt: Option.none(),
  waitingFor: Option.none(),
  pendingRuntimeRequest: Option.none(),
  pendingCount: Option.none(),
  latestVisibleMessage: Option.none(),
  latestUserMessageAt: Option.none(),
  provider: Option.none(),
  modelId: Option.none(),
  thinkingLevel: Option.none(),
  runtimeMode: Option.none(),
  spend: Option.none(),
  subagents: Option.none(),
  goal: Option.none(),
};

export const ThreadActivityUpdate = Schema.TaggedStruct(
  "ThreadActivityUpdate",
  {
    commandId: CommandId,
    threadId: ThreadId,
    patch: ThreadActivityPatch,
  }
);

export const ThreadWorkspaceUpdate = Schema.TaggedStruct(
  "ThreadWorkspaceUpdate",
  {
    commandId: CommandId,
    threadId: ThreadId,
    branch: ThreadShell.fields.branch,
    worktreePath: ThreadShell.fields.worktreePath,
  }
);

export const ThreadAutoSettle = Schema.TaggedStruct("ThreadAutoSettle", {
  commandId: CommandId,
  threadId: ThreadId,
  snapshotAt: Schema.DateTimeUtc,
  settledAt: Schema.DateTimeUtc,
});

export const ThreadSnoozeExpire = Schema.TaggedStruct("ThreadSnoozeExpire", {
  commandId: CommandId,
  threadId: ThreadId,
  snoozedUntil: Schema.DateTimeUtc,
});

export const ThreadMessageSent = Schema.TaggedStruct("ThreadMessageSent", {
  commandId: CommandId,
  threadId: ThreadId,
});

export const ServerShellCommand = Schema.Union([
  ...ShellCommand.members,
  ProjectRegister,
  ThreadCreate,
  ThreadActivityUpdate,
  ThreadWorkspaceUpdate,
  ThreadAutoSettle,
  ThreadSnoozeExpire,
  ThreadMessageSent,
]);

export type ServerShellCommand = typeof ServerShellCommand.Type;

export const ShellEventType = Schema.Literals([
  "project.created",
  "project.updated",
  "project.deleted",
  "thread.created",
  "thread.renamed",
  "thread.settled",
  "thread.unsettled",
  "thread.snoozed",
  "thread.unsnoozed",
  "thread.pinned",
  "thread.unpinned",
  "thread.visited",
  "thread.marked-unread",
  "thread.auto-settle-set",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.activity-updated",
  "thread.workspace-updated",
]);

export type ShellEventType = typeof ShellEventType.Type;

export const AggregateKind = Schema.Literals(["project", "thread"]);

export type PlannedShellEvent =
  | {
      readonly aggregateKind: "project";
      readonly aggregateId: ProjectId;
      readonly type: ShellEventType;
    }
  | {
      readonly aggregateKind: "thread";
      readonly aggregateId: ThreadId;
      readonly type: ShellEventType;
    };

export interface ShellPlan {
  readonly events: Arr.NonEmptyReadonlyArray<PlannedShellEvent>;
  readonly projects: ReadonlyArray<ProjectRow>;
  readonly threads: ReadonlyArray<ThreadRow>;
}

export class ShellTargetNotFound extends Schema.TaggedError<ShellTargetNotFound>()(
  "ShellTargetNotFound",
  {
    message: Schema.String,
    commandType: Schema.String,
    resource: Schema.Literals(["project", "thread"]),
    id: Schema.String,
  }
) {}

export class ProjectWorkspaceConflictError extends Schema.TaggedError<ProjectWorkspaceConflictError>()(
  "ProjectWorkspaceConflictError",
  {
    message: Schema.String,
    workspaceRoot: Schema.String,
    conflictingProjectId: ProjectId,
  }
) {}

export class ShellCommandInvalid extends Schema.TaggedError<ShellCommandInvalid>()(
  "ShellCommandInvalid",
  {
    message: Schema.String,
    commandType: Schema.String,
    field: Schema.OptionFromNullOr(Schema.String),
  }
) {}

export class ShellCommandConflict extends Schema.TaggedError<ShellCommandConflict>()(
  "ShellCommandConflict",
  {
    message: Schema.String,
    commandType: Schema.String,
    reason: Schema.Literals(["thread_busy", "stale_state"]),
  }
) {}

export const ShellCommandRejection = Schema.Union([
  ShellTargetNotFound,
  ProjectWorkspaceConflictError,
  ShellCommandInvalid,
  ShellCommandConflict,
]);

export type ShellCommandRejection = typeof ShellCommandRejection.Type;

export interface ShellCommandState {
  readonly now: DateTime.Utc;
  readonly project: Option.Option<ProjectRow>;
  readonly workspaceOwner: Option.Option<ProjectRow>;
  readonly thread: Option.Option<ThreadRow>;
  readonly projectThreads: ReadonlyArray<ThreadRow>;
  readonly projectThread: Option.Option<ThreadRow>;
}

export interface ShellCommandTargets {
  readonly projectId: Option.Option<ProjectId>;
  readonly workspaceRoot: Option.Option<string>;
  readonly threadId: Option.Option<ThreadId>;
  readonly projectThreads: boolean;
  readonly threadProject: boolean;
  readonly projectThread: boolean;
}

const commandType = (command: ServerShellCommand) => command._tag;

export const projectIdFor = (commandId: CommandId) =>
  ProjectId.make(`prj_${commandId.replaceAll("-", "")}`);

export const normalizeWorkspaceRoot = (
  input: string
): Option.Option<string> => {
  if (!input.startsWith("/")) {
    return Option.none();
  }

  const segments = input.slice(1).split("/");

  if (segments.at(-1) === "") {
    segments.pop();
  }

  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === ".."
    )
  ) {
    return Option.none();
  }

  return Option.some(`/${segments.join("/")}`);
};

const folderName = (workspaceRoot: string) =>
  workspaceRoot.split("/").findLast((segment) => segment.length > 0) ??
  workspaceRoot;

const threadTarget = (command: {
  readonly threadId: ThreadId;
}): ShellCommandTargets => ({
  projectId: Option.none(),
  workspaceRoot: Option.none(),
  threadId: Option.some(command.threadId),
  projectThreads: false,
  threadProject: false,
  projectThread: false,
});

const markedThreadTarget = (command: {
  readonly threadId: ThreadId;
}): ShellCommandTargets => ({
  ...threadTarget(command),
  threadProject: true,
});

export const commandTargets = (
  command: ServerShellCommand
): ShellCommandTargets => {
  const none: ShellCommandTargets = {
    projectId: Option.none(),
    workspaceRoot: Option.none(),
    threadId: Option.none(),
    projectThreads: false,
    threadProject: false,
    projectThread: false,
  };

  return Match.valueTags(command, {
    ProjectCreate: (create) => ({
      ...none,
      projectId: Option.some(projectIdFor(create.commandId)),
      workspaceRoot: normalizeWorkspaceRoot(create.workspaceRoot),
    }),
    ProjectRegister: (register) => ({
      ...none,
      projectId: Option.some(register.projectId),
      workspaceRoot: normalizeWorkspaceRoot(register.workspaceRoot),
    }),
    ProjectUpdate: (update) => ({
      ...none,
      projectId: Option.some(update.projectId),
    }),
    ProjectDelete: (remove) => ({
      ...none,
      projectId: Option.some(remove.projectId),
      projectThreads: true,
    }),
    ThreadCreate: (create) => ({
      ...none,
      projectId: Option.some(create.projectId),
      threadId: Option.some(create.threadId),
      projectThread: create.projectThread !== undefined,
    }),
    ThreadRename: threadTarget,
    ThreadSettle: threadTarget,
    ThreadUnsettle: threadTarget,
    ThreadSnooze: threadTarget,
    ThreadUnsnooze: threadTarget,
    ThreadPin: threadTarget,
    ThreadUnpin: threadTarget,
    ThreadVisit: threadTarget,
    ThreadMarkUnread: threadTarget,
    ThreadSetAutoSettle: threadTarget,
    ThreadArchive: markedThreadTarget,
    ThreadUnarchive: (unarchive) => ({
      ...markedThreadTarget(unarchive),
      projectThread: true,
    }),
    ThreadDelete: markedThreadTarget,
    ThreadClear: (clear) => ({
      ...markedThreadTarget(clear),
      projectThreads: true,
    }),
    ThreadActivityUpdate: threadTarget,
    ThreadWorkspaceUpdate: threadTarget,
    ThreadAutoSettle: threadTarget,
    ThreadSnoozeExpire: threadTarget,
    ThreadMessageSent: threadTarget,
  });
};

export const commandAggregate = (
  command: ServerShellCommand
): {
  readonly aggregateKind: typeof AggregateKind.Type;
  readonly aggregateId: string;
} => {
  const targets = commandTargets(command);

  return Option.match(targets.threadId, {
    onSome: (threadId) => ({ aggregateKind: "thread", aggregateId: threadId }),
    onNone: () => ({
      aggregateKind: "project",
      aggregateId: Option.getOrElse(targets.projectId, () => ""),
    }),
  });
};

type Planned = Result.Result<ShellPlan, ShellCommandRejection>;

const projectEvent = (
  projectId: ProjectId,
  type: ShellEventType
): PlannedShellEvent => ({
  aggregateKind: "project",
  aggregateId: projectId,
  type,
});

const threadEvent = (
  threadId: ThreadId,
  type: ShellEventType
): PlannedShellEvent => ({
  aggregateKind: "thread",
  aggregateId: threadId,
  type,
});

const threadPlan = (row: ThreadRow, type: ShellEventType): Planned =>
  Result.succeed({
    events: [threadEvent(row.shell.id, type)],
    projects: [],
    threads: [row],
  });

const notFound = (
  command: ServerShellCommand,
  resource: "project" | "thread",
  id: string
) =>
  Result.fail(
    new ShellTargetNotFound({
      message: `${resource === "project" ? "Project" : "Thread"} ${id} does not exist or was deleted, so ${commandType(command)} did nothing. Refresh the sidebar and try again.`,
      commandType: commandType(command),
      resource,
      id,
    })
  );

const conflict = (
  command: ServerShellCommand,
  reason: "thread_busy" | "stale_state",
  detail: string
) =>
  Result.fail(
    new ShellCommandConflict({
      message: `${commandType(command)} was refused: ${detail}`,
      commandType: commandType(command),
      reason,
    })
  );

const invalid = (command: ServerShellCommand, field: string, detail: string) =>
  Result.fail(
    new ShellCommandInvalid({
      message: `${commandType(command)} was refused: ${detail}`,
      commandType: commandType(command),
      field: Option.some(field),
    })
  );

const sameTime = Option.makeEquivalence(DateTime.Equivalence);

const isAfter = (left: DateTime.Utc, right: DateTime.Utc) =>
  DateTime.isGreaterThan(left, right);

export const isThreadBusy = (shell: ThreadShell) =>
  shell.activity === "preparing" ||
  shell.activity === "running" ||
  shell.activity === "waiting";

const withShell = (row: ThreadRow, shell: Partial<ThreadShell>): ThreadRow => ({
  ...row,
  shell: { ...row.shell, ...shell },
});

const settle = (
  row: ThreadRow,
  now: DateTime.Utc,
  settledAt: DateTime.Utc
): ThreadRow => {
  const { shell } = row;
  const wasPinned = Option.isSome(shell.pinnedAt);

  const alreadySettled =
    Option.contains(shell.settledOverride, "settled") &&
    Option.isSome(shell.settledAt) &&
    !wasPinned;

  const wasSnoozed =
    Option.isSome(shell.snoozedUntil) || Option.isSome(shell.snoozedAt);

  return withShell(row, {
    settledOverride: Option.some("settled"),
    settledAt: alreadySettled ? shell.settledAt : Option.some(settledAt),
    unsettledAt: Option.none(),
    pinnedAt: Option.none(),
    pinOrderKey: Option.none(),
    activeOrderKey: Option.none(),
    snoozedUntil: Option.none(),
    snoozedAt: Option.none(),
    updatedAt: alreadySettled && !wasSnoozed ? shell.updatedAt : now,
  });
};

const unsnooze = (row: ThreadRow, now: DateTime.Utc): ThreadRow => {
  if (Option.isNone(row.shell.snoozedUntil)) {
    return row;
  }

  return {
    ...withShell(row, {
      snoozedUntil: Option.none(),
      snoozedAt: Option.none(),
      updatedAt: now,
    }),
    lastSnoozeWakeAt: Option.some(now),
  };
};

const endsSnoozeEarly = (
  before: ThreadShell,
  after: ThreadShell,
  now: DateTime.Utc
): boolean =>
  effectiveSnoozed(before, now) &&
  (!effectiveSnoozed(after, now) ||
    (after.activity === "failed" && before.activity !== "failed"));

const messageSent = (
  row: ThreadRow,
  now: DateTime.Utc
): Option.Option<ShellPlan> => {
  const { shell } = row;

  const unsettled = Option.match(shell.settledOverride, {
    onNone: () => row,
    onSome: (override) =>
      withShell(row, {
        settledOverride: Option.none(),
        settledAt: Option.none(),
        unsettledAt:
          override === "active" ? shell.unsettledAt : Option.some(now),
        updatedAt: now,
      }),
  });

  const events = Arr.getSomes([
    Option.as(shell.settledOverride, threadEvent(shell.id, "thread.unsettled")),
    Option.as(shell.snoozedUntil, threadEvent(shell.id, "thread.unsnoozed")),
  ]);

  return Arr.isReadonlyArrayNonEmpty(events)
    ? Option.some({
        events,
        projects: [],
        threads: [unsnooze(unsettled, now)],
      })
    : Option.none();
};

const settleBlocker = (shell: ThreadShell): Option.Option<string> => {
  if (Option.isSome(shell.pendingRuntimeRequest)) {
    return Option.some(
      "the thread is waiting on an approval or a question. Answer it, then settle."
    );
  }

  if (isThreadBusy(shell)) {
    return Option.some(
      "the thread is still running. Stop it or let it finish, then settle."
    );
  }

  if (shell.queueLength > 0) {
    return Option.some(
      "the thread has a queued message. Send it or withdraw it, then settle."
    );
  }

  if (hasLiveChildren(shell.subagents)) {
    return Option.some(
      "the thread's subagents are still working. Let them finish or Stop all, then settle."
    );
  }

  return Option.none();
};

const sameThreadShell = Schema.toEquivalence(ThreadShell);

const applyPatch = (
  row: ThreadRow,
  patch: ThreadActivityPatch,
  now: DateTime.Utc
): ThreadRow => {
  const { shell } = row;

  const next: ThreadShell = {
    ...shell,
    activity: Option.getOrElse(patch.activity, () => shell.activity),
    activeRunId: Option.getOrElse(patch.activeRunId, () => shell.activeRunId),
    latestRunRequestedAt: Option.getOrElse(
      patch.latestRunRequestedAt,
      () => shell.latestRunRequestedAt
    ),
    latestRunStartedAt: Option.getOrElse(
      patch.latestRunStartedAt,
      () => shell.latestRunStartedAt
    ),
    latestRunCompletedAt: Option.getOrElse(
      patch.latestRunCompletedAt,
      () => shell.latestRunCompletedAt
    ),
    queueLength: Option.getOrElse(patch.queueLength, () => shell.queueLength),
    lastError: Option.getOrElse(patch.lastError, () => shell.lastError),
    lastErrorClass: Option.getOrElse(
      patch.lastErrorClass,
      () => shell.lastErrorClass
    ),
    usageLimitResetAt: Option.getOrElse(
      patch.usageLimitResetAt,
      () => shell.usageLimitResetAt
    ),
    waitingFor: Option.getOrElse(patch.waitingFor, () => shell.waitingFor),
    pendingRuntimeRequest: Option.getOrElse(
      patch.pendingRuntimeRequest,
      () => shell.pendingRuntimeRequest
    ),
    pendingCount: Option.getOrElse(
      patch.pendingCount,
      () => shell.pendingCount
    ),
    latestVisibleMessage: Option.getOrElse(
      patch.latestVisibleMessage,
      () => shell.latestVisibleMessage
    ),
    latestUserMessageAt: Option.getOrElse(
      patch.latestUserMessageAt,
      () => shell.latestUserMessageAt
    ),
    provider: Option.getOrElse(patch.provider, () => shell.provider),
    modelId: Option.getOrElse(patch.modelId, () => shell.modelId),
    thinkingLevel: Option.getOrElse(
      patch.thinkingLevel,
      () => shell.thinkingLevel
    ),
    runtimeMode: Option.getOrElse(patch.runtimeMode, () => shell.runtimeMode),
  };

  const changed = !sameThreadShell(next, shell);
  const spend = Option.getOrElse(patch.spend, () => shell.spend);
  const subagents = Option.getOrElse(patch.subagents, () => shell.subagents);
  const goal = Option.getOrElse(patch.goal, () => shell.goal);

  return {
    ...row,
    shell: changed
      ? { ...next, spend, subagents, goal, updatedAt: now }
      : { ...shell, spend, subagents, goal },
  };
};

const planProjectCreate = (
  command: ServerShellCommand,
  state: ShellCommandState,
  input: {
    readonly projectId: ProjectId;
    readonly workspaceRoot: string;
    readonly title: Option.Option<string>;
    readonly kind: ProjectShell["kind"];
    readonly repository: ProjectShell["repository"];
  }
): Planned => {
  const root = normalizeWorkspaceRoot(input.workspaceRoot);

  if (Option.isNone(root)) {
    return invalid(
      command,
      "workspaceRoot",
      `${input.workspaceRoot} is not an absolute folder path. Choose a folder on the Beelink.`
    );
  }

  if (Option.isSome(state.project)) {
    return conflict(
      command,
      "stale_state",
      `project ${input.projectId} already exists.`
    );
  }

  if (Option.isSome(state.workspaceOwner)) {
    const owner = state.workspaceOwner.value.shell;

    return Result.fail(
      new ProjectWorkspaceConflictError({
        message: `${root.value} is already the root of project ${owner.title}. Open that project instead of adding the folder again.`,
        workspaceRoot: root.value,
        conflictingProjectId: owner.id,
      })
    );
  }

  const title = Option.getOrElse(input.title, () => folderName(root.value));

  if (title.trim().length === 0) {
    return invalid(command, "title", "a project title cannot be empty.");
  }

  const shell: ProjectShell = {
    id: input.projectId,
    title,
    kind: input.kind,
    workspaceRoot: root.value,
    repository: input.repository,
    defaultModel: Option.none(),
    projectThreadId: Option.none(),
    createdAt: state.now,
    updatedAt: state.now,
  };

  return Result.succeed({
    events: [projectEvent(input.projectId, "project.created")],
    projects: [{ shell, deletedAt: Option.none() }],
    threads: [],
  });
};

const liveProject = (
  command: ServerShellCommand,
  state: ShellCommandState,
  projectId: ProjectId
): Result.Result<ProjectRow, ShellCommandRejection> =>
  Option.match(
    Option.filter(state.project, (row) => Option.isNone(row.deletedAt)),
    {
      onNone: () => notFound(command, "project", projectId),
      onSome: Result.succeed,
    }
  );

const liveThread = (
  command: ServerShellCommand,
  state: ShellCommandState,
  threadId: ThreadId
): Result.Result<ThreadRow, ShellCommandRejection> =>
  Option.match(
    Option.filter(state.thread, (row) => Option.isNone(row.deletedAt)),
    {
      onNone: () => notFound(command, "thread", threadId),
      onSome: Result.succeed,
    }
  );

const unarchivedThread = (
  command: ServerShellCommand,
  state: ShellCommandState,
  threadId: ThreadId
): Result.Result<ThreadRow, ShellCommandRejection> =>
  Result.flatMap(liveThread(command, state, threadId), (row) =>
    Option.isSome(row.shell.archivedAt)
      ? conflict(
          command,
          "stale_state",
          `thread ${threadId} is archived. Unarchive it first.`
        )
      : Result.succeed(row)
  );

const ownShelf = (
  command: ServerShellCommand,
  row: ThreadRow
): Result.Result<ThreadRow, ShellCommandRejection> =>
  Option.isSome(row.shell.lineage)
    ? invalid(
        command,
        "threadId",
        `thread ${row.shell.id} is a subagent, and its parent's row holds it. Settle, snooze, pin or archive the parent instead.`
      )
    : Result.succeed(row);

const shelvedThread = (
  command: ServerShellCommand,
  state: ShellCommandState,
  threadId: ThreadId
): Result.Result<ThreadRow, ShellCommandRejection> =>
  Result.flatMap(unarchivedThread(command, state, threadId), (row) =>
    ownShelf(command, row)
  );

const unmarked = (
  state: ShellCommandState,
  threadId: ThreadId
): Option.Option<ProjectRow> =>
  Option.map(
    Option.filter(
      state.project,
      (row) =>
        Option.isNone(row.deletedAt) &&
        Option.contains(row.shell.projectThreadId, threadId)
    ),
    (row) => ({
      ...row,
      shell: {
        ...row.shell,
        projectThreadId: Option.none(),
        updatedAt: state.now,
      },
    })
  );

const leavingPlan = (
  state: ShellCommandState,
  row: ThreadRow,
  type: ShellEventType
): Planned =>
  Result.succeed(
    Option.match(unmarked(state, row.shell.id), {
      onNone: (): ShellPlan => ({
        events: [threadEvent(row.shell.id, type)],
        projects: [],
        threads: [row],
      }),
      onSome: (project): ShellPlan => ({
        events: [
          threadEvent(row.shell.id, type),
          projectEvent(project.shell.id, "project.updated"),
        ],
        projects: [project],
        threads: [row],
      }),
    })
  );

const unarchivePlan = (
  command: ServerShellCommand,
  state: ShellCommandState,
  row: ThreadRow
): Planned => {
  const project = Option.filter(
    state.project,
    (candidate) =>
      Option.isNone(candidate.deletedAt) &&
      candidate.shell.kind !== "scratch" &&
      candidate.shell.id === row.shell.projectId
  );

  if (Option.isSome(row.shell.lineage) || Option.isNone(project)) {
    return threadPlan(row, "thread.unarchived");
  }

  const current = Option.filter(
    state.projectThread,
    (marked) =>
      isLiveThread(marked) &&
      marked.shell.id !== row.shell.id &&
      Option.contains(project.value.shell.projectThreadId, marked.shell.id)
  );

  if (Option.isSome(current)) {
    return invalid(
      command,
      "threadId",
      `the project's thread is ${current.value.shell.id}, and a project has one. Open that one, or refresh it to start anew.`
    );
  }

  const marked: ProjectRow = {
    ...project.value,
    shell: {
      ...project.value.shell,
      projectThreadId: Option.some(row.shell.id),
      updatedAt: state.now,
    },
  };

  return Result.succeed({
    events: [
      threadEvent(row.shell.id, "thread.unarchived"),
      projectEvent(marked.shell.id, "project.updated"),
    ],
    projects: [marked],
    threads: [row],
  });
};

const planProjectThread = (
  command: ServerShellCommand,
  state: ShellCommandState,
  project: ProjectRow,
  created: ThreadRow,
  replaces: Option.Option<ThreadId>
): Planned => {
  const { now } = state;

  if (project.shell.kind === "scratch") {
    return invalid(
      command,
      "projectId",
      "the scratch project has no project thread; each of its threads is a scratch thread."
    );
  }

  if (Option.isSome(created.shell.lineage)) {
    return invalid(
      command,
      "lineage",
      "a subagent cannot be its project's project thread; it is managed by its root."
    );
  }

  const current = Option.filter(
    state.projectThread,
    (row) =>
      isLiveThread(row) &&
      Option.contains(project.shell.projectThreadId, row.shell.id)
  );

  if (Option.isNone(replaces) && Option.isSome(current)) {
    return invalid(
      command,
      "replaces",
      `${project.shell.title} already has a project thread (${current.value.shell.id}). Send your message there, or refresh it from its header to start a new one.`
    );
  }

  if (
    Option.isSome(replaces) &&
    Option.isSome(current) &&
    current.value.shell.id !== replaces.value
  ) {
    return invalid(
      command,
      "replaces",
      `the project thread is now ${current.value.shell.id}, not ${replaces.value}: another refresh moved it. Open the project again before refreshing.`
    );
  }

  const marked: ProjectRow = {
    ...project,
    shell: {
      ...project.shell,
      projectThreadId: Option.some(created.shell.id),
      updatedAt: now,
    },
  };

  const archived = Option.map(current, (row) =>
    withShell(row, { archivedAt: Option.some(now), updatedAt: now })
  );

  return Result.succeed({
    events: [
      threadEvent(created.shell.id, "thread.created"),
      ...Option.toArray(
        Option.map(archived, (row) =>
          threadEvent(row.shell.id, "thread.archived")
        )
      ),
      projectEvent(project.shell.id, "project.updated"),
    ],
    projects: [marked],
    threads: [created, ...Option.toArray(archived)],
  });
};

export const planShellCommand = (
  command: ServerShellCommand,
  state: ShellCommandState
): Planned => {
  const { now } = state;

  return Match.valueTags(command, {
    ProjectCreate: (create) =>
      planProjectCreate(command, state, {
        projectId: projectIdFor(create.commandId),
        workspaceRoot: create.workspaceRoot,
        title: create.title,
        kind: "folder",
        repository: Option.none(),
      }),

    ProjectRegister: (register) =>
      planProjectCreate(command, state, {
        projectId: register.projectId,
        workspaceRoot: register.workspaceRoot,
        title: Option.some(register.title),
        kind: register.kind,
        repository: register.repository,
      }),

    ProjectUpdate: (update) =>
      Result.flatMap(
        liveProject(command, state, update.projectId),
        (row): Planned => {
          if (
            Option.exists(update.title, (title) => title.trim().length === 0)
          ) {
            return invalid(
              command,
              "title",
              "a project title cannot be empty."
            );
          }

          const shell: ProjectShell = {
            ...row.shell,
            title: Option.getOrElse(update.title, () => row.shell.title),
            defaultModel: Option.getOrElse(
              update.defaultModel,
              () => row.shell.defaultModel
            ),
            updatedAt: now,
          };

          return Result.succeed({
            events: [projectEvent(update.projectId, "project.updated")],
            projects: [{ ...row, shell }],
            threads: [],
          });
        }
      ),

    ProjectDelete: (remove) =>
      Result.map(
        liveProject(command, state, remove.projectId),
        (row): ShellPlan => {
          const threads = state.projectThreads.map((thread): ThreadRow => ({
            ...withShell(thread, { updatedAt: now }),
            deletedAt: Option.some(now),
          }));

          return {
            events: Arr.append(
              threads.map((thread) =>
                threadEvent(thread.shell.id, "thread.deleted")
              ),
              projectEvent(remove.projectId, "project.deleted")
            ),
            projects: [
              {
                shell: { ...row.shell, updatedAt: now },
                deletedAt: Option.some(now),
              },
            ],
            threads,
          };
        }
      ),

    ThreadCreate: (create) =>
      Result.flatMap(
        liveProject(command, state, create.projectId),
        (project) => {
          if (Option.isSome(state.thread)) {
            return conflict(
              command,
              "stale_state",
              `thread ${create.threadId} already exists.`
            );
          }

          const shell: ThreadShell = {
            id: create.threadId,
            projectId: create.projectId,
            title: create.title,
            provider: create.provider,
            modelId: create.modelId,
            thinkingLevel: create.thinkingLevel,
            runtimeMode: create.runtimeMode,
            branch: create.branch,
            worktreePath: create.worktreePath,
            activity: "idle",
            activeRunId: Option.none(),
            latestRunRequestedAt: Option.none(),
            latestRunStartedAt: Option.none(),
            latestRunCompletedAt: Option.none(),
            queueLength: 0,
            lastError: Option.none(),
            lastErrorClass: Option.none(),
            usageLimitResetAt: Option.none(),
            waitingFor: "none",
            pendingRuntimeRequest: Option.none(),
            latestVisibleMessage: Option.none(),
            latestUserMessageAt: Option.none(),
            createdAt: now,
            updatedAt: now,
            archivedAt: Option.none(),
            settledOverride: Option.none(),
            settledAt: Option.none(),
            unsettledAt: Option.none(),
            snoozedUntil: Option.none(),
            snoozedAt: Option.none(),
            pinnedAt: Option.none(),
            pinOrderKey: Option.none(),
            activeOrderKey: Option.none(),
            autoSettleDisabledAt: Option.none(),
            lastVisitedAt: Option.none(),
            ...BARE_ROW_FIELDS,
            lineage: create.lineage ?? Option.none(),
          };

          const created: ThreadRow = {
            shell,
            deletedAt: Option.none(),
            lastSnoozeWakeAt: Option.none(),
          };

          return create.projectThread === undefined
            ? threadPlan(created, "thread.created")
            : planProjectThread(
                command,
                state,
                project,
                created,
                create.projectThread.replaces
              );
        }
      ),

    ThreadRename: (rename) =>
      Result.flatMap(liveThread(command, state, rename.threadId), (row) =>
        threadPlan(
          withShell(row, { title: rename.title, updatedAt: now }),
          "thread.renamed"
        )
      ),

    ThreadSettle: (settleCommand) =>
      Result.flatMap(
        shelvedThread(command, state, settleCommand.threadId),
        (row) =>
          Option.match(settleBlocker(row.shell), {
            onSome: (detail) => conflict(command, "thread_busy", detail),
            onNone: () => threadPlan(settle(row, now, now), "thread.settled"),
          })
      ),

    ThreadUnsettle: (unsettle) =>
      Result.flatMap(
        unarchivedThread(command, state, unsettle.threadId),
        (row) => {
          const alreadyActive = Option.contains(
            row.shell.settledOverride,
            "active"
          );

          return threadPlan(
            withShell(row, {
              settledOverride: Option.some("active"),
              settledAt: Option.none(),
              unsettledAt: alreadyActive
                ? row.shell.unsettledAt
                : Option.some(now),
              updatedAt: alreadyActive ? row.shell.updatedAt : now,
            }),
            "thread.unsettled"
          );
        }
      ),

    ThreadSnooze: (snooze) =>
      Result.flatMap(shelvedThread(command, state, snooze.threadId), (row) => {
        if (!isAfter(snooze.until, now)) {
          return invalid(
            command,
            "until",
            "the wake time is not in the future. Pick a later time."
          );
        }

        if (Option.isSome(row.shell.pendingRuntimeRequest)) {
          return conflict(
            command,
            "thread_busy",
            "the thread is waiting on an approval or a question. Answer it before snoozing."
          );
        }

        if (row.shell.queueLength > 0) {
          return conflict(
            command,
            "thread_busy",
            "the thread has a queued message. Send it or withdraw it before snoozing."
          );
        }

        if (row.shell.subagents.asking > 0) {
          return conflict(
            command,
            "thread_busy",
            "a subagent of the thread is waiting on an approval or a question. Answer it before snoozing."
          );
        }

        if (hasQueuedTurnStart(row.shell, now)) {
          return conflict(
            command,
            "thread_busy",
            "the thread is still starting a run. Wait for it to start before snoozing."
          );
        }

        return threadPlan(
          withShell(row, {
            snoozedUntil: Option.some(snooze.until),
            snoozedAt: Option.some(now),
            updatedAt: now,
          }),
          "thread.snoozed"
        );
      }),

    ThreadUnsnooze: (wake) =>
      Result.flatMap(unarchivedThread(command, state, wake.threadId), (row) =>
        threadPlan(unsnooze(row, now), "thread.unsnoozed")
      ),

    ThreadPin: (pin) =>
      Result.flatMap(shelvedThread(command, state, pin.threadId), (row) => {
        const { shell } = row;
        const alreadyPinned = Option.isSome(shell.pinnedAt);
        const wasSettled = Option.contains(shell.settledOverride, "settled");
        const wasSnoozed = Option.isSome(shell.snoozedUntil);

        return threadPlan(
          {
            ...withShell(row, {
              pinnedAt: alreadyPinned ? shell.pinnedAt : Option.some(now),
              settledOverride: wasSettled
                ? Option.some("active")
                : shell.settledOverride,
              settledAt: wasSettled ? Option.none() : shell.settledAt,
              snoozedUntil: Option.none(),
              snoozedAt: Option.none(),
              updatedAt:
                alreadyPinned && !wasSettled && !wasSnoozed
                  ? shell.updatedAt
                  : now,
            }),
            lastSnoozeWakeAt: wasSnoozed
              ? Option.some(now)
              : row.lastSnoozeWakeAt,
          },
          "thread.pinned"
        );
      }),

    ThreadUnpin: (unpin) =>
      Result.flatMap(unarchivedThread(command, state, unpin.threadId), (row) =>
        threadPlan(
          withShell(row, {
            pinnedAt: Option.none(),
            pinOrderKey: Option.none(),
            updatedAt: Option.isSome(row.shell.pinnedAt)
              ? now
              : row.shell.updatedAt,
          }),
          "thread.unpinned"
        )
      ),

    ThreadVisit: (visit) =>
      Result.flatMap(liveThread(command, state, visit.threadId), (row) => {
        const movesForward = Option.match(row.shell.lastVisitedAt, {
          onNone: () => true,
          onSome: (previous) => isAfter(visit.at, previous),
        });

        return threadPlan(
          movesForward
            ? withShell(row, { lastVisitedAt: Option.some(visit.at) })
            : row,
          "thread.visited"
        );
      }),

    ThreadMarkUnread: (markUnread) =>
      Result.flatMap(liveThread(command, state, markUnread.threadId), (row) =>
        Option.match(row.shell.latestRunCompletedAt, {
          onNone: () =>
            conflict(
              command,
              "stale_state",
              `thread ${markUnread.threadId} has no finished run to mark unread.`
            ),
          onSome: (completedAt) =>
            threadPlan(
              withShell(row, {
                lastVisitedAt: Option.some(
                  DateTime.subtract(completedAt, { milliseconds: 1 })
                ),
              }),
              "thread.marked-unread"
            ),
        })
      ),

    ThreadSetAutoSettle: (set) =>
      Result.flatMap(unarchivedThread(command, state, set.threadId), (row) => {
        const unchanged =
          set.enabled === Option.isNone(row.shell.autoSettleDisabledAt);

        return threadPlan(
          withShell(row, {
            autoSettleDisabledAt: set.enabled
              ? Option.none()
              : Option.orElse(row.shell.autoSettleDisabledAt, () =>
                  Option.some(now)
                ),
            updatedAt: unchanged ? row.shell.updatedAt : now,
          }),
          "thread.auto-settle-set"
        );
      }),

    ThreadArchive: (archive) =>
      Result.flatMap(
        Result.flatMap(liveThread(command, state, archive.threadId), (row) =>
          ownShelf(command, row)
        ),
        (row) =>
          Option.isSome(row.shell.archivedAt)
            ? conflict(
                command,
                "stale_state",
                `thread ${archive.threadId} is already archived.`
              )
            : leavingPlan(
                state,
                withShell(row, {
                  archivedAt: Option.some(now),
                  updatedAt: now,
                }),
                "thread.archived"
              )
      ),

    ThreadUnarchive: (unarchive) =>
      Result.flatMap(liveThread(command, state, unarchive.threadId), (row) =>
        Option.isNone(row.shell.archivedAt)
          ? conflict(
              command,
              "stale_state",
              `thread ${unarchive.threadId} is not archived.`
            )
          : unarchivePlan(
              command,
              state,
              withShell(row, { archivedAt: Option.none(), updatedAt: now })
            )
      ),

    ThreadDelete: (remove) =>
      Result.flatMap(liveThread(command, state, remove.threadId), (row) =>
        leavingPlan(
          state,
          {
            ...withShell(row, { updatedAt: now }),
            deletedAt: Option.some(now),
          },
          "thread.deleted"
        )
      ),

    ThreadClear: (clear) =>
      Result.flatMap(
        liveThread(command, state, clear.threadId),
        (row): Planned => {
          const scratch = Option.exists(
            state.project,
            (project) => project.shell.kind === "scratch"
          );

          if (!scratch) {
            return invalid(
              command,
              "threadId",
              `thread ${clear.threadId} is not a scratch thread. Archive or delete it instead.`
            );
          }

          if (Option.isSome(row.shell.lineage)) {
            return invalid(
              command,
              "threadId",
              `thread ${clear.threadId} is a subagent; clearing its scratch thread clears it.`
            );
          }

          const cleared = [
            row,
            ...state.projectThreads.filter((thread) =>
              Option.exists(
                thread.shell.lineage,
                (lineage) => lineage.rootThreadId === row.shell.id
              )
            ),
          ] as const;

          return Result.succeed({
            events: Arr.map(cleared, (thread) =>
              threadEvent(thread.shell.id, "thread.deleted")
            ),
            projects: [],
            threads: cleared.map((thread): ThreadRow => ({
              ...withShell(thread, { updatedAt: now }),
              deletedAt: Option.some(now),
            })),
          });
        }
      ),

    ThreadActivityUpdate: (update) =>
      Result.flatMap(
        liveThread(command, state, update.threadId),
        (row): Planned => {
          const patched = applyPatch(row, update.patch, now);

          if (!endsSnoozeEarly(row.shell, patched.shell, now)) {
            return threadPlan(patched, "thread.activity-updated");
          }

          return Result.succeed({
            events: [
              threadEvent(row.shell.id, "thread.activity-updated"),
              threadEvent(row.shell.id, "thread.unsnoozed"),
            ],
            projects: [],
            threads: [unsnooze(patched, now)],
          });
        }
      ),

    ThreadWorkspaceUpdate: (update) =>
      Result.flatMap(liveThread(command, state, update.threadId), (row) =>
        threadPlan(
          withShell(row, {
            branch: update.branch,
            worktreePath: update.worktreePath,
            updatedAt: now,
          }),
          "thread.workspace-updated"
        )
      ),

    ThreadAutoSettle: (auto) =>
      Result.flatMap(shelvedThread(command, state, auto.threadId), (row) => {
        if (
          Option.isSome(row.shell.settledOverride) ||
          isAfter(row.shell.updatedAt, auto.snapshotAt)
        ) {
          return conflict(
            command,
            "stale_state",
            `thread ${auto.threadId} changed after the settlement sweep read it.`
          );
        }

        return Option.match(settleBlocker(row.shell), {
          onSome: (detail) => conflict(command, "thread_busy", detail),
          onNone: () =>
            threadPlan(settle(row, now, auto.settledAt), "thread.settled"),
        });
      }),

    ThreadMessageSent: (sent) =>
      Result.flatMap(liveThread(command, state, sent.threadId), (row) =>
        Option.match(messageSent(row, now), {
          onNone: () =>
            conflict(
              command,
              "stale_state",
              `thread ${sent.threadId} is neither settled by hand nor snoozed.`
            ),
          onSome: Result.succeed,
        })
      ),

    ThreadSnoozeExpire: (expire) =>
      Result.flatMap(unarchivedThread(command, state, expire.threadId), (row) =>
        sameTime(row.shell.snoozedUntil, Option.some(expire.snoozedUntil))
          ? threadPlan(unsnooze(row, now), "thread.unsnoozed")
          : conflict(
              command,
              "stale_state",
              `thread ${expire.threadId} was snoozed again or woken since its timer was set.`
            )
      ),
  });
};
