import { ThreadId } from "@cairn/protocol/Ids";
import type { ApprovalRecord } from "@cairn/protocol/Policy";
import { APPROVALS_DOCUMENT } from "@cairn/protocol/Policy";
import type { ThreadShell } from "@cairn/protocol/Shell";
import {
  BRIEF_ANSWER_ENTRY,
  CHILD_DOCUMENT,
  ChildDocument,
  SettlementOutcome,
  SUBAGENT_RESULT_ENTRY,
  SubagentRecord,
  SUBAGENTS_DOCUMENT,
} from "@cairn/protocol/Subagents";
import type { SubagentStatus } from "@cairn/protocol/Subagents";
import type { Entry } from "@cairn/protocol/Thread";
import { Option, Predicate, Schema, Struct } from "effect";

import { approvalRecordsOf } from "./PendingRequests.ts";
import type { SubagentRequest } from "./SubagentRollup.ts";
import type { StateLook, ThreadStateRow, ThreadStatus } from "./ThreadState.ts";
import { STATE_LOOKS, THREAD_LABELS, threadStatus } from "./ThreadState.ts";

export const SPAWN_TOOL = "subagent_spawn";

export type SubagentState =
  | "go"
  | "declined"
  | "sent-back"
  | "expired"
  | "cancelled"
  | "unstarted"
  | "approval"
  | "input"
  | "asking-parent"
  | "working"
  | "waiting"
  | "limited"
  | "done"
  | "failed"
  | "stopped";

export type SubagentLabel = StateLook;

export const SUBAGENT_LABELS: Readonly<Record<SubagentState, SubagentLabel>> = {
  go: THREAD_LABELS.go,
  declined: STATE_LOOKS.declined,
  "sent-back": STATE_LOOKS["sent-back"],
  expired: STATE_LOOKS.expired,
  cancelled: STATE_LOOKS.cancelled,
  unstarted: STATE_LOOKS.unstarted,
  approval: THREAD_LABELS.approval,
  input: THREAD_LABELS.input,
  "asking-parent": THREAD_LABELS["asking-parent"],
  working: THREAD_LABELS.working,
  waiting: THREAD_LABELS.waiting,
  limited: THREAD_LABELS.limited,
  done: THREAD_LABELS.done,
  failed: THREAD_LABELS.failed,
  stopped: STATE_LOOKS.stopped,
};

const TERMINAL: ReadonlySet<SubagentState> = new Set<SubagentState>([
  "declined",
  "sent-back",
  "expired",
  "cancelled",
  "unstarted",
  "done",
  "failed",
  "stopped",
]);

export const isTerminalSubagentState = (state: SubagentState): boolean =>
  TERMINAL.has(state);

export const isActiveSubagentState = (state: SubagentState): boolean =>
  !TERMINAL.has(state);

export const formatSubagentDisplayTitle = (title: string): string => {
  const displayTitle = title.replace(/^Subagent:\s*/iu, "").trim();

  if (displayTitle === "") {
    return "Subagent";
  }

  return displayTitle.length > 80
    ? `${displayTitle.slice(0, 77)}...`
    : displayTitle;
};

export const subagentDetailPreview = (input: {
  readonly state: SubagentState;
  readonly result: Option.Option<string>;
  readonly progress: Option.Option<string>;
}): Option.Option<string> => {
  const result = Option.filter(
    Option.map(input.result, (text) => text.trim()),
    (text) => text !== ""
  );

  const progress = Option.filter(
    Option.map(input.progress, (text) => text.trim()),
    (text) => text !== ""
  );

  const detail = isTerminalSubagentState(input.state)
    ? Option.orElse(result, () => progress)
    : Option.orElse(progress, () => result);

  return Option.map(detail, (text) => {
    const compact = text.replaceAll(/\s+/gu, " ");

    return compact.length > 280
      ? `${compact.slice(0, 280).trimEnd()}…`
      : compact;
  });
};

export interface SubagentGroupSummary {
  readonly label: string;
  readonly active: boolean;
  readonly failed: boolean;
}

export const subagentGroupSummary = (
  members: ReadonlyArray<{ readonly state: SubagentState }>
): SubagentGroupSummary => ({
  label: `${members.length} ${members.length === 1 ? "subagent" : "subagents"}`,
  active: members.some(({ state }) => isActiveSubagentState(state)),
  failed: members.some(({ state }) => state === "failed"),
});

type TallyKey =
  | "need you"
  | "asking"
  | "working"
  | "held"
  | "done"
  | "failed"
  | "stopped"
  | "not started";

const TALLY_ORDER: ReadonlyArray<TallyKey> = [
  "need you",
  "asking",
  "working",
  "held",
  "done",
  "failed",
  "stopped",
  "not started",
];

const TALLY_OF: Readonly<Record<SubagentState, TallyKey>> = {
  go: "need you",
  approval: "need you",
  input: "need you",
  "asking-parent": "asking",
  working: "working",
  waiting: "working",
  limited: "held",
  done: "done",
  failed: "failed",
  stopped: "stopped",
  declined: "not started",
  "sent-back": "not started",
  expired: "not started",
  cancelled: "not started",
  unstarted: "not started",
};

export const summarizeSubagentStates = (
  states: ReadonlyArray<SubagentState>
): string => {
  const counts = new Map<TallyKey, number>();

  for (const state of states) {
    const key = TALLY_OF[state];

    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return TALLY_ORDER.flatMap((key) => {
    const count = counts.get(key);

    return count === undefined ? [] : [`${count} ${key}`];
  }).join(" · ");
};

export interface SubagentTiming {
  readonly startedAt: Option.Option<number>;
  readonly completedAt: Option.Option<number>;
}

export const subagentGroupTiming = (
  members: ReadonlyArray<SubagentTiming & { readonly state: SubagentState }>
): SubagentTiming => {
  const starts = members.flatMap(({ startedAt }) => Option.toArray(startedAt));

  const ends = members.flatMap(({ completedAt }) =>
    Option.toArray(completedAt)
  );

  const live = members.some(({ state }) => isActiveSubagentState(state));
  const endUnknown = ends.length < members.length;

  return {
    startedAt:
      starts.length === 0 ? Option.none() : Option.some(Math.min(...starts)),
    completedAt:
      live || endUnknown || ends.length === 0
        ? Option.none()
        : Option.some(Math.max(...ends)),
  };
};

export interface SpawnCall {
  readonly callId: string;
  readonly description: string;
  readonly createdAt: number;
  readonly result: "pending" | "ok" | "error";
}

const ToolCallPart = Schema.Struct({
  type: Schema.Literal("toolCall"),
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.optionalKey(Schema.Json),
});

const AssistantModel = Schema.Struct({
  role: Schema.Literal("assistant"),
  content: Schema.Array(Schema.Json),
  timestamp: Schema.Finite,
});

const ToolResultModel = Schema.Struct({
  role: Schema.Literal("toolResult"),
  toolCallId: Schema.String,
  isError: Schema.Boolean,
});

const SpawnArguments = Schema.Struct({ description: Schema.String });

const decodeAssistant = Schema.decodeUnknownOption(AssistantModel);

const decodeToolCall = Schema.decodeUnknownOption(ToolCallPart);

const decodeToolResult = Schema.decodeUnknownOption(ToolResultModel);

const decodeSpawnArguments = Schema.decodeUnknownOption(SpawnArguments);

const firstModel = (entry: Entry): Option.Option<Schema.Json> =>
  Option.fromUndefinedOr(entry.model?.[0]);

const resultOf = (isError: boolean | undefined): SpawnCall["result"] => {
  if (isError === undefined) {
    return "pending";
  }

  return isError ? "error" : "ok";
};

export const spawnCallsOf = (
  entries: ReadonlyArray<Entry>
): ReadonlyArray<SpawnCall> => {
  const results = new Map<string, boolean>();

  for (const entry of entries) {
    if (entry.kind !== "pi.tool-result") {
      continue;
    }

    Option.map(Option.flatMap(firstModel(entry), decodeToolResult), (result) =>
      results.set(result.toolCallId, result.isError)
    );
  }

  return entries.flatMap((entry) => {
    if (entry.kind !== "pi.assistant") {
      return [];
    }

    return Option.match(Option.flatMap(firstModel(entry), decodeAssistant), {
      onNone: () => [],
      onSome: (message) =>
        message.content.flatMap((part) =>
          Option.match(
            Option.filter(
              decodeToolCall(part),
              (call) => call.name === SPAWN_TOOL
            ),
            {
              onNone: () => [],
              onSome: (call): ReadonlyArray<SpawnCall> => {
                const isError = results.get(call.id);

                return [
                  {
                    callId: call.id,
                    description: Option.match(
                      decodeSpawnArguments(call.arguments),
                      {
                        onNone: () => "",
                        onSome: (args) => args.description.trim(),
                      }
                    ),
                    createdAt: message.timestamp,
                    result: resultOf(isError),
                  },
                ];
              },
            }
          )
        ),
    });
  });
};

export interface RegistryChild {
  readonly threadId: ThreadId;
  readonly briefApprovalId: string;
  readonly status: SubagentStatus;
  readonly dispatchedAt: number;
  readonly settlements: ReadonlyArray<{
    readonly outcome: SettlementOutcome;
    readonly reportedAt: number;
  }>;
}

const RegistryItem = SubagentRecord.mapFields(
  Struct.pick([
    "threadId",
    "briefApprovalId",
    "status",
    "dispatch",
    "settlements",
  ])
).mapFields(
  Struct.evolve({
    dispatch: (dispatch) => dispatch.mapFields(Struct.pick(["dispatchedAt"])),
  })
);

const decodeRegistry = Schema.decodeUnknownOption(
  Schema.Struct({ items: Schema.Record(Schema.String, Schema.Json) })
);

const decodeRegistryItem = Schema.decodeUnknownOption(RegistryItem);

export const registryChildrenOf = (
  document: Schema.Json | undefined
): ReadonlyMap<string, RegistryChild> =>
  new Map(
    Option.match(decodeRegistry(document), {
      onNone: () => [],
      onSome: ({ items }) =>
        Object.values(items).flatMap((raw) =>
          Option.toArray(
            Option.map(
              decodeRegistryItem(raw),
              (item) =>
                [
                  item.briefApprovalId,
                  {
                    threadId: item.threadId,
                    briefApprovalId: item.briefApprovalId,
                    status: item.status,
                    dispatchedAt: item.dispatch.dispatchedAt,
                    settlements: item.settlements,
                  },
                ] as const
            )
          )
        ),
    })
  );

export interface SettlementNote {
  readonly seq: number;
  readonly outcome: SettlementOutcome;
  readonly summary: string;
  readonly error: Option.Option<string>;
}

const SettlementData = Schema.Struct({
  subagent: ThreadId,
  seq: Schema.Int,
  outcome: SettlementOutcome,
  summary: Schema.String,
  error: Schema.NullOr(Schema.String),
});

const decodeSettlement = Schema.decodeUnknownOption(SettlementData);

export const settlementNotesOf = (
  entries: ReadonlyArray<Entry>
): ReadonlyMap<string, SettlementNote> => {
  const notes = new Map<string, SettlementNote>();

  for (const entry of entries) {
    if (entry.kind !== SUBAGENT_RESULT_ENTRY) {
      continue;
    }

    Option.map(decodeSettlement(entry.data), (data) => {
      const known = notes.get(data.subagent);

      if (known === undefined || known.seq <= data.seq) {
        notes.set(data.subagent, {
          seq: data.seq,
          outcome: data.outcome,
          summary: data.summary,
          error: Option.fromNullOr(data.error),
        });
      }
    });
  }

  return notes;
};

const UnstartedAnswer = Schema.Struct({
  briefId: Schema.String,
  started: Schema.Literal(false),
});

const decodeUnstartedAnswer = Schema.decodeUnknownOption(UnstartedAnswer);

const TextPart = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
});

const AnswerModel = Schema.Struct({
  content: Schema.Union([Schema.String, Schema.Array(Schema.Json)]),
});

const decodeAnswerModel = Schema.decodeUnknownOption(AnswerModel);

const decodeTextPart = Schema.decodeUnknownOption(TextPart);

export const unstartedAnswersOf = (
  entries: ReadonlyArray<Entry>
): ReadonlyMap<string, string> => {
  const told = new Map<string, string>();

  for (const entry of entries) {
    if (entry.kind !== BRIEF_ANSWER_ENTRY) {
      continue;
    }

    Option.map(decodeUnstartedAnswer(entry.data), ({ briefId }) => {
      const words = Option.getOrElse(
        Option.map(
          Option.flatMap(
            Option.fromUndefinedOr(entry.model?.[0]),
            decodeAnswerModel
          ),
          ({ content }) =>
            Predicate.isString(content)
              ? content
              : content
                  .flatMap((part) => Option.toArray(decodeTextPart(part)))
                  .map(({ text }) => text)
                  .join(" ")
        ),
        () => ""
      );

      told.set(briefId, words);
    });
  }

  return told;
};

export interface SubagentLink {
  readonly call: SpawnCall;
  readonly brief: ApprovalRecord;
  readonly child: Option.Option<RegistryChild>;
  readonly note: Option.Option<SettlementNote>;
  readonly unstarted: Option.Option<string>;
}

const isSpawnBrief = (record: ApprovalRecord): boolean =>
  record.kind === "brief" && record.tool === SPAWN_TOOL;

const byAsking = (a: ApprovalRecord, b: ApprovalRecord): number =>
  a.askedAt - b.askedAt || a.toolTaskId - b.toolTaskId;

export const linkSpawnCalls = (
  calls: ReadonlyArray<SpawnCall>,
  briefs: ReadonlyArray<ApprovalRecord>
): ReadonlyArray<{
  readonly call: SpawnCall;
  readonly brief: ApprovalRecord;
}> => {
  const spawnBriefs = briefs.filter(isSpawnBrief).toSorted(byAsking);
  const taken = new Set<string>();

  const links: Array<{
    readonly call: SpawnCall;
    readonly brief: ApprovalRecord;
  }> = [];

  for (const call of calls.toReversed()) {
    if (call.result === "error") {
      continue;
    }

    const brief = spawnBriefs.findLast(
      (candidate) =>
        !taken.has(candidate.id) &&
        candidate.askedAt >= call.createdAt &&
        candidate.summary.trim() === call.description
    );

    if (brief !== undefined) {
      taken.add(brief.id);
      links.push({ call, brief });
    }
  }

  return links.toReversed();
};

export interface SubagentView {
  readonly entries: ReadonlyArray<Entry>;
  readonly docs: Readonly<Record<string, Schema.Json>>;
}

export const subagentLinksOf = (
  view: SubagentView
): ReadonlyArray<SubagentLink> => {
  const registry = registryChildrenOf(view.docs[SUBAGENTS_DOCUMENT]);
  const notes = settlementNotesOf(view.entries);
  const unstarted = unstartedAnswersOf(view.entries);

  return linkSpawnCalls(
    spawnCallsOf(view.entries),
    approvalRecordsOf(view.docs[APPROVALS_DOCUMENT])
  ).map(({ call, brief }) => {
    const child = Option.fromUndefinedOr(registry.get(brief.id));

    const childThreadId = Option.orElse(
      Option.map(child, ({ threadId }) => threadId),
      () =>
        Option.map(
          Option.fromNullOr(brief.started),
          (started) => started.childThreadId
        )
    );

    return {
      call,
      brief,
      child,
      note: Option.flatMap(childThreadId, (id) =>
        Option.fromUndefinedOr(notes.get(id))
      ),
      unstarted: Option.fromUndefinedOr(unstarted.get(brief.id)),
    };
  });
};

const ChildLink = ChildDocument.mapFields(Struct.pick(["parentThreadId"]));

const decodeChildLink = Schema.decodeUnknownOption(ChildLink);

export const parentThreadIdOf = (
  docs: Readonly<Record<string, Schema.Json>>
): Option.Option<ThreadId> =>
  Option.map(
    decodeChildLink(docs[CHILD_DOCUMENT]),
    (link) => link.parentThreadId
  );

export interface SubagentRow {
  readonly key: string;
  readonly title: string;
  readonly state: SubagentState;
  readonly label: SubagentLabel;
  readonly childThreadId: Option.Option<ThreadId>;
  readonly detail: Option.Option<string>;
  readonly startedAt: Option.Option<number>;
  readonly completedAt: Option.Option<number>;
}

export interface SubagentRowContext {
  readonly row: (threadId: ThreadId) => Option.Option<ThreadStateRow>;
  readonly request: (threadId: ThreadId) => Option.Option<SubagentRequest>;
}

const BRIEF_STATE: Readonly<Record<ApprovalRecord["status"], SubagentState>> = {
  pending: "go",
  accepted: "working",
  declined: "declined",
  expired: "expired",
  cancelled: "cancelled",
  revised: "sent-back",
};

const SETTLED_STATE: Readonly<Record<SettlementOutcome, SubagentState>> = {
  completed: "done",
  failed: "failed",
  stopped: "stopped",
};

const briefState = (link: SubagentLink): SubagentState =>
  link.brief.status === "accepted" && Option.isSome(link.unstarted)
    ? "unstarted"
    : BRIEF_STATE[link.brief.status];

const restingState = (child: Option.Option<RegistryChild>): SubagentState =>
  Option.match(
    Option.flatMap(child, (found) =>
      Option.fromUndefinedOr(found.settlements.at(-1))
    ),
    {
      onNone: () => "working",
      onSome: ({ outcome }) => SETTLED_STATE[outcome],
    }
  );

const registryState = (child: Option.Option<RegistryChild>): SubagentState =>
  Option.match(child, {
    onNone: () => "working",
    onSome: (found) => {
      if (found.status === "working") {
        return "working";
      }

      return found.status === "waiting" ? "asking-parent" : restingState(child);
    },
  });

const LIVE_STATE: Readonly<
  Record<Exclude<ThreadStatus, "ready">, SubagentState>
> = {
  approval: "approval",
  go: "go",
  input: "input",
  "asking-parent": "asking-parent",
  working: "working",
  waiting: "waiting",
  failed: "failed",
  limited: "limited",
};

const startedState = (
  childThreadId: ThreadId,
  child: Option.Option<RegistryChild>,
  context: SubagentRowContext
): SubagentState =>
  Option.match(context.row(childThreadId), {
    onNone: () => registryState(child),
    onSome: (row) => {
      const status = threadStatus(row, context.request(childThreadId));

      return status === "ready" ? restingState(child) : LIVE_STATE[status];
    },
  });

export const subagentRowOf = (
  link: SubagentLink,
  context: SubagentRowContext
): SubagentRow => {
  const childThreadId = Option.orElse(
    Option.map(link.child, ({ threadId }) => threadId),
    () =>
      Option.map(
        Option.fromNullOr(link.brief.started),
        (started) => started.childThreadId
      )
  );

  const state: SubagentState = Option.match(childThreadId, {
    onNone: () => briefState(link),
    onSome: (id) => startedState(id, link.child, context),
  });

  const ended = isTerminalSubagentState(state);

  return {
    key: link.call.callId,
    title: formatSubagentDisplayTitle(link.brief.summary),
    state,
    label: SUBAGENT_LABELS[state],
    childThreadId,
    detail: subagentDetailPreview({
      state,
      result: Option.orElse(
        Option.map(link.note, (note) =>
          Option.getOrElse(note.error, () => note.summary)
        ),
        () => Option.filter(link.unstarted, () => state === "unstarted")
      ),
      progress: Option.none(),
    }),
    startedAt: Option.map(link.child, ({ dispatchedAt }) => dispatchedAt),
    completedAt: ended
      ? Option.orElse(
          Option.flatMap(link.child, (found) =>
            Option.map(
              Option.fromUndefinedOr(found.settlements.at(-1)),
              ({ reportedAt }) => reportedAt
            )
          ),
          () => Option.fromNullOr(link.brief.answeredAt)
        )
      : Option.none(),
  };
};

export const subagentRowContextOf = (
  rows: ReadonlyMap<ThreadId, ThreadShell>,
  requests: ReadonlyMap<ThreadId, SubagentRequest>
): SubagentRowContext => ({
  row: (threadId) => Option.fromUndefinedOr(rows.get(threadId)),
  request: (threadId) => Option.fromUndefinedOr(requests.get(threadId)),
});
