import { Effect, Option, Schema } from "effect";

import {
  ApprovalId,
  AttachmentId,
  BrainId,
  CriterionId,
  DeviceId,
  JudgeRunId,
  ThreadId,
  WorkflowId,
} from "./Ids.ts";

export const NonNegativeInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0)
);

export const PositiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const TrimmedNonEmptyString = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1)
);

export const DisplayText = Schema.String.check(Schema.isMaxLength(4096));

export type DisplayText = typeof DisplayText.Type;

export const Title = TrimmedNonEmptyString.check(Schema.isMaxLength(200));

export type Title = typeof Title.Type;

export const Note = Schema.OptionFromNullOr(DisplayText);

export const ToolName = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

export type ToolName = typeof ToolName.Type;

export const HttpUrl = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[^\s/?#@]+(?:\/[^\s?#]*)?$/u),
  Schema.isMaxLength(2048)
);

export const Origin = Schema.String.check(
  Schema.isPattern(/^https?:\/\/[^/\s]+$/u),
  Schema.isMaxLength(512)
);

export type Origin = typeof Origin.Type;

export const isOrigin = Schema.is(Origin);

export const isHttpUrl = Schema.is(HttpUrl);

export const ThinkingLevel = Schema.Literals([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export type ThinkingLevel = typeof ThinkingLevel.Type;

export const MODEL_SPEC_PATTERN =
  /^[A-Za-z0-9._-]+\/[A-Za-z0-9._~-][A-Za-z0-9._:/@~-]*?(?::(?:off|minimal|low|medium|high|xhigh|max))?$/u;

export const ModelSpec = Schema.String.check(
  Schema.isPattern(MODEL_SPEC_PATTERN),
  Schema.isMaxLength(256)
).pipe(Schema.brand("ModelSpec"));

export type ModelSpec = typeof ModelSpec.Type;

export const isValidModelSpec = Schema.is(ModelSpec);

const THINKING_SUFFIX_PATTERN = /:(?:off|minimal|low|medium|high|xhigh|max)$/u;

export const isBaseModelSpec = (spec: string): spec is ModelSpec =>
  isValidModelSpec(spec) && !THINKING_SUFFIX_PATTERN.test(spec);

export const PermissionMode = Schema.Literals([
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
]);

export type PermissionMode = typeof PermissionMode.Type;

export const DEFAULT_PERMISSION_MODE: PermissionMode = "full-access";

export const READ_ONLY_MODE = "read-only" satisfies PermissionMode;

const MODE_RANK: Readonly<Record<PermissionMode, number>> = {
  "read-only": 0,
  "approval-required": 1,
  "auto-accept-edits": 2,
  auto: 3,
  "full-access": 4,
};

export const isReadOnlyMode = (mode: PermissionMode): boolean =>
  mode === READ_ONLY_MODE;

export const isModeWithin = (
  mode: PermissionMode,
  ceiling: PermissionMode
): boolean => MODE_RANK[mode] <= MODE_RANK[ceiling];

export const clampMode = (
  mode: PermissionMode,
  ceiling: PermissionMode
): PermissionMode => (isModeWithin(mode, ceiling) ? mode : ceiling);

export const Permissions = Schema.Struct({
  mode: PermissionMode,
  allow: Schema.Array(ToolName),
});

export type Permissions = typeof Permissions.Type;

export const DEFAULT_PERMISSIONS: Permissions = {
  mode: DEFAULT_PERMISSION_MODE,
  allow: [],
};

export const withAllowedTool = (
  permissions: Permissions,
  tool: ToolName
): Permissions =>
  permissions.allow.includes(tool)
    ? permissions
    : { ...permissions, allow: [...permissions.allow, tool] };

export const withAllowedTools = (
  permissions: Permissions,
  tools: ReadonlyArray<ToolName>
): Permissions => {
  const added = tools.filter(
    (tool, index) =>
      !permissions.allow.includes(tool) && tools.indexOf(tool) === index
  );

  return added.length === 0
    ? permissions
    : { ...permissions, allow: [...permissions.allow, ...added] };
};

export const Budget = Schema.Struct({
  maxListMicros: Schema.OptionFromNullOr(NonNegativeInt),
  maxTokens: Schema.OptionFromNullOr(NonNegativeInt),
  warnPercent: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
});

export type Budget = typeof Budget.Type;

const sameLimit = (
  left: Option.Option<number>,
  right: Option.Option<number>
): boolean =>
  Option.isNone(left)
    ? Option.isNone(right)
    : Option.isSome(right) && left.value === right.value;

export const sameBudget = (left: Budget, right: Budget): boolean =>
  sameLimit(left.maxListMicros, right.maxListMicros) &&
  sameLimit(left.maxTokens, right.maxTokens) &&
  left.warnPercent === right.warnPercent;

export const BudgetRequest = Schema.Struct({
  maxListMicros: Schema.OptionFromNullOr(Schema.Int),
  maxTokens: Schema.OptionFromNullOr(Schema.Int),
  warnPercent: Schema.Int,
});

export type BudgetRequest = typeof BudgetRequest.Type;

export const isValidBudget = Schema.is(Budget);

export const DEFAULT_WARN_PERCENT = 80;

export const NO_LIMIT_BUDGET: Budget = {
  maxListMicros: Option.none(),
  maxTokens: Option.none(),
  warnPercent: DEFAULT_WARN_PERCENT,
};

export const SpendBasis = Schema.Literals([
  "list_on_plan",
  "metered",
  "unpriced",
]);

export type SpendBasis = typeof SpendBasis.Type;

export const Spent = Schema.Struct({
  tokens: NonNegativeInt,
  listMicros: NonNegativeInt,
  unpricedTokens: NonNegativeInt,
});

export type Spent = typeof Spent.Type;

export const NOTHING_SPENT: Spent = {
  tokens: 0,
  listMicros: 0,
  unpricedTokens: 0,
};

export const SpendReceipt = Schema.Struct({
  model: Schema.OptionFromNullOr(ModelSpec),
  basis: SpendBasis,
  tokens: NonNegativeInt,
  listMicros: NonNegativeInt,
  unpricedTokens: NonNegativeInt,
});

export type SpendReceipt = typeof SpendReceipt.Type;

export const addSpend = (spent: Spent, receipt: SpendReceipt): Spent => ({
  tokens: spent.tokens + receipt.tokens,
  listMicros: spent.listMicros + receipt.listMicros,
  unpricedTokens: spent.unpricedTokens + receipt.unpricedTokens,
});

export const BudgetLine = Schema.Literals(["soft", "hard"]);

export type BudgetLine = typeof BudgetLine.Type;

const reachedPercent = (
  used: number,
  limit: Option.Option<number>,
  percent: number
): boolean => Option.isSome(limit) && used * 100 >= limit.value * percent;

export const budgetLineReached = (
  budget: Budget,
  spent: Spent,
  line: BudgetLine
): boolean => {
  const percent = line === "hard" ? 100 : budget.warnPercent;

  return (
    reachedPercent(spent.listMicros, budget.maxListMicros, percent) ||
    reachedPercent(spent.tokens, budget.maxTokens, percent)
  );
};

export const RelationToParent = Schema.Literals([
  "subagent",
  "workflow_node",
  "judge",
]);

export type RelationToParent = typeof RelationToParent.Type;

export const ThreadLineage = Schema.Struct({
  parentThreadId: ThreadId,
  rootThreadId: ThreadId,
  relation: RelationToParent,
});

export type ThreadLineage = typeof ThreadLineage.Type;

export const ThreadRole = Schema.Literals([
  "project",
  "scratch",
  "subagent",
  "workflow_node",
  "judge",
]);

export type ThreadRole = typeof ThreadRole.Type;

export const threadRoleOf = (
  lineage: Option.Option<ThreadLineage>,
  inScratchProject: boolean
): ThreadRole =>
  Option.match(lineage, {
    onNone: () => (inScratchProject ? "scratch" : "project"),
    onSome: (found) => found.relation,
  });

export const BRIEF_TEXT_MAX_LENGTH = 65_536;

export const BriefText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(BRIEF_TEXT_MAX_LENGTH)
);

export type BriefText = typeof BriefText.Type;

export const isBriefText = Schema.is(BriefText);

export const MESSAGE_TEXT_MAX_LENGTH = BRIEF_TEXT_MAX_LENGTH;

export const briefTextOf = (text: string): Option.Option<BriefText> =>
  Option.liftPredicate(text.trim(), isBriefText);

export const DONE_WHEN_COMMAND_MAX_LENGTH = 4096;

export const DoneWhenCommand = TrimmedNonEmptyString.check(
  Schema.isMaxLength(DONE_WHEN_COMMAND_MAX_LENGTH)
);

export type DoneWhenCommand = typeof DoneWhenCommand.Type;

export const SETTLEMENT_INLINE_LIMIT = 16_000;

export const SettlementText = Schema.String.check(
  Schema.isMaxLength(SETTLEMENT_INLINE_LIMIT)
);

export type SettlementText = typeof SettlementText.Type;

export const ReportStatus = Schema.Literals(["done", "partial", "blocked"]);

export type ReportStatus = typeof ReportStatus.Type;

export const WorkspaceKind = Schema.Literals([
  "ProjectCheckout",
  "GitWorktree",
  "ScratchDir",
  "HandFolder",
]);

export type WorkspaceKind = typeof WorkspaceKind.Type;

export const BranchName = TrimmedNonEmptyString.check(Schema.isMaxLength(255));

export const WorkspacePath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(4096)
);

const ProjectCheckout = Schema.TaggedStruct("ProjectCheckout", {
  branch: Schema.OptionFromNullOr(BranchName),
  path: Schema.OptionFromOptionalNullOr(WorkspacePath, {
    onNoneEncoding: null,
  }),
});

const GitWorktree = Schema.TaggedStruct("GitWorktree", {
  baseRef: BranchName,
  branch: Schema.OptionFromNullOr(BranchName),
  path: Schema.OptionFromNullOr(WorkspacePath),
});

const ScratchDir = Schema.TaggedStruct("ScratchDir", {
  path: Schema.OptionFromNullOr(WorkspacePath),
});

export const HandName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)
).pipe(Schema.brand("HandName"));

export type HandName = typeof HandName.Type;

export const HandPath = Schema.String.check(
  Schema.isPattern(/^\/[^\0\n\r]*$/u),
  Schema.isMaxLength(1024)
).pipe(Schema.brand("HandPath"));

export type HandPath = typeof HandPath.Type;

export const HandFolder = Schema.TaggedStruct("HandFolder", {
  hand: HandName,
  folder: HandPath,
});

export type HandFolder = typeof HandFolder.Type;

export const LocalWorkspace = Schema.Union([
  ProjectCheckout,
  GitWorktree,
  ScratchDir,
]);

export type LocalWorkspace = typeof LocalWorkspace.Type;

export const Workspace = Schema.Union([
  ProjectCheckout,
  GitWorktree,
  ScratchDir,
  HandFolder,
]);

export type Workspace = typeof Workspace.Type;

export const handFolderOf = (workspace: Workspace): Option.Option<HandFolder> =>
  workspace._tag === "HandFolder" ? Option.some(workspace) : Option.none();

export const localWorkspaceOf = (
  workspace: Workspace
): Option.Option<LocalWorkspace> =>
  workspace._tag === "HandFolder" ? Option.none() : Option.some(workspace);

export const workspaceFolderOf = (
  workspace: LocalWorkspace,
  projectRoot: Option.Option<string>
): Option.Option<string> =>
  Option.orElse(workspace.path, () =>
    workspace._tag === "ProjectCheckout" ? projectRoot : Option.none<string>()
  );

const isStartingOrOnPeer = (
  lineage: Option.Option<ThreadLineage>,
  workspace: LocalWorkspace
): boolean =>
  Option.isNone(workspace.path) &&
  Option.exists(lineage, ({ relation }) => relation === "subagent");

export const threadFolderOf = (
  {
    lineage,
    workspace,
  }: {
    readonly lineage: Option.Option<ThreadLineage>;
    readonly workspace: Workspace;
  },
  projectRoot: Option.Option<string>
): Option.Option<string> =>
  workspace._tag === "HandFolder" || isStartingOrOnPeer(lineage, workspace)
    ? Option.none()
    : workspaceFolderOf(workspace, projectRoot);

export const AttachmentKind = Schema.Literals([
  "image",
  "text",
  "pdf",
  "docx",
  "file",
  "html",
]);

export type AttachmentKind = typeof AttachmentKind.Type;

export const AttachmentName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(255)
);

export const MimeType = TrimmedNonEmptyString.check(Schema.isMaxLength(100));

export type MimeType = typeof MimeType.Type;

export const Sha256Hex = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u)
);

export const AttachmentRef = Schema.Struct({
  id: AttachmentId,
  name: AttachmentName,
  mimeType: MimeType,
  sizeBytes: PositiveInt,
  kind: AttachmentKind,
  sha256: Sha256Hex,
});

export type AttachmentRef = typeof AttachmentRef.Type;

export const AttachmentPreparation = Schema.Struct({
  preparedMimeType: Schema.OptionFromNullOr(MimeType),
  pages: Schema.OptionFromNullOr(NonNegativeInt),
  textChars: Schema.OptionFromNullOr(NonNegativeInt),
  textTruncated: Schema.Boolean,
});

export type AttachmentPreparation = typeof AttachmentPreparation.Type;

export const NOTHING_PREPARED: AttachmentPreparation = {
  preparedMimeType: Option.none(),
  pages: Option.none(),
  textChars: Option.none(),
  textTruncated: false,
};

export const PreparedAttachment = Schema.Struct({
  ref: AttachmentRef,
  preparation: AttachmentPreparation,
});

export type PreparedAttachment = typeof PreparedAttachment.Type;

export const RunActivity = Schema.Literals([
  "preparing",
  "idle",
  "working",
  "failed",
  "stopped",
]);

export type RunActivity = typeof RunActivity.Type;

export const RunFailureClass = Schema.Literals([
  "usage_limit",
  "provider_error",
  "transport_error",
  "brain_restart",
  "unknown",
]);

export type RunFailureClass = typeof RunFailureClass.Type;

export const RunOutcome = Schema.Literals(["completed", "failed", "stopped"]);

export type RunOutcome = typeof RunOutcome.Type;

export const SubagentStopPolicy = Schema.Literals(["keep", "stop"]);

export type SubagentStopPolicy = typeof SubagentStopPolicy.Type;

export const ScriptHash = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128)
).pipe(Schema.brand("ScriptHash"));

export type ScriptHash = typeof ScriptHash.Type;

export const EnvelopeModel = Schema.Struct({
  spec: ModelSpec,
  write: Schema.Boolean,
});

export type EnvelopeModel = typeof EnvelopeModel.Type;

export const WorkflowEnvelope = Schema.Struct({
  scriptHash: ScriptHash,
  models: Schema.Array(EnvelopeModel),
  modes: Schema.Array(PermissionMode),
  maxNodes: PositiveInt.check(Schema.isLessThanOrEqualTo(1000)),
  budget: Budget,
});

export type WorkflowEnvelope = typeof WorkflowEnvelope.Type;

export const CallSite = Schema.Struct({
  line: PositiveInt,
  column: PositiveInt,
  model: Schema.OptionFromNullOr(ModelSpec),
  label: DisplayText,
  phase: Schema.OptionFromNullOr(Title),
  schemaName: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  write: Schema.Boolean,
  maxCount: Schema.OptionFromNullOr(PositiveInt),
});

export type CallSite = typeof CallSite.Type;

export const NodeStatus = Schema.Literals([
  "queued",
  "running",
  "held",
  "unknown",
  "done",
  "failed",
  "stopped",
  "refused",
]);

export type NodeStatus = typeof NodeStatus.Type;

export const isNodeStatusFinal = (status: NodeStatus): boolean =>
  status === "done" ||
  status === "failed" ||
  status === "stopped" ||
  status === "refused";

export const JudgeKind = Schema.Literals(["user", "model", "command"]);

export type JudgeKind = typeof JudgeKind.Type;

export const Judge = Schema.Union([
  Schema.TaggedStruct("user", {}),
  Schema.TaggedStruct("model", {
    spec: Schema.OptionFromNullOr(ModelSpec),
    rubric: DisplayText,
  }),
  Schema.TaggedStruct("command", {
    argv: Schema.NonEmptyArray(Schema.String),
    expectExit: NonNegativeInt,
    timeoutSec: PositiveInt.check(Schema.isLessThanOrEqualTo(3600)),
  }),
]);

export type Judge = typeof Judge.Type;

export const CriterionSpec = Schema.Struct({
  id: CriterionId,
  text: DisplayText,
  judge: Judge,
});

export type CriterionSpec = typeof CriterionSpec.Type;

export const hasUniqueCriteria = (
  criteria: ReadonlyArray<CriterionSpec>
): boolean =>
  criteria.length > 0 &&
  new Set(criteria.map((criterion) => criterion.id)).size === criteria.length;

export const CriterionState = Schema.Literals(["pending", "met", "not_met"]);

export type CriterionState = typeof CriterionState.Type;

export const VerdictEvidence = Schema.Struct({
  exitCode: Schema.OptionFromNullOr(Schema.Int),
  outputTail: Schema.OptionFromNullOr(
    Schema.String.check(Schema.isMaxLength(32_768))
  ),
  commit: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  model: Schema.OptionFromNullOr(ModelSpec),
  note: Note,
});

export type VerdictEvidence = typeof VerdictEvidence.Type;

export const Verdict = Schema.Struct({
  ok: Schema.Boolean,
  judge: JudgeKind,
  judgeRunId: Schema.OptionFromNullOr(JudgeRunId),
  evidence: VerdictEvidence,
  at: Schema.DateTimeUtc,
});

export type Verdict = typeof Verdict.Type;

export const ApprovalKind = Schema.Literals([
  "tool_gate",
  "subagent_brief",
  "question",
  "workflow_launch",
  "budget_raise",
  "goal_criteria",
  "secret_request",
]);

export type ApprovalKind = typeof ApprovalKind.Type;

export const ApprovalRoute = Schema.Literals(["user", "parent"]);

export type ApprovalRoute = typeof ApprovalRoute.Type;

export const ToolGatePayload = Schema.TaggedStruct("tool_gate", {
  toolName: ToolName,
  summary: DisplayText,
});

export const SubagentBriefPayload = Schema.TaggedStruct("subagent_brief", {
  title: Title,
  task: DisplayText,
  model: Schema.OptionFromNullOr(ModelSpec),
  mode: PermissionMode,
  budget: Budget,
  workspace: LocalWorkspace,
});

export type SubagentBriefPayload = typeof SubagentBriefPayload.Type;

export const QUESTION_PAYLOAD_MAX_OPTIONS = 9;

const QuestionOptions = Schema.Array(DisplayText).check(
  Schema.isMaxLength(QUESTION_PAYLOAD_MAX_OPTIONS)
);

export const RICH_QUESTIONS_MAX = 4;

export const RichQuestionOption = Schema.Struct({
  label: DisplayText,
  description: DisplayText,
});

export type RichQuestionOption = typeof RichQuestionOption.Type;

export const RichQuestion = Schema.Struct({
  header: DisplayText,
  question: DisplayText,
  options: Schema.Array(RichQuestionOption).check(
    Schema.isMaxLength(QUESTION_PAYLOAD_MAX_OPTIONS)
  ),
  multiSelect: Schema.Boolean,
  allowCustom: Schema.Boolean,
});

export type RichQuestion = typeof RichQuestion.Type;

export const RichQuestions = Schema.Array(RichQuestion).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(RICH_QUESTIONS_MAX)
);

export const QuestionPayload = Schema.TaggedStruct("question", {
  question: DisplayText,
  options: QuestionOptions,
  reasonFor: QuestionOptions.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
  questions: Schema.OptionFromOptionalNullOr(RichQuestions, {
    onNoneEncoding: null,
  }),
  blocking: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(true))
  ),
});

export type QuestionPayload = typeof QuestionPayload.Type;

export const WorkflowEstimate = Schema.Struct({
  tokensLow: NonNegativeInt,
  tokensHigh: NonNegativeInt,
});

export type WorkflowEstimate = typeof WorkflowEstimate.Type;

export const LaunchPlan = Schema.Struct({
  name: Title,
  description: DisplayText,
  callSites: Schema.Array(CallSite),
  unbounded: Schema.Boolean,
  estimate: WorkflowEstimate,
  nodeCap: PositiveInt,
  models: Schema.Array(EnvelopeModel),
  args: Schema.OptionFromNullOr(Schema.Json),
});

export type LaunchPlan = typeof LaunchPlan.Type;

export const WorkflowLaunchPayload = Schema.TaggedStruct("workflow_launch", {
  workflowId: WorkflowId,
  scriptHash: ScriptHash,
  nodeCount: NonNegativeInt,
  budget: Budget,
  plan: Schema.OptionFromOptionalKey(LaunchPlan),
});

export const BudgetRaisePayload = Schema.TaggedStruct("budget_raise", {
  from: Budget,
  to: Budget,
  spent: Spent,
});

export const GoalCriteriaPayload = Schema.TaggedStruct("goal_criteria", {
  objective: DisplayText,
  criteria: Schema.NonEmptyArray(CriterionSpec).check(Schema.isMaxLength(32)),
});

export const SECRET_VALUE_MAX_LENGTH = 16_384;

export const SecretLabel = TrimmedNonEmptyString.check(Schema.isMaxLength(120));

export const SecretRequestPayload = Schema.TaggedStruct("secret_request", {
  label: SecretLabel,
  reason: DisplayText,
});

export type SecretRequestPayload = typeof SecretRequestPayload.Type;

export const ApprovalPayload = Schema.Union([
  ToolGatePayload,
  SubagentBriefPayload,
  QuestionPayload,
  WorkflowLaunchPayload,
  BudgetRaisePayload,
  GoalCriteriaPayload,
  SecretRequestPayload,
]);

export type ApprovalPayload = typeof ApprovalPayload.Type;

export const ToolGateDecision = Schema.Literals([
  "accept_once",
  "accept_for_thread",
  "accept_always",
  "decline",
]);

export type ToolGateDecision = typeof ToolGateDecision.Type;

export const APPROVE_STEP_TOOL = "approve";

export const HAND_COMMAND_TOOL = "hand_command";

export const HAND_EDIT_TOOL = "hand_edit";

const TAKES_NO_NOTE: ReadonlySet<string> = new Set([
  HAND_COMMAND_TOOL,
  HAND_EDIT_TOOL,
]);

export const toolGateTakesNote = (toolName: string): boolean =>
  !TAKES_NO_NOTE.has(toolName);

const ASKED_EVERY_TIME: ReadonlySet<string> = new Set([
  APPROVE_STEP_TOOL,
  HAND_COMMAND_TOOL,
  HAND_EDIT_TOOL,
]);

export const toolGateOffers = (
  toolName: string,
  decision: ToolGateDecision
): boolean =>
  !ASKED_EVERY_TIME.has(toolName) ||
  decision === "accept_once" ||
  decision === "decline";

export const BriefDecision = Schema.Literals(["go", "send_back", "decline"]);

export const QuestionDecision = Schema.Literals(["answer", "decline"]);

export const LaunchDecision = Schema.Literals([
  "go",
  "run_on_one",
  "send_back",
  "decline",
]);

export type LaunchDecision = typeof LaunchDecision.Type;

export const AcceptDecision = Schema.Literals(["accept", "decline"]);

export type AcceptDecision = typeof AcceptDecision.Type;

export const ToolGateAnswer = Schema.TaggedStruct("tool_gate", {
  decision: ToolGateDecision,
  note: Note,
  refusedReadOnly: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false))
  ),
});

export const SubagentBriefAnswer = Schema.TaggedStruct("subagent_brief", {
  decision: BriefDecision,
  note: Note,
  budget: Schema.OptionFromNullOr(Budget),
});

export const RichAnswer = Schema.Struct({
  picked: Schema.Array(DisplayText).check(
    Schema.isMaxLength(QUESTION_PAYLOAD_MAX_OPTIONS)
  ),
  custom: Schema.OptionFromOptionalNullOr(DisplayText, {
    onNoneEncoding: null,
  }),
});

export type RichAnswer = typeof RichAnswer.Type;

export const QuestionAnswer = Schema.TaggedStruct("question", {
  decision: QuestionDecision,
  text: DisplayText,
  reason: Schema.OptionFromOptionalNullOr(DisplayText, {
    onNoneEncoding: null,
  }),
  answers: Schema.OptionFromOptionalNullOr(
    Schema.Array(RichAnswer).check(Schema.isMaxLength(RICH_QUESTIONS_MAX)),
    { onNoneEncoding: null }
  ),
});

export type QuestionAnswer = typeof QuestionAnswer.Type;

const customOf = (answer: RichAnswer): Option.Option<string> =>
  Option.filter(
    Option.map(answer.custom, (text) => text.trim()),
    (text) => text !== ""
  );

export const richAnswerFits = (
  question: RichQuestion,
  answer: RichAnswer
): boolean => {
  const labels = new Set(question.options.map((option) => option.label));
  const custom = customOf(answer);
  const chosen = answer.picked.length + (Option.isSome(custom) ? 1 : 0);

  return (
    answer.picked.every((label) => labels.has(label)) &&
    new Set(answer.picked).size === answer.picked.length &&
    (question.allowCustom || Option.isNone(custom)) &&
    chosen > 0 &&
    (question.multiSelect || chosen === 1)
  );
};

export const richAnswerText = (
  questions: ReadonlyArray<RichQuestion>,
  answers: ReadonlyArray<RichAnswer>
): string =>
  questions
    .flatMap((question, index) => {
      const answer = answers[index];

      return answer === undefined
        ? []
        : [
            `${question.header}: ${[
              ...answer.picked,
              ...Option.toArray(customOf(answer)),
            ].join(", ")}`,
          ];
    })
    .join("\n");

export const richAnswersFit = (
  questions: ReadonlyArray<RichQuestion>,
  answers: ReadonlyArray<RichAnswer>
): boolean =>
  questions.length === answers.length &&
  questions.every((question, index) => {
    const answer = answers[index];

    return answer !== undefined && richAnswerFits(question, answer);
  });

export const WorkflowLaunchAnswer = Schema.TaggedStruct("workflow_launch", {
  decision: LaunchDecision,
  note: Note,
  budget: Schema.OptionFromNullOr(Budget),
});

export type WorkflowLaunchAnswer = typeof WorkflowLaunchAnswer.Type;

export const BudgetRaiseAnswer = Schema.TaggedStruct("budget_raise", {
  decision: AcceptDecision,
  note: Note,
});

export const GoalCriteriaAnswer = Schema.TaggedStruct("goal_criteria", {
  decision: AcceptDecision,
  note: Note,
});

export const SecretDecision = Schema.Literals(["provided", "declined"]);

export type SecretDecision = typeof SecretDecision.Type;

export const SecretRequestAnswer = Schema.TaggedStruct("secret_request", {
  decision: SecretDecision,
});

export const ApprovalAnswer = Schema.Union([
  ToolGateAnswer,
  SubagentBriefAnswer,
  QuestionAnswer,
  WorkflowLaunchAnswer,
  BudgetRaiseAnswer,
  GoalCriteriaAnswer,
  SecretRequestAnswer,
]);

export type ApprovalAnswer = typeof ApprovalAnswer.Type;

export const answerNeedsDecision = (answer: ApprovalAnswer): boolean =>
  (answer._tag === "tool_gate" &&
    (answer.decision === "accept_for_thread" ||
      answer.decision === "accept_always")) ||
  (answer._tag === "subagent_brief" && answer.decision === "go") ||
  answer._tag === "workflow_launch" ||
  ((answer._tag === "budget_raise" || answer._tag === "goal_criteria") &&
    answer.decision === "accept");

export const Decider = Schema.Union([
  Schema.TaggedStruct("User", {
    deviceId: Schema.OptionFromNullOr(DeviceId),
  }),
  Schema.TaggedStruct("ParentThread", { threadId: ThreadId }),
  Schema.TaggedStruct("Peer", { brainId: BrainId }),
  Schema.TaggedStruct("Mode", { mode: PermissionMode }),
  Schema.TaggedStruct("Envelope", {
    workflowId: WorkflowId,
    approvalId: ApprovalId,
  }),
  Schema.TaggedStruct("Judge", { judgeRunId: JudgeRunId }),
  Schema.TaggedStruct("System", {
    why: Schema.Literals(["run-stopped", "boot", "superseded"]),
  }),
]);

export type Decider = typeof Decider.Type;

export const ProviderKind = Schema.Literals([
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "opencode-go",
  "bedrock",
  "claude-bridge",
  "ollama",
  "openai-compatible",
]);

export type ProviderKind = typeof ProviderKind.Type;

export const ENDPOINT_PROVIDER_KINDS: ReadonlyArray<ProviderKind> = [
  "ollama",
  "openai-compatible",
];

export const isEndpointProvider = (kind: ProviderKind): boolean =>
  ENDPOINT_PROVIDER_KINDS.includes(kind);

export const ProviderAuthKind = Schema.Literals(["api", "oauth", "custom"]);

export type ProviderAuthKind = typeof ProviderAuthKind.Type;

export const CredentialSource = Schema.Literals([
  "vault",
  "env",
  "pi-host",
  "custom",
]);

export type CredentialSource = typeof CredentialSource.Type;

export const KEY_PREFIX_MAX_LENGTH = 8;

export const KeyPrefix = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]+$/u),
  Schema.isMaxLength(KEY_PREFIX_MAX_LENGTH)
);

export const ProviderHealth = Schema.Literals([
  "unknown",
  "ok",
  "limited",
  "failing",
]);

export type ProviderHealth = typeof ProviderHealth.Type;

export const UsageReading = Schema.Literals([
  "read",
  "unreadable",
  "unsupported",
]);

export type UsageReading = typeof UsageReading.Type;

export const PlanWindow = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: DisplayText,
  used: Schema.OptionFromNullOr(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))
  ),
  resetsAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  exhausted: Schema.Boolean,
});

export type PlanWindow = typeof PlanWindow.Type;

export const DevicePlatform = Schema.Literals([
  "desktop",
  "iphone",
  "android",
  "tablet",
  "cli",
]);

export type DevicePlatform = typeof DevicePlatform.Type;

export const EndpointHost = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d{1,5})?$/u),
  Schema.isMaxLength(253)
);

export const PushMetadata = Schema.Struct({ endpointHost: EndpointHost });

export type PushMetadata = typeof PushMetadata.Type;

export const PeerCapabilities = Schema.Struct({
  protocolVersion: PositiveInt,
  delegation: Schema.Boolean,
  handoff: Schema.Boolean,
});

export type PeerCapabilities = typeof PeerCapabilities.Type;

export const PeerHealth = Schema.Literals([
  "unknown",
  "ok",
  "unreachable",
  "unauthorized",
]);

export type PeerHealth = typeof PeerHealth.Type;

export const ExecutorGrantStatus = Schema.Literals([
  "connected",
  "needs-sign-in",
  "unreachable",
  "disabled",
]);

export type ExecutorGrantStatus = typeof ExecutorGrantStatus.Type;

export const PeerOrigin = Schema.OptionFromNullOr(BrainId);

export type PeerOrigin = typeof PeerOrigin.Type;

export const OptionFromAbsentOrNull = <S extends Schema.Constraint>(
  schema: S
): Schema.OptionFromOptionalNullOr<S> =>
  Schema.OptionFromOptionalNullOr(schema, { onNoneEncoding: null });
