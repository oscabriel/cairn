import type { WorkflowEstimate } from "@cairn/protocol/Policy";
import type {
  NodeState,
  WorkflowSpent,
  WorkflowState,
} from "@cairn/protocol/Workflows";
import { NodeRecord, WorkflowRecord } from "@cairn/protocol/Workflows";
import { Option, Predicate, Schema } from "effect";

export type NodeStatus =
  | "queued"
  | "running"
  | "held"
  | "unknown"
  | "done"
  | "failed"
  | "stopped"
  | "refused";

export interface StepsNode {
  readonly node: NodeRecord;
  readonly status: NodeStatus;
  readonly endedAt: Option.Option<number>;
}

export type PhaseState = "pending" | "running" | "done";

export interface StepsPhase {
  readonly index: number;
  readonly title: string;
  readonly detail: Option.Option<string>;
  readonly members: ReadonlyArray<StepsNode>;
  readonly state: PhaseState;
  readonly settledCount: number;
}

export interface WorkflowGroup {
  readonly workflow: WorkflowRecord;
  readonly phases: ReadonlyArray<StepsPhase>;
  readonly unphasedNodes: ReadonlyArray<StepsNode>;
}

const LIVE: ReadonlySet<NodeStatus> = new Set<NodeStatus>([
  "queued",
  "running",
  "held",
  "unknown",
]);

export const isLiveNodeStatus = (status: NodeStatus): boolean =>
  LIVE.has(status);

export const isEndedNodeStatus = (status: NodeStatus): boolean =>
  !LIVE.has(status);

const STATUS_OF_STATE: Record<NodeState, NodeStatus> = {
  reserved: "queued",
  running: "running",
  held: "held",
  settled: "done",
  failed: "failed",
  stopped: "stopped",
  refused: "refused",
  start_unknown: "unknown",
  stop_unknown: "unknown",
};

const ENDING_OF: Record<WorkflowState, Option.Option<NodeStatus>> = {
  proposed: Option.none(),
  approved: Option.none(),
  running: Option.none(),
  finished: Option.some("stopped"),
  failed: Option.some("failed"),
  stopped: Option.some("stopped"),
  declined: Option.some("stopped"),
};

const stepsNode = (workflow: WorkflowRecord, node: NodeRecord): StepsNode => {
  const own = STATUS_OF_STATE[node.state];

  const status = isLiveNodeStatus(own)
    ? Option.getOrElse(ENDING_OF[workflow.state], () => own)
    : own;

  const endedAt = isEndedNodeStatus(status)
    ? Option.fromNullOr(node.endedAt).pipe(
        Option.orElse(() =>
          node.startedAt === null || node.receipt === null
            ? Option.none()
            : Option.some(node.startedAt + node.receipt.durationMs)
        ),
        Option.orElse(() => Option.fromNullOr(workflow.endedAt))
      )
    : Option.none();

  return { node, status, endedAt };
};

const byIndex = (a: StepsNode, b: StepsNode) =>
  a.node.index - b.node.index || a.node.id.localeCompare(b.node.id);

const phasesOf = (
  workflow: WorkflowRecord,
  nodes: ReadonlyArray<StepsNode>
): ReadonlyArray<StepsPhase> => {
  const known = new Map<string, Option.Option<string>>();

  for (const phase of workflow.phases) {
    if (!known.has(phase.title)) {
      known.set(phase.title, Option.fromNullOr(phase.detail));
    }
  }

  for (const { node } of nodes) {
    if (node.phase !== null && !known.has(node.phase)) {
      known.set(node.phase, Option.none());
    }
  }

  return Array.from(known, ([title, detail], index) => {
    const members = nodes.filter(({ node }) => node.phase === title);

    const settledCount = members.filter((member) =>
      isEndedNodeStatus(member.status)
    ).length;

    let state: PhaseState = "done";

    if (members.length === 0) {
      state = "pending";
    } else if (members.some((member) => isLiveNodeStatus(member.status))) {
      state = "running";
    }

    return { index, title, detail, members, state, settledCount };
  });
};

const firstSeenAt = (workflow: WorkflowRecord) =>
  Option.orElse(Option.fromNullOr(workflow.startedAt), () =>
    Option.fromNullOr(workflow.decidedAt)
  );

const byFirstSeen = (a: WorkflowRecord, b: WorkflowRecord) => {
  const left = firstSeenAt(a);
  const right = firstSeenAt(b);

  const time =
    Option.isSome(left) && Option.isSome(right)
      ? left.value - right.value
      : Number(Option.isNone(left)) - Number(Option.isNone(right));

  return time || a.id.localeCompare(b.id, "en", { numeric: true });
};

export const deriveWorkflowGroups = (
  records: ReadonlyArray<WorkflowRecord>
): ReadonlyArray<WorkflowGroup> =>
  records.toSorted(byFirstSeen).map((workflow) => {
    const nodes = Object.values(workflow.nodes)
      .map((node) => stepsNode(workflow, node))
      .toSorted(byIndex);

    return {
      workflow,
      phases: phasesOf(workflow, nodes),
      unphasedNodes: nodes.filter(({ node }) => node.phase === null),
    };
  });

const LenientRecord = Schema.Struct({
  ...WorkflowRecord.fields,
  nodes: Schema.Record(Schema.String, Schema.Json),
});

const decodeLenient = Schema.decodeUnknownOption(LenientRecord);

const NodeLeaves = Schema.Struct({ ...NodeRecord.fields, model: Schema.Json });

const decodeNodeLeaves = Schema.decodeUnknownOption(NodeLeaves);

const isAskedModel = Schema.is(NodeRecord.fields.model);

const decodeNode = (raw: Schema.Json): Option.Option<NodeRecord> =>
  Option.map(decodeNodeLeaves(raw), (node) => ({
    ...node,
    model: isAskedModel(node.model) ? node.model : null,
  }));

export const workflowRecordsOf = (
  document: Schema.Json | undefined
): ReadonlyArray<WorkflowRecord> => {
  if (!Predicate.isObject(document) || Array.isArray(document)) {
    return [];
  }

  const { items } = document;

  if (!Predicate.isObject(items) || Array.isArray(items)) {
    return [];
  }

  return Object.values(items).flatMap((raw) =>
    Option.toArray(
      Option.map(decodeLenient(raw), (record) => ({
        ...record,
        nodes: Object.fromEntries(
          Object.entries(record.nodes).flatMap(([id, node]) =>
            Option.toArray(
              Option.map(decodeNode(node), (decoded) => [id, decoded] as const)
            )
          )
        ),
      }))
    )
  );
};

export const workflowGroupsOf = (
  document: Schema.Json | undefined
): ReadonlyArray<WorkflowGroup> =>
  deriveWorkflowGroups(workflowRecordsOf(document));

export type PhaseLabel =
  | "running"
  | "failed"
  | "stopped"
  | "done"
  | "not started";

export const phaseLabel = (phase: StepsPhase): PhaseLabel => {
  if (phase.state === "running") {
    return "running";
  }

  if (phase.members.some((member) => member.status === "failed")) {
    return "failed";
  }

  if (
    phase.members.some(
      (member) => member.status === "stopped" || member.status === "refused"
    )
  ) {
    return "stopped";
  }

  return phase.state === "done" ? "done" : "not started";
};

export interface WorkflowHeadline {
  readonly title: string;
  readonly description: Option.Option<string>;
  readonly nodes: Option.Option<string>;
}

const TALLY_ORDER = [
  "working",
  "done",
  "failed",
  "stopped",
  "refused",
] as const;

type TallyKey = (typeof TALLY_ORDER)[number];

const TALLY_KEY: Record<NodeStatus, TallyKey> = {
  queued: "working",
  running: "working",
  held: "working",
  unknown: "working",
  done: "done",
  failed: "failed",
  stopped: "stopped",
  refused: "refused",
};

export const workflowHeadline = (group: WorkflowGroup): WorkflowHeadline => {
  const members = [
    ...group.phases.flatMap((phase) => phase.members),
    ...group.unphasedNodes,
  ];

  const counts = new Map<TallyKey, number>();

  for (const member of members) {
    const key = TALLY_KEY[member.status];

    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const { name, description } = group.workflow;

  const tally = TALLY_ORDER.flatMap((key) => {
    const count = counts.get(key);

    return count === undefined ? [] : [`${String(count)} ${key}`];
  });

  return {
    title: name,
    description:
      description.trim() === "" || description === name
        ? Option.none()
        : Option.some(description),
    nodes:
      members.length === 0
        ? Option.none()
        : Option.some(
            [
              `${String(members.length)} ${members.length === 1 ? "node" : "nodes"}`,
              ...tally,
            ].join(" · ")
          ),
  };
};

export interface BudgetLine {
  readonly limit: number;
  readonly soft: number;
  readonly remaining: number;
}

export interface WorkflowTotals {
  readonly nodes: Readonly<Record<NodeStatus, number>>;
  readonly spent: WorkflowSpent;
  readonly listMicros: Option.Option<number>;
  readonly tokenBudget: Option.Option<BudgetLine>;
  readonly listMicrosBudget: Option.Option<BudgetLine>;
  readonly estimate: Option.Option<WorkflowEstimate>;
}

const budgetLine = (
  limit: number | null,
  warnAt: number,
  spent: number
): Option.Option<BudgetLine> =>
  limit === null
    ? Option.none()
    : Option.some({
        limit,
        soft: Math.floor(limit * warnAt),
        remaining: Math.max(0, limit - spent),
      });

export const workflowTotals = (group: WorkflowGroup): WorkflowTotals => {
  const nodes: Record<NodeStatus, number> = {
    queued: 0,
    running: 0,
    held: 0,
    unknown: 0,
    done: 0,
    failed: 0,
    stopped: 0,
    refused: 0,
  };

  for (const member of [
    ...group.phases.flatMap((phase) => phase.members),
    ...group.unphasedNodes,
  ]) {
    nodes[member.status] += 1;
  }

  const { budget, spent, estimate } = group.workflow;

  return {
    nodes,
    spent,
    listMicros:
      spent.tokens > 0 && spent.unpricedTokens >= spent.tokens
        ? Option.none()
        : Option.some(spent.listMicros),
    tokenBudget: budgetLine(budget.maxTokens, budget.warnAt, spent.tokens),
    listMicrosBudget: budgetLine(
      budget.maxListMicros,
      budget.warnAt,
      spent.listMicros
    ),
    estimate: Option.fromNullOr(estimate),
  };
};

export interface LogLine {
  readonly at: number;
  readonly text: string;
}

export const workflowLog = (workflow: WorkflowRecord): ReadonlyArray<LogLine> =>
  Object.entries(workflow.log)
    .toSorted(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))
    .map(([, line]) => ({ at: line.at, text: line.text }));
