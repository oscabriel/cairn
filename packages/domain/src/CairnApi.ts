import * as Domain from "@alchemy.run/domain";

import { Cairn } from "./Cairn.ts";

export class CairnApi extends Domain.Api(
  "CairnApi",
  {
    model: Cairn,
    commands: [
      "AddProject",
      "RenameProject",
      "RemoveProject",
      "LaunchProjectThread",
      "RefreshProjectThread",
      "ArchiveProjectThread",
      "UnarchiveProjectThread",
      "LaunchScratchThread",
      "RequestLaunch",
      "RenameThread",
      "SetModel",
      "SetPermissions",
      "SetBudget",
      "RequestStop",
      "AnswerApproval",
      "StopNode",
      "StopWorkflow",
      "MarkUserCriterion",
      "ConfigureCapacity",
      "UpdateSettings",
      "SetFavoriteModel",
      "UnlinkExecutor",
      "SetAllowedOrigins",
      "SetEnabledModels",
      "DisconnectProvider",
      "RenameDevice",
      "UpdatePush",
      "RevokeDevice",
      "UnlinkPeerBrain",
      "AnswerToolApproval",
      "ApproveAndReserveSubagent",
      "AnswerWorkflowLaunch",
      "AnswerBudgetRaise",
      "AnswerGoalCriteria",
      "DiscardAttachment",
    ],
    views: [
      "ShellSidebarView",
      "ThreadDetailView",
      "WorkflowStepsView",
      "GoalPanelView",
      "UsagePageView",
      "SettingsView",
    ],
    streams: [],
    queries: ["EarlierThreadsQuery", "EarlierThreadQuery"],
  },
  {
    description:
      "What a paired device or linked peer brain may do with Cairn: send the commands a person or peer gives, every one behind the actor check, and read the screens and earlier threads each actor may see. Brain-wide commands refuse a peer brain, thread commands admit a peer brain only on threads it originated, and deciders and origins come from the actor. Commands that carry secrets or finish a handshake (pairing, linking Executor or a peer, connecting a provider), the project thread mark itself, and registering or claiming an attachment stay on the server.",
  }
) {}
