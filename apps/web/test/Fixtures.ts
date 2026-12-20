import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import type { CriterionRecord } from "@cairn/domain/aggregates/Goal";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { UNCHECKED_HAND } from "@cairn/domain/HandStatus";
import type { HandStatus } from "@cairn/domain/HandStatus";
import {
  AccountId,
  ApprovalId,
  BrainId,
  CriterionId,
  ProjectId,
  ThreadId,
} from "@cairn/domain/Ids";
import {
  HandName,
  HandPath,
  ModelSpec,
  NOTHING_SPENT,
} from "@cairn/domain/Types";
import type { ApprovalPayload, Budget, Judge } from "@cairn/domain/Types";
import type { GoalPanel } from "@cairn/domain/views/GoalPanelView";
import type {
  HandLine,
  HandThreadLine,
  Machines,
} from "@cairn/domain/views/MachinesView";
import type {
  BrainSettings,
  ProviderLine,
} from "@cairn/domain/views/SettingsView";
import type {
  ApprovalLine,
  ThreadDetail,
} from "@cairn/domain/views/ThreadDetailView";
import type { WorkflowSteps } from "@cairn/domain/views/WorkflowStepsView";
import { DateTime, Option, Predicate } from "effect";

export const AT = DateTime.makeUnsafe("2026-12-01T10:00:00Z");

export const BRAIN_A = BrainId.make("brain-attic");

export const BRAIN_B = BrainId.make("brain-cellar");

export const PROJECT = ProjectId.make("project-garden");

export const THREAD = ThreadId.make("thread-garden");

export const viewOf = <A>(state: A) => ({
  state: Option.some(state),
  cursor: 1,
});

export const NO_BUDGET: Budget = {
  maxListMicros: Option.some(5_000_000),
  maxTokens: Option.none(),
  warnPercent: 80,
};

export const threadRecord = (
  fields: Partial<ThreadRecord> = {}
): ThreadRecord => ({
  _tag: "Thread",
  projectId: PROJECT,
  lineage: Option.none(),
  title: Option.some("Garden planner"),
  titleSource: Option.some("user"),
  model: Option.none(),
  workspace: {
    _tag: "ProjectCheckout",
    branch: Option.none(),
    path: Option.none(),
  },
  origin: Option.none(),
  modeCeiling: "full-access",
  permissions: { mode: "approval-required", allow: [] },
  budget: NO_BUDGET,
  spent: { tokens: 1200, listMicros: 30_000, unpricedTokens: 0 },
  run: {
    activity: "idle",
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
  launched: true,
  stopRequested: false,
  wakeHeld: false,
  archived: false,
  deleted: false,
  requestedAt: AT,
  doneWhen: Option.none(),
  autoWakes: Option.none(),
  stop: Option.none(),
  forkFrom: Option.none(),
  heldByPlanMode: Option.none(),
  limitResume: Option.none(),
  toolSwitches: { disabledSkills: [] },
  ...fields,
});

export const approvalOf = (
  payload: ApprovalPayload,
  fields: Partial<RequestedApproval> = {}
): RequestedApproval => ({
  _tag: "Requested",
  threadId: THREAD,
  parentThreadId: Option.none(),
  rootThreadId: THREAD,
  origin: Option.none(),
  route: "user",
  kind: payload._tag,
  payload,
  status: "pending",
  answer: Option.none(),
  decider: Option.none(),
  escalation: Option.none(),
  cancelReason: Option.none(),
  requestedAt: AT,
  settledAt: Option.none(),
  ...fields,
});

export const approvalLine = (
  id: string,
  approval: RequestedApproval
): ApprovalLine => ({ approvalId: ApprovalId.make(id), approval });

export const detailOf = (
  thread: ThreadRecord,
  fields: Partial<Omit<ThreadDetail, "thread">> = {}
) =>
  viewOf<ThreadDetail>({
    thread,
    approvals: [],
    children: [],
    descendantRequests: [],
    ...fields,
  });

export const criterion = (
  id: string,
  text: string,
  judge: Judge,
  state: CriterionRecord["state"] = "pending"
): CriterionRecord => ({
  spec: { id: CriterionId.make(id), text, judge },
  state,
  verdict: Option.none(),
  changedAt: AT,
});

export const goalOf = (criteria: ReadonlyArray<CriterionRecord>) =>
  viewOf<GoalPanel>({
    goal: {
      _tag: "Bound",
      origin: Option.none(),
      objective: "Ship the garden planner",
      criteria,
      judgeRuns: [],
      boundAt: AT,
      status: "active",
    },
    tally: {
      met: criteria.filter((shown) => shown.state === "met").length,
      notMet: criteria.filter((shown) => shown.state === "not_met").length,
      total: criteria.length,
    },
    status: "active",
    spentSinceBound: NOTHING_SPENT,
    workedMillisSinceBound: 0,
    work: {
      spent: NOTHING_SPENT,
      spentAtBinding: NOTHING_SPENT,
      runningSince: Option.none(),
    },
  });

export const NO_GOAL = viewOf<GoalPanel>({
  goal: { _tag: "Unbound" },
  tally: { met: 0, notMet: 0, total: 0 },
  status: "active",
  spentSinceBound: NOTHING_SPENT,
  workedMillisSinceBound: 0,
  work: {
    spent: NOTHING_SPENT,
    spentAtBinding: NOTHING_SPENT,
    runningSince: Option.none(),
  },
});

export const NO_STEPS = viewOf<WorkflowSteps>({ workflows: [] });

export const RECEIPT = {
  commandId: "command-1",
  reply: undefined,
  receipt: { stream: "thread-garden", version: 2 },
  commits: [],
};

export const NOT_ANSWERED = {
  _tag: "Unknown",
  commandId: "command-1",
} as const;

export const SONNET = ModelSpec.make("claude-bridge/claude-sonnet-4-6");

export const OPUS = ModelSpec.make("claude-bridge/claude-opus-4-6");

export const KIMI = ModelSpec.make("opencode-go/kimi-k2-5");

export const GLM = ModelSpec.make("opencode-go/glm-5");

export const providerLine = (
  provider: "claude-bridge" | "opencode-go",
  label: string,
  models: ReadonlyArray<ModelSpec>,
  fields: { readonly health?: "ok" | "unknown" | "failing" } = {}
): ProviderLine => ({
  accountId: AccountId.make(`account-${provider}`),
  account: {
    _tag: "Connected",
    provider,
    label,
    authKind: provider === "claude-bridge" ? "oauth" : "api",
    source: provider === "claude-bridge" ? "pi-host" : "vault",
    keyPrefix: Option.none(),
    baseUrl: Option.none(),
    health: fields.health ?? "ok",
    availableModels: models,
    enabledModels: [],
    usageReading: "read",
    planWindows: [],
    connectedAt: AT,
    probedAt: Option.some(AT),
  },
});

export const brainSettings = (
  fields: Partial<BrainSettings["settings"]> = {},
  providers: ReadonlyArray<ProviderLine> = [
    providerLine("claude-bridge", "Claude Bridge", [SONNET, OPUS]),
    providerLine("opencode-go", "OpenCode Go", [KIMI, GLM]),
  ]
): BrainSettings => ({
  settings: {
    brainId: Option.none(),
    name: Option.some("Attic"),
    titleModel: Option.none(),
    judgeModel: Option.none(),
    defaultBudget: NO_BUDGET,
    bridgeEnabled: true,
    bridgeSlotCap: 4,
    lastUsedModel: Option.some(SONNET),
    favoriteModels: [],
    executor: Option.none(),
    allowedOrigins: [],
    alwaysAllowedTools: [],
    ...fields,
  },
  providers,
  devices: [],
  peers: [],
});

export const launchPermissionsOf = (args: unknown): unknown =>
  Predicate.hasProperty(args, "input") &&
  Predicate.hasProperty(args.input, "launch") &&
  Predicate.hasProperty(args.input.launch, "permissions")
    ? args.input.launch.permissions
    : undefined;

export const launchModelOf = (args: unknown): unknown =>
  Predicate.hasProperty(args, "input") &&
  Predicate.hasProperty(args.input, "launch") &&
  Predicate.hasProperty(args.input.launch, "model")
    ? args.input.launch.model
    : undefined;

export const MAC = HandName.make("mac");

export const MAC_FOLDER = HandPath.make("/Users/me/beds");

export const ON_MAC: ThreadRecord["workspace"] = {
  _tag: "HandFolder",
  hand: MAC,
  folder: MAC_FOLDER,
};

export const handLine = (
  fields: {
    readonly name?: HandName;
    readonly title?: string;
    readonly status?: HandStatus;
    readonly folders?: Extract<
      HandLine["hand"],
      { readonly _tag: "Registered" }
    >["folders"];
  } = {}
): HandLine => ({
  name: fields.name ?? MAC,
  hand: {
    _tag: "Registered",
    title: fields.title ?? "Potting shed Mac",
    host: "shed.invalid",
    runtime: "/opt/homebrew/bin/node",
    agent: "/opt/homebrew/bin/codex",
    home: ".cairn-hand",
    folders: fields.folders ?? [],
    status: fields.status ?? UNCHECKED_HAND,
    registeredAt: AT,
  },
});

export const handThread = (
  fields: Partial<HandThreadLine> = {}
): HandThreadLine => ({
  threadId: THREAD,
  hand: MAC,
  folder: MAC_FOLDER,
  working: false,
  leftovers: [],
  deleted: false,
  ...fields,
});

export const machinesView = (fields: Partial<Machines> = {}) =>
  viewOf<Machines>({
    brainName: Option.some("Attic"),
    projects: [],
    hands: [],
    threads: [],
    ...fields,
  });
