import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { ModelDefaults } from "@cairn/protocol/Models";
import { BrowseResult } from "@cairn/protocol/Projects";
import {
  PreviousThreadsCursor,
  ShellSnapshot,
  ThreadShell,
} from "@cairn/protocol/Shell";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { AppRoute } from "../Route.ts";
import { VisitState } from "./Visited.ts";

export const ShellContext = Schema.Struct({
  shell: Schema.Option(ShellSnapshot),
  route: AppRoute,
  hasClient: Schema.Boolean,
  isLive: Schema.Boolean,
  defaults: Schema.Option(ModelDefaults),
  draftProjectId: Schema.Option(ProjectId),
});

export type ShellContext = typeof ShellContext.Type;

export const FaviconState = Schema.Literals(["loaded", "missing"]);

export type FaviconState = typeof FaviconState.Type;

export const RefreshConfirm = Schema.Struct({
  projectId: ProjectId,
  replaces: ThreadId,
  text: Schema.String,
  isSending: Schema.Boolean,
  failure: Schema.Option(Schema.String),
});

export type RefreshConfirm = typeof RefreshConfirm.Type;

export const ScratchState = Schema.Struct({
  isOpen: Schema.Boolean,
  threadId: Schema.Option(ThreadId),
  isBusy: Schema.Boolean,
});

export type ScratchState = typeof ScratchState.Type;

export const ChildGroup = Schema.Literals(["active", "previous"]);

export type ChildGroup = typeof ChildGroup.Type;

export const WorkState = Schema.Struct({
  isOpen: Schema.Boolean,
  isPreviousOpen: Schema.Boolean,
  shownActive: Schema.Int,
  shownPrevious: Schema.Int,
  armedStop: Schema.Option(Schema.String),
  stopping: Schema.Array(ThreadId),
  stoppingWork: Schema.Array(Schema.String),
  failure: Schema.Option(Schema.String),
});

export type WorkState = typeof WorkState.Type;

export const FIRST_CHILD_ROWS = 6;

export const initialWork: WorkState = {
  isOpen: false,
  isPreviousOpen: false,
  shownActive: FIRST_CHILD_ROWS,
  shownPrevious: FIRST_CHILD_ROWS,
  armedStop: Option.none(),
  stopping: [],
  stoppingWork: [],
  failure: Option.none(),
};

export const ManagedGroup = Schema.Literals(["live", "resting"]);

export type ManagedGroup = typeof ManagedGroup.Type;

export const ManagedListState = Schema.Struct({
  isRestingOpen: Schema.Boolean,
  shownLive: Schema.Int,
  shownResting: Schema.Int,
});

export type ManagedListState = typeof ManagedListState.Type;

export const initialManagedList: ManagedListState = {
  isRestingOpen: false,
  shownLive: FIRST_CHILD_ROWS,
  shownResting: FIRST_CHILD_ROWS,
};

export const stopKeyOf = (
  workflowId: string,
  nodeId: Option.Option<string>
): string =>
  Option.match(nodeId, {
    onNone: () => workflowId,
    onSome: (node) => `${workflowId}/${node}`,
  });

export const GoalPanelState = Schema.Struct({
  isOpen: Schema.Boolean,
  marking: Schema.Array(Schema.String),
  failure: Schema.Option(Schema.String),
});

export type GoalPanelState = typeof GoalPanelState.Type;

export const initialGoalPanel: GoalPanelState = {
  isOpen: false,
  marking: [],
  failure: Option.none(),
};

export const PreviousRows = Schema.Struct({
  threads: Schema.Array(ThreadShell),
  next: Schema.Option(PreviousThreadsCursor),
});

export type PreviousRows = typeof PreviousRows.Type;

export const PreviousState = Schema.Struct({
  key: Schema.Option(Schema.String),
  projectId: Schema.Option(ProjectId),
  isOpen: Schema.Boolean,
  rows: Schema.Option(PreviousRows),
  isLoading: Schema.Boolean,
  request: Schema.Int,
  failure: Schema.Option(Schema.String),
  opened: Schema.Option(ThreadShell),
  askedAbout: Schema.Option(ThreadId),
});

export type PreviousState = typeof PreviousState.Type;

export const initialPrevious: PreviousState = {
  key: Option.none(),
  projectId: Option.none(),
  isOpen: false,
  rows: Option.none(),
  isLoading: false,
  request: 0,
  failure: Option.none(),
  opened: Option.none(),
  askedAbout: Option.none(),
};

export const PREVIOUS_PAGE = 20;

export const MenuTarget = UiSchema.TaggedEnum({
  Project: { projectId: ProjectId },
  Thread: { threadId: ThreadId },
});

export type MenuTarget = typeof MenuTarget.Type;

export const ManageAction = UiSchema.TaggedEnum({
  RenameProject: { projectId: ProjectId },
  RemoveProject: { projectId: ProjectId },
  RenameThread: { threadId: ThreadId },
});

export type ManageAction = typeof ManageAction.Type;

export const ManageState = Schema.Struct({
  action: ManageAction,
  text: Schema.String,
  isSending: Schema.Boolean,
  failure: Schema.Option(Schema.String),
});

export type ManageState = typeof ManageState.Type;

export const FolderListing = UiSchema.TaggedEnum({
  Loading: { path: Schema.Option(Schema.String) },
  Loaded: { result: BrowseResult },
  Failed: { message: Schema.String },
});

export type FolderListing = typeof FolderListing.Type;

export const AddProjectState = Schema.Struct({
  folder: Schema.String,
  listing: FolderListing,
  request: Schema.Int,
  home: Schema.Option(Schema.String),
  adding: Schema.Option(Schema.String),
  failure: Schema.Option(Schema.String),
});

export type AddProjectState = typeof AddProjectState.Type;

export const PendingVisit = Schema.Struct({
  threadId: ThreadId,
  at: Schema.DateTimeUtc,
  sentAtMs: Schema.Finite,
});

export type PendingVisit = typeof PendingVisit.Type;

export const PENDING_VISIT_TTL_MS = 15_000;

export const MANAGE_TEXT_ID = "manage-text";

export const REFRESH_TEXT_ID = "refresh-text";

export const Model = Schema.Struct({
  context: ShellContext,
  started: Schema.Boolean,
  requestSeq: Schema.Int,
  nowMs: Schema.Finite,
  isMac: Schema.Boolean,
  isWide: Schema.Boolean,
  visits: VisitState,
  pendingVisits: Schema.Array(PendingVisit),
  badgeCount: Schema.Int,
  selectedProjectId: Schema.Option(ProjectId),
  isSheetOpen: Schema.Boolean,
  favicons: Schema.Record(Schema.String, FaviconState),
  refresh: Schema.Option(RefreshConfirm),
  scratch: ScratchState,
  work: WorkState,
  managedList: ManagedListState,
  goal: GoalPanelState,
  addProject: Schema.Option(AddProjectState),
  folderRequests: Schema.Int,
  awaitedFolder: Schema.Option(Schema.String),
  previous: PreviousState,
  menu: Schema.Option(MenuTarget),
  manage: Schema.Option(ManageState),
});

export type Model = typeof Model.Type;

export const ShellRequest = UiSchema.TaggedEnum({
  OpenAddProject: {},
  FollowDraftProject: { projectId: ProjectId },
  AdoptScratchThread: { threadId: ThreadId },
  ForgetScratchLaunch: { threadId: ThreadId },
});

export type ShellRequest = typeof ShellRequest.Type;

export const QueuedShellRequest = Schema.Struct({
  seq: Schema.Int,
  request: ShellRequest,
});

export type QueuedShellRequest = typeof QueuedShellRequest.Type;

export const emptyContext: ShellContext = {
  shell: Option.none(),
  route: AppRoute.Hero(),
  hasClient: false,
  isLive: false,
  defaults: Option.none(),
  draftProjectId: Option.none(),
};

export const initial: Model = {
  context: emptyContext,
  started: false,
  requestSeq: 0,
  nowMs: 0,
  isMac: false,
  isWide: false,
  visits: Option.none(),
  pendingVisits: [],
  badgeCount: 0,
  selectedProjectId: Option.none(),
  isSheetOpen: false,
  favicons: {},
  refresh: Option.none(),
  scratch: {
    isOpen: false,
    threadId: Option.none(),
    isBusy: false,
  },
  work: initialWork,
  managedList: initialManagedList,
  goal: initialGoalPanel,
  addProject: Option.none(),
  folderRequests: 0,
  awaitedFolder: Option.none(),
  previous: initialPrevious,
  menu: Option.none(),
  manage: Option.none(),
};
