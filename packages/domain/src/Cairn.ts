import * as Domain from "@alchemy.run/domain";
import { Layer } from "effect";

import { Approval } from "./aggregates/Approval.ts";
import { Attachment } from "./aggregates/Attachment.ts";
import { Capacity } from "./aggregates/Capacity.ts";
import { Checkpoint } from "./aggregates/Checkpoint.ts";
import { Device } from "./aggregates/Device.ts";
import { Goal } from "./aggregates/Goal.ts";
import { Hand } from "./aggregates/Hand.ts";
import { PeerBrain } from "./aggregates/PeerBrain.ts";
import { Project } from "./aggregates/Project.ts";
import { ProviderAccount } from "./aggregates/ProviderAccount.ts";
import { ScheduledTask } from "./aggregates/ScheduledTask.ts";
import { Settings } from "./aggregates/Settings.ts";
import { Thread } from "./aggregates/Thread.ts";
import { ThreadVisit } from "./aggregates/ThreadVisit.ts";
import { Workflow } from "./aggregates/Workflow.ts";
import { AnswerBudgetRaiseDecision } from "./decisions/AnswerBudgetRaise.ts";
import { AnswerGoalCriteriaDecision } from "./decisions/AnswerGoalCriteria.ts";
import { AnswerToolApprovalDecision } from "./decisions/AnswerToolApproval.ts";
import { AnswerWorkflowLaunchDecision } from "./decisions/AnswerWorkflowLaunch.ts";
import { ApproveAndReserveSubagentDecision } from "./decisions/ApproveAndReserveSubagent.ts";
import { ArchiveProjectThreadDecision } from "./decisions/ArchiveProjectThread.ts";
import { DeleteThreadDecision } from "./decisions/DeleteThread.ts";
import { LaunchProjectThreadDecision } from "./decisions/LaunchProjectThread.ts";
import { LaunchScratchThreadDecision } from "./decisions/LaunchScratchThread.ts";
import { MarkThreadUnreadDecision } from "./decisions/MarkThreadUnread.ts";
import { MarkThreadVisitedDecision } from "./decisions/MarkThreadVisited.ts";
import { RefreshProjectThreadDecision } from "./decisions/RefreshProjectThread.ts";
import { SpawnSubagentDecision } from "./decisions/SpawnSubagent.ts";
import { UnarchiveProjectThreadDecision } from "./decisions/UnarchiveProjectThread.ts";
import {
  ApplyInteractionMode,
  ApplyInteractionModeLive,
} from "./policies/ApplyInteractionMode.ts";
import {
  ApplyModelChange,
  ApplyModelChangeLive,
} from "./policies/ApplyModelChange.ts";
import {
  ApplyPermissionsChange,
  ApplyPermissionsChangeLive,
} from "./policies/ApplyPermissionsChange.ts";
import {
  ApplyToolSwitches,
  ApplyToolSwitchesLive,
} from "./policies/ApplyToolSwitches.ts";
import { BriefExpiry, BriefExpiryLive } from "./policies/BriefExpiry.ts";
import {
  CaptureCheckpoint,
  CaptureCheckpointLive,
} from "./policies/CaptureCheckpoint.ts";
import {
  DeleteDiscardedAttachment,
  DeleteDiscardedAttachmentLive,
} from "./policies/DeleteDiscardedAttachment.ts";
import {
  DeliverApprovalSignal,
  DeliverApprovalSignalLive,
} from "./policies/DeliverApprovalSignal.ts";
import {
  EscalateOpenQuestions,
  EscalateOpenQuestionsLive,
} from "./policies/EscalateOpenQuestions.ts";
import { ExecuteDelete, ExecuteDeleteLive } from "./policies/ExecuteDelete.ts";
import { ExecuteStop, ExecuteStopLive } from "./policies/ExecuteStop.ts";
import {
  ExecuteWorkflowStop,
  ExecuteWorkflowStopLive,
} from "./policies/ExecuteWorkflowStop.ts";
import {
  ArmScheduledTask,
  ArmScheduledTaskLive,
  SendScheduledPrompt,
  SendScheduledPromptLive,
} from "./policies/FireScheduledTask.ts";
import {
  GenerateThreadTitle,
  GenerateThreadTitleLive,
} from "./policies/GenerateThreadTitle.ts";
import {
  RunIdleCompaction,
  RunIdleCompactionLive,
  ScheduleIdleCompaction,
  ScheduleIdleCompactionLive,
} from "./policies/IdleCompaction.ts";
import {
  LaunchRunWatcher,
  LaunchRunWatcherLive,
} from "./policies/LaunchRunWatcher.ts";
import { PushNotifier, PushNotifierLive } from "./policies/PushNotifier.ts";
import {
  QuestionTimeout,
  QuestionTimeoutLive,
} from "./policies/QuestionTimeout.ts";
import {
  RebindUnarchivedThread,
  RebindUnarchivedThreadLive,
} from "./policies/RebindUnarchivedThread.ts";
import {
  ArmLimitedRunResume,
  ArmLimitedRunResumeLive,
  ResumeLimitedRun,
  ResumeLimitedRunLive,
  ScheduleLimitResume,
  ScheduleLimitResumeLive,
} from "./policies/ResumeLimitedRuns.ts";
import {
  TrackLastUsedModel,
  TrackLastUsedModelLive,
} from "./policies/TrackLastUsedModel.ts";
import {
  WorkflowBudgetGuard,
  WorkflowBudgetGuardLive,
} from "./policies/WorkflowBudgetGuard.ts";
import {
  CorrectSettlement,
  CorrectSettlementLive,
  CorrectSettlementOnRunCorrected,
  CorrectSettlementOnRunCorrectedLive,
} from "./sagas/CorrectSettlement.ts";
import {
  JudgeRun,
  JudgeRunLive,
  JudgeRunOnQueued,
  JudgeRunOnQueuedLive,
} from "./sagas/JudgeRun.ts";
import {
  LaunchThread,
  LaunchThreadLive,
  LaunchThreadOnLaunch,
  LaunchThreadOnLaunchLive,
} from "./sagas/LaunchThread.ts";
import {
  SettleSubagent,
  SettleSubagentLive,
  SettleSubagentOnRunSettled,
  SettleSubagentOnRunSettledLive,
} from "./sagas/SettleSubagent.ts";
import {
  StartSubagent,
  StartSubagentLive,
  StartSubagentOnLaunch,
  StartSubagentOnLaunchLive,
} from "./sagas/StartSubagent.ts";
import { ApprovalIndexView } from "./views/ApprovalIndexView.ts";
import {
  ChangedFilesView,
  ChangedFilesViewLive,
} from "./views/ChangedFilesView.ts";
import {
  EarlierThreadQuery,
  EarlierThreadQueryLive,
  EarlierThreadsQuery,
  EarlierThreadsQueryLive,
  EarlierThreadsView,
} from "./views/EarlierThreadsQuery.ts";
import { GoalPanelView, GoalPanelViewLive } from "./views/GoalPanelView.ts";
import { LaunchRunWorkflowsView } from "./views/LaunchRunWorkflowsView.ts";
import { MachinesView, MachinesViewLive } from "./views/MachinesView.ts";
import {
  ScheduledTasksView,
  ScheduledTasksViewLive,
} from "./views/ScheduledTasksView.ts";
import { SettingsView, SettingsViewLive } from "./views/SettingsView.ts";
import {
  ShellSidebarView,
  ShellSidebarViewLive,
} from "./views/ShellSidebarView.ts";
import {
  ThreadDetailView,
  ThreadDetailViewLive,
} from "./views/ThreadDetailView.ts";
import { ThreadIndexView } from "./views/ThreadIndexView.ts";
import { UsagePageView, UsagePageViewLive } from "./views/UsagePageView.ts";
import { WorkflowIndexView } from "./views/WorkflowIndexView.ts";
import {
  WorkflowRunsView,
  WorkflowRunsViewLive,
} from "./views/WorkflowRunsView.ts";
import {
  WorkflowStepsView,
  WorkflowStepsViewLive,
} from "./views/WorkflowStepsView.ts";

export class Cairn extends Domain.Model("Cairn", {
  aggregates: [
    Project,
    Thread,
    Approval,
    Workflow,
    Goal,
    Capacity,
    Settings,
    ProviderAccount,
    Device,
    PeerBrain,
    Attachment,
    ScheduledTask,
    Checkpoint,
    ThreadVisit,
    Hand,
  ],
  decisions: [
    AnswerToolApprovalDecision,
    ApproveAndReserveSubagentDecision,
    SpawnSubagentDecision,
    AnswerWorkflowLaunchDecision,
    AnswerBudgetRaiseDecision,
    AnswerGoalCriteriaDecision,
    LaunchProjectThreadDecision,
    RefreshProjectThreadDecision,
    ArchiveProjectThreadDecision,
    UnarchiveProjectThreadDecision,
    DeleteThreadDecision,
    LaunchScratchThreadDecision,
    MarkThreadVisitedDecision,
    MarkThreadUnreadDecision,
  ],
  views: [
    ThreadIndexView,
    ApprovalIndexView,
    WorkflowIndexView,
    ThreadDetailView,
    GoalPanelView,
    WorkflowStepsView,
    LaunchRunWorkflowsView,
    EarlierThreadsView,
    ShellSidebarView,
    UsagePageView,
    SettingsView,
    ScheduledTasksView,
    ChangedFilesView,
    WorkflowRunsView,
    MachinesView,
  ],
  queries: [EarlierThreadsQuery, EarlierThreadQuery],
  policies: [
    LaunchThreadOnLaunch,
    StartSubagentOnLaunch,
    SettleSubagentOnRunSettled,
    CorrectSettlementOnRunCorrected,
    DeliverApprovalSignal,
    ApplyModelChange,
    ApplyPermissionsChange,
    ApplyInteractionMode,
    ApplyToolSwitches,
    RebindUnarchivedThread,
    TrackLastUsedModel,
    ExecuteStop,
    ExecuteDelete,
    ExecuteWorkflowStop,
    EscalateOpenQuestions,
    WorkflowBudgetGuard,
    LaunchRunWatcher,
    BriefExpiry,
    QuestionTimeout,
    PushNotifier,
    DeleteDiscardedAttachment,
    ArmScheduledTask,
    SendScheduledPrompt,
    CaptureCheckpoint,
    GenerateThreadTitle,
    ScheduleIdleCompaction,
    RunIdleCompaction,
    ArmLimitedRunResume,
    ScheduleLimitResume,
    ResumeLimitedRun,
    JudgeRunOnQueued,
  ],
  sagas: [
    LaunchThread,
    StartSubagent,
    SettleSubagent,
    CorrectSettlement,
    JudgeRun,
  ],
}) {}

export const CairnHandlers = Layer.mergeAll(
  LaunchThreadLive,
  LaunchThreadOnLaunchLive,
  StartSubagentLive,
  StartSubagentOnLaunchLive,
  SettleSubagentLive,
  SettleSubagentOnRunSettledLive,
  CorrectSettlementLive,
  CorrectSettlementOnRunCorrectedLive,
  JudgeRunLive,
  JudgeRunOnQueuedLive,
  DeliverApprovalSignalLive,
  ApplyModelChangeLive,
  ApplyPermissionsChangeLive,
  ApplyInteractionModeLive,
  ApplyToolSwitchesLive,
  RebindUnarchivedThreadLive,
  TrackLastUsedModelLive,
  ExecuteStopLive,
  ExecuteDeleteLive,
  ExecuteWorkflowStopLive,
  EscalateOpenQuestionsLive,
  WorkflowBudgetGuardLive,
  LaunchRunWatcherLive,
  BriefExpiryLive,
  QuestionTimeoutLive,
  PushNotifierLive,
  DeleteDiscardedAttachmentLive,
  ArmScheduledTaskLive,
  SendScheduledPromptLive,
  CaptureCheckpointLive,
  GenerateThreadTitleLive,
  ScheduleIdleCompactionLive,
  RunIdleCompactionLive,
  ArmLimitedRunResumeLive,
  ScheduleLimitResumeLive,
  ResumeLimitedRunLive,
  ThreadDetailViewLive,
  GoalPanelViewLive,
  WorkflowStepsViewLive,
  ShellSidebarViewLive,
  UsagePageViewLive,
  SettingsViewLive,
  ScheduledTasksViewLive,
  ChangedFilesViewLive,
  WorkflowRunsViewLive,
  MachinesViewLive,
  EarlierThreadsQueryLive,
  EarlierThreadQueryLive
);
