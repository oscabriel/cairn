import type {
  CapturedCheckpoint,
  CheckpointTurn,
} from "@cairn/domain/aggregates/Checkpoint";
import { HTML_PREVIEW_TOOL } from "@cairn/domain/HtmlRender";
import type { HtmlRenderRef } from "@cairn/domain/HtmlRender";
import type { DoneWhenCheck, HarnessNote } from "@cairn/domain/Ports";
import type { EarlierOutcome } from "@cairn/domain/RunOnHand";
import type { RunFailureClass, RunOutcome } from "@cairn/domain/Types";
import { AttachmentRef, handFolderOf } from "@cairn/domain/Types";
import type { CheckpointLine } from "@cairn/domain/views/ChangedFilesView";
import type { ApprovalLine } from "@cairn/domain/views/ThreadDetailView";
import { DateTime, Option, Schema } from "effect";

import type { ToolVisibility } from "../../domain/ClientSettings.ts";
import type { Tone } from "../../kit/Tone.ts";
import type { LiveRetry, LiveText } from "../../queries/TranscriptState.ts";
import type {
  LiveToolSlot,
  TranscriptItem,
} from "../../queries/TranscriptWire.ts";
import { countedWord, withoutOutcomeLead } from "../Describe.ts";
import {
  earlierOutcomeWord,
  endedStandingOf,
  NOTHING_RERUN_TEXT,
  standingStatus,
} from "../HandStanding.ts";
import { answeredSearchText, answeredSummaryOf } from "./AnsweredRequest.ts";
import type { AnsweredSummary } from "./AnsweredRequest.ts";
import {
  isHandTool,
  saysItRan,
  saysNoOutcome,
  unansweredCallsOf,
} from "./HandAsk.ts";
import { planArtifactsOf } from "./PlanArtifacts.ts";
import type { PlanArtifact } from "./PlanArtifacts.ts";
import {
  editDiffStat,
  foldLabel,
  tallyLabel,
  toolKindOf,
  toolSummary,
  traceSegments,
} from "./ToolPresentation.ts";
import type {
  ChildTitles,
  DiffStat,
  ToolKind,
  TraceSegment,
} from "./ToolPresentation.ts";
import {
  leadingSwitchOf,
  withCompactionTokens,
  withModelSwitches,
} from "./TranscriptDividers.ts";
import { parseTranscriptItems } from "./TranscriptParse.ts";
import type {
  AssistantPart,
  CompactionTokens,
  DelegationDetails,
  DividerKind,
  ImageRef,
  ParsedEntry,
  UsageSummary,
} from "./TranscriptParse.ts";

export { parseTranscriptItems } from "./TranscriptParse.ts";

export { ToolVisibility } from "../../domain/ClientSettings.ts";

export type WorkStatus =
  | "pending"
  | "running"
  | "waiting"
  | "done"
  | "failed"
  | "declined"
  | "unanswered"
  | "ended"
  | "stopped";

export interface ToolCallInfo {
  readonly callId: string;
  readonly name: string;
  readonly args: Schema.Json;
  readonly argsText: string;
}

export interface ToolResultInfo {
  readonly text: string;
  readonly isError: boolean;
  readonly images: ReadonlyArray<ImageRef>;
  readonly htmlRender: Option.Option<HtmlRenderRef>;
  readonly delegation: Option.Option<DelegationDetails>;
  readonly nestedCalls: number;
  readonly truncated: boolean;
}

export interface WorkItem {
  readonly key: string;
  readonly kind: ToolKind;
  readonly tool: Option.Option<ToolCallInfo>;
  readonly thinking: Option.Option<string>;
  readonly result: Option.Option<ToolResultInfo>;
  readonly status: WorkStatus;
  readonly summary: string;
  readonly durationMs: Option.Option<number>;
  readonly diffStat: Option.Option<DiffStat>;
  readonly liveOutput: Option.Option<string>;
}

export interface SubagentChild {
  readonly threadId: string;
  readonly title: string;
  readonly word: string;
  readonly tone: Tone;
  readonly spawnedAtMs: Option.Option<number>;
}

export interface NotePart {
  readonly format: "markdown" | "plain";
  readonly text: string;
}

export interface SubagentNoteLine {
  readonly kind: "settlement" | "question" | "correction";
  readonly childThreadId: string;
  readonly title: string;
  readonly hand: Option.Option<string>;
  readonly handTitle: Option.Option<string>;
  readonly word: string;
  readonly tone: Tone;
  readonly facts: ReadonlyArray<string>;
  readonly body: ReadonlyArray<NotePart>;
}

export const noteBodyText = (line: SubagentNoteLine): string =>
  line.body.map((part) => part.text).join("\n\n");

export const OutboxEntry = Schema.Struct({
  requestId: Schema.String,
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
  steer: Schema.Boolean,
  state: Schema.Literals(["sending", "accepted"]),
  afterEntryId: Schema.Finite,
});

export type OutboxEntry = typeof OutboxEntry.Type;

interface RowBase {
  readonly key: string;
  readonly turnKey: Option.Option<string>;
  readonly groupKey: Option.Option<string>;
  readonly searchText: string;
}

export type TimelineRow =
  | (RowBase & {
      readonly _tag: "User";
      readonly entryId: number;
      readonly steered: boolean;
      readonly text: string;
      readonly images: ReadonlyArray<ImageRef>;
      readonly files: ReadonlyArray<AttachmentRef>;
      readonly timestampMs: Option.Option<number>;
      readonly groupedWithPrevious: boolean;
      readonly groupedWithNext: boolean;
    })
  | (RowBase & {
      readonly _tag: "BrainInput";
      readonly text: string;
      readonly timestampMs: Option.Option<number>;
    })
  | (RowBase & {
      readonly _tag: "WorkingHeader";
      readonly phase: WorkingPhase;
      readonly retry: Option.Option<LiveRetry>;
      readonly startedAtMs: Option.Option<number>;
    })
  | (RowBase & {
      readonly _tag: "TurnFold";
      readonly foldKey: string;
      readonly label: string;
      readonly stopped: boolean;
      readonly expanded: boolean;
      readonly failures: number;
      readonly declined: number;
      readonly unknown: number;
      readonly refusals: ReadonlyArray<string>;
      readonly segments: ReadonlyArray<TraceSegment>;
    })
  | (RowBase & {
      readonly _tag: "WorkGroup";
      readonly label: string;
      readonly latest: string;
      readonly expanded: boolean;
      readonly failures: number;
      readonly declined: number;
      readonly unknown: number;
      readonly refusals: ReadonlyArray<string>;
      readonly running: boolean;
      readonly items: ReadonlyArray<WorkItem>;
    })
  | (RowBase & { readonly _tag: "WorkItem"; readonly item: WorkItem })
  | (RowBase & {
      readonly _tag: "ViewedImages";
      readonly images: ReadonlyArray<ImageRef>;
    })
  | (RowBase & {
      readonly _tag: "HtmlRender";
      readonly render: HtmlRenderRef;
    })
  | (RowBase & {
      readonly _tag: "PlanArtifact";
      readonly artifact: PlanArtifact;
      readonly actionable: boolean;
    })
  | (RowBase & {
      readonly _tag: "Assistant";
      readonly entryId: number;
      readonly text: string;
      readonly isTerminal: boolean;
      readonly timestampMs: Option.Option<number>;
      readonly model: Option.Option<string>;
      readonly usage: Option.Option<UsageSummary>;
      readonly stopReason: Option.Option<string>;
      readonly errorMessage: Option.Option<string>;
      readonly truncated: boolean;
    })
  | (RowBase & {
      readonly _tag: "LiveWork";
      readonly thinking: string;
      readonly tools: ReadonlyArray<LiveToolSlot>;
      readonly toolOutput: Readonly<Record<string, string>>;
    })
  | (RowBase & { readonly _tag: "LiveAssistant"; readonly text: string })
  | (RowBase & {
      readonly _tag: "Subagents";
      readonly children: ReadonlyArray<SubagentChild>;
      readonly label: string;
      readonly expanded: boolean;
    })
  | (RowBase & {
      readonly _tag: "Divider";
      readonly kind: DividerKind;
      readonly text: string;
      readonly tokens: Option.Option<CompactionTokens>;
      readonly failure: Option.Option<string>;
    })
  | (RowBase & {
      readonly _tag: "Notice";
      readonly kind: "notice" | "note" | "other";
      readonly text: string;
    })
  | (RowBase & {
      readonly _tag: "SubagentNote";
      readonly note: SubagentNoteLine;
      readonly timestampMs: Option.Option<number>;
    })
  | (RowBase & { readonly _tag: "Approval"; readonly line: ApprovalLine })
  | (RowBase & {
      readonly _tag: "AnsweredRequest";
      readonly line: ApprovalLine;
      readonly summary: AnsweredSummary;
    })
  | (RowBase & { readonly _tag: "VisitLine" })
  | (RowBase & {
      readonly _tag: "ChangedFiles";
      readonly turn: CheckpointTurn;
      readonly capture: CapturedCheckpoint;
    })
  | (RowBase & {
      readonly _tag: "Outbox";
      readonly text: string;
      readonly attachments: ReadonlyArray<AttachmentRef>;
      readonly label: string;
      readonly sent: boolean;
    });

export type TimelineRowTag = TimelineRow["_tag"];

export type WorkingPhase =
  | "working"
  | "preparing"
  | "compacting"
  | "retrying"
  | "stopping";

export type RunPhase =
  | "idle"
  | "preparing"
  | "working"
  | "stopped"
  | "failed"
  | "other";

export interface DeriveContext {
  readonly phase: RunPhase;
  readonly stopping?: boolean;
  readonly runStartedAtMs: Option.Option<number>;
  readonly live: LiveText;
  readonly approvals: ReadonlyArray<ApprovalLine>;
  readonly children: ReadonlyArray<SubagentChild>;
  readonly visibility: ToolVisibility;
  readonly expandedTurns: ReadonlySet<string>;
  readonly expandedGroups: ReadonlySet<string>;
  readonly expandAll: boolean;
  readonly outbox: ReadonlyArray<OutboxEntry>;
}

type Unit =
  | { readonly _tag: "Work"; readonly item: WorkItem }
  | {
      readonly _tag: "Text";
      readonly key: string;
      readonly entry: Extract<ParsedEntry, { readonly _tag: "Assistant" }>;
      readonly text: string;
    }
  | { readonly _tag: "Notice"; readonly entry: ParsedEntry }
  | {
      readonly _tag: "Divider";
      readonly entry: Extract<ParsedEntry, { readonly _tag: "Divider" }>;
    };

type TurnOpener = Extract<
  ParsedEntry,
  { readonly _tag: "User" | "BrainInput" | "Note" }
>;

interface Turn {
  readonly key: string;
  readonly opener: Option.Option<TurnOpener>;
  readonly entries: ReadonlyArray<ParsedEntry>;
}

const NO_KEY: Option.Option<string> = Option.none();

const base = (
  key: string,
  searchText: string,
  turnKey: Option.Option<string> = NO_KEY,
  groupKey: Option.Option<string> = NO_KEY
): RowBase => ({ key, turnKey, groupKey, searchText });

const endsRun = (entry: ParsedEntry | undefined): boolean =>
  entry?._tag === "Assistant" &&
  Option.exists(entry.stopReason, (reason) => reason !== "toolUse");

const turnsOf = (entries: ReadonlyArray<ParsedEntry>): ReadonlyArray<Turn> => {
  const turns: Array<{
    key: string;
    opener: Turn["opener"];
    entries: Array<ParsedEntry>;
  }> = [];

  for (const entry of entries) {
    const last = turns.at(-1);

    if (
      entry._tag === "User" ||
      entry._tag === "BrainInput" ||
      (entry._tag === "Note" && endsRun(last?.entries.at(-1)))
    ) {
      turns.push({ key: entry.key, opener: Option.some(entry), entries: [] });
    } else if (last === undefined) {
      turns.push({
        key: `lead:${entry.key}`,
        opener: Option.none(),
        entries: [entry],
      });
    } else {
      last.entries.push(entry);
    }
  }

  return turns;
};

const resultsOf = (
  entries: ReadonlyArray<ParsedEntry>
): ReadonlyMap<string, Extract<ParsedEntry, { readonly _tag: "ToolResult" }>> =>
  new Map(
    entries.flatMap((entry) =>
      entry._tag === "ToolResult" && entry.callId !== ""
        ? [[entry.callId, entry] as const]
        : []
    )
  );

const callIdsOf = (entries: ReadonlyArray<ParsedEntry>): ReadonlySet<string> =>
  new Set(
    entries.flatMap((entry) =>
      entry._tag === "Assistant"
        ? entry.parts.flatMap((part) =>
            part._tag === "ToolCall" ? [part.callId] : []
          )
        : []
    )
  );

interface WorkInputs {
  readonly active: boolean;
  readonly stopped: boolean;
  readonly live: LiveText;
  readonly childTitles: ChildTitles;
  readonly gates: ReadonlyMap<string, string>;
  readonly unanswered: ReadonlySet<string>;
}

const NO_GATES: ReadonlyMap<string, string> = new Map();

const isPending = (line: ApprovalLine): boolean =>
  line.approval.status === "pending";

const byRequestedAt = (left: ApprovalLine, right: ApprovalLine): number =>
  DateTime.toEpochMillis(left.approval.requestedAt) -
  DateTime.toEpochMillis(right.approval.requestedAt);

const gatesOf = (
  turn: Turn,
  approvals: ReadonlyArray<ApprovalLine>
): ReadonlyMap<string, string> => {
  const results = resultsOf(turn.entries);
  const waiting = turn.entries.flatMap((entry) =>
    entry._tag === "Assistant"
      ? entry.parts.flatMap((part) =>
          part._tag === "ToolCall" && !results.has(part.callId) ? [part] : []
        )
      : []
  );
  const gates = approvals
    .filter(isPending)
    .toSorted(byRequestedAt)
    .flatMap((line) =>
      line.approval.payload._tag === "tool_gate" ? [line.approval.payload] : []
    );

  return new Map(
    waiting.flatMap((call) => {
      const calls = waiting.filter((other) => other.name === call.name);
      const gated = gates.filter((gate) => gate.toolName === call.name);
      const paired =
        calls.length === gated.length
          ? Option.fromUndefinedOr(gated[calls.indexOf(call)])
          : Option.none();

      return gated.length === 0
        ? []
        : [
            [
              call.callId,
              Option.match(paired, {
                onNone: () => call.name,
                onSome: (gate) => gate.summary,
              }),
            ] as const,
          ];
    })
  );
};

const childTitlesOf =
  (children: ReadonlyArray<SubagentChild>): ChildTitles =>
  (threadId) =>
    Option.map(
      Option.fromUndefinedOr(
        children.find((child) => child.threadId === threadId)
      ),
      (child) => child.title
    );

const settledStatus = (
  result: Extract<ParsedEntry, { readonly _tag: "ToolResult" }>,
  closedUnanswered: boolean
): WorkStatus => {
  if (result.declined) {
    return "declined";
  }

  if (result.unanswered) {
    return "unanswered";
  }

  if (!result.isError) {
    return "done";
  }

  if (!isHandTool(result.toolName) || saysItRan(result)) {
    return "failed";
  }

  return closedUnanswered && !saysNoOutcome(result) ? "unanswered" : "ended";
};

const REFUSAL_LIMIT = 300;

const firstSentenceOf = (text: string): string => {
  const [line = ""] = text.trim().split("\n");
  const sentence = /^.*?[.!?](?=\s|$)/u.exec(line)?.[0] ?? line;

  return sentence.length > REFUSAL_LIMIT
    ? `${sentence.slice(0, REFUSAL_LIMIT).trimEnd()}…`
    : sentence;
};

export const refusalOf = ({
  kind,
  result,
  status,
}: WorkItem): Option.Option<string> =>
  kind === "agent" && status === "failed"
    ? Option.filter(
        Option.map(result, ({ text }) => firstSentenceOf(text)),
        (text) => text !== ""
      )
    : Option.none();

const refusalsOf = (items: ReadonlyArray<WorkItem>): ReadonlyArray<string> => [
  ...new Set(items.flatMap((item) => Option.toArray(refusalOf(item)))),
];

const countOf = (items: ReadonlyArray<WorkItem>, status: WorkStatus): number =>
  items.filter((item) => item.status === status).length;

const SETTLED_LEAD: Readonly<Partial<Record<WorkStatus, string>>> = {
  declined: "Declined: ",
  unanswered: "Not answered: ",
  ended: "Ended before it finished: ",
};

const settledSummary = (status: WorkStatus, summary: string): string =>
  `${SETTLED_LEAD[status] ?? ""}${summary}`;

const toolWork = (
  entryId: number,
  part: Extract<AssistantPart, { readonly _tag: "ToolCall" }>,
  result: Option.Option<Extract<ParsedEntry, { readonly _tag: "ToolResult" }>>,
  inputs: WorkInputs
): WorkItem => {
  const liveSlot = inputs.live.tools.find(
    (tool) => tool.callId === part.callId
  );
  const liveOutput = Option.fromUndefinedOr(
    inputs.live.toolOutput[part.callId]
  );
  const gate = Option.fromUndefinedOr(inputs.gates.get(part.callId));
  const status: WorkStatus = Option.match(result, {
    onSome: (shown) => settledStatus(shown, inputs.unanswered.has(part.callId)),
    onNone: () => {
      if (Option.isSome(gate)) {
        return "waiting";
      }

      if (inputs.active) {
        return liveSlot?.status === "pending" ? "pending" : "running";
      }

      return "stopped";
    },
  });
  const settled = Option.map(result, (shown) => ({
    text: shown.text,
    isError: shown.isError,
    delegation: shown.delegation,
  }));

  return {
    key: `work:${String(entryId)}:${part.callId}`,
    kind: toolKindOf(part.name),
    tool: Option.some({
      callId: part.callId,
      name: part.name,
      args: part.args,
      argsText: part.argsText,
    }),
    thinking: Option.none(),
    result: Option.map(result, (shown) => ({
      text: shown.text,
      isError: shown.isError,
      images: shown.images,
      htmlRender: shown.htmlRender,
      delegation: shown.delegation,
      nestedCalls: shown.nestedCalls,
      truncated: shown.truncated,
    })),
    status,
    summary:
      status === "waiting"
        ? `Waiting for approval: ${Option.getOrElse(gate, () => part.name)}`
        : settledSummary(
            status,
            toolSummary(
              part.name,
              part.args,
              settled,
              status === "running",
              inputs.childTitles
            )
          ),
    durationMs: Option.flatMap(result, (shown) => shown.durationMs),
    diffStat:
      status === "waiting" ? Option.none() : editDiffStat(part.name, part.args),
    liveOutput,
  };
};

const orphanWork = (
  entry: Extract<ParsedEntry, { readonly _tag: "ToolResult" }>,
  childTitles: ChildTitles
): WorkItem => ({
  key: `work:${entry.key}`,
  kind: toolKindOf(entry.toolName),
  tool: Option.some({
    callId: entry.callId,
    name: entry.toolName,
    args: {},
    argsText: "",
  }),
  thinking: Option.none(),
  result: Option.some({
    text: entry.text,
    isError: entry.isError,
    images: entry.images,
    htmlRender: entry.htmlRender,
    delegation: entry.delegation,
    nestedCalls: entry.nestedCalls,
    truncated: entry.truncated,
  }),
  status: settledStatus(entry, false),
  summary: toolSummary(
    entry.toolName,
    {},
    Option.some({
      text: entry.text,
      isError: entry.isError,
      delegation: entry.delegation,
    }),
    false,
    childTitles
  ),
  durationMs: entry.durationMs,
  diffStat: Option.none(),
  liveOutput: Option.none(),
});

const thinkingWork = (key: string, text: string): WorkItem => ({
  key,
  kind: "thinking",
  tool: Option.none(),
  thinking: Option.some(text),
  result: Option.none(),
  status: "done",
  summary: "Thought",
  durationMs: Option.none(),
  diffStat: Option.none(),
  liveOutput: Option.none(),
});

const unitsOf = (turn: Turn, inputs: WorkInputs): ReadonlyArray<Unit> => {
  const results = resultsOf(turn.entries);
  const calls = callIdsOf(turn.entries);
  const units: Array<Unit> = [];

  for (const entry of turn.entries) {
    if (entry._tag === "Assistant") {
      for (const [index, part] of entry.parts.entries()) {
        if (part._tag === "Text") {
          units.push({
            _tag: "Text",
            key: `assistant:${String(entry.entryId)}:${String(index)}`,
            entry,
            text: part.text,
          });
        } else if (part._tag === "Thinking") {
          units.push({
            _tag: "Work",
            item: thinkingWork(
              `thinking:${String(entry.entryId)}:${String(index)}`,
              part.text
            ),
          });
        } else {
          units.push({
            _tag: "Work",
            item: toolWork(
              entry.entryId,
              part,
              Option.fromUndefinedOr(results.get(part.callId)),
              inputs
            ),
          });
        }
      }

      const hasText = entry.parts.some((part) => part._tag === "Text");

      if (
        !hasText &&
        (Option.isSome(entry.errorMessage) ||
          Option.exists(entry.stopReason, isNotableStop))
      ) {
        units.push({
          _tag: "Text",
          key: `assistant:${String(entry.entryId)}:error`,
          entry,
          text: "",
        });
      }
    } else if (entry._tag === "ToolResult") {
      if (!calls.has(entry.callId)) {
        units.push({
          _tag: "Work",
          item: orphanWork(entry, inputs.childTitles),
        });
      }
    } else if (entry._tag === "Divider") {
      units.push({ _tag: "Divider", entry });
    } else if (entry._tag !== "User" && entry._tag !== "BrainInput") {
      units.push({ _tag: "Notice", entry });
    }
  }

  return units;
};

export const NOTABLE_STOPS: ReadonlyArray<string> = ["length", "aborted"];

export const isNotableStop = (reason: string): boolean =>
  NOTABLE_STOPS.includes(reason);

const visible = (item: WorkItem, visibility: ToolVisibility): boolean => {
  if (visibility === "showAll") {
    return true;
  }

  if (visibility === "hideAll" || visibility === "zen") {
    return false;
  }

  return item.kind === "thinking" || item.status !== "done";
};

const searchOfItem = (item: WorkItem): string =>
  [
    item.summary,
    Option.getOrElse(item.thinking, () => ""),
    Option.match(item.tool, {
      onNone: () => "",
      onSome: (tool) => tool.argsText,
    }),
    Option.match(item.result, {
      onNone: () => "",
      onSome: (result) => result.text,
    }),
  ].join("\n");

const latestOf = (item: WorkItem): number =>
  item.status === "running" ||
  item.status === "pending" ||
  item.status === "waiting"
    ? 1
    : 0;

const workRows = (
  items: ReadonlyArray<WorkItem>,
  turnKey: Option.Option<string>,
  context: DeriveContext
): ReadonlyArray<TimelineRow> => {
  if (items.length === 0) {
    return [];
  }

  if (items.length === 1) {
    const [only] = items;

    return only === undefined
      ? []
      : [
          {
            ...base(only.key, searchOfItem(only), turnKey),
            _tag: "WorkItem",
            item: only,
          },
        ];
  }

  const [first] = items;
  const last = items.at(-1);
  const groupKey = `group:${first?.key ?? ""}`;
  const running = items.some((item) => latestOf(item) === 1);
  const tally = tallyLabel(items);
  const thoughts = items.filter((item) => item.kind === "thinking").length;
  const label = [
    tally,
    thoughts > 0
      ? `${String(thoughts)} ${thoughts === 1 ? "thought" : "thoughts"}`
      : "",
  ]
    .filter((part) => part !== "")
    .join(" · ");

  return [
    {
      ...base(
        groupKey,
        items.map(searchOfItem).join("\n"),
        turnKey,
        Option.some(groupKey)
      ),
      _tag: "WorkGroup",
      label: label === "" ? `${String(items.length)} steps` : label,
      latest: last?.summary ?? "",
      expanded: context.expandAll || context.expandedGroups.has(groupKey),
      failures: countOf(items, "failed"),
      declined: countOf(items, "declined"),
      unknown: countOf(items, "ended"),
      refusals: refusalsOf(items),
      running,
      items,
    },
  ];
};

const assistantRow = (
  unit: Extract<Unit, { readonly _tag: "Text" }>,
  isTerminal: boolean,
  turnKey: Option.Option<string>
): TimelineRow => ({
  ...base(unit.key, unit.text, turnKey),
  _tag: "Assistant",
  entryId: unit.entry.entryId,
  text: unit.text,
  isTerminal,
  timestampMs: unit.entry.timestampMs,
  model: unit.entry.model,
  usage: unit.entry.usage,
  stopReason: unit.entry.stopReason,
  errorMessage: unit.entry.errorMessage,
  truncated: unit.entry.truncated,
});

const dividerRow = (
  unit: Extract<Unit, { readonly _tag: "Divider" }>,
  turnKey: Option.Option<string>
): TimelineRow => ({
  ...base(
    unit.entry.key,
    [unit.entry.text, ...Option.toArray(unit.entry.failure)].join("\n"),
    turnKey
  ),
  _tag: "Divider",
  kind: unit.entry.kind,
  text: unit.entry.text,
  tokens: unit.entry.tokens,
  failure: unit.entry.failure,
});

const answerOnlyRows = (
  units: ReadonlyArray<Unit>,
  children: ReadonlyArray<SubagentChild>
): ReadonlyArray<TimelineRow> =>
  units.flatMap((unit): ReadonlyArray<TimelineRow> => {
    if (unit._tag === "Divider") {
      return [dividerRow(unit, NO_KEY)];
    }

    return unit._tag === "Notice" && unit.entry._tag === "Notice"
      ? [noticeRow(unit.entry, NO_KEY, children)]
      : [];
  });

const unitRows = (
  units: ReadonlyArray<Unit>,
  terminalKey: Option.Option<string>,
  turnKey: Option.Option<string>,
  context: DeriveContext
): ReadonlyArray<TimelineRow> => {
  const rows: Array<TimelineRow> = [];
  let pending: Array<WorkItem> = [];

  const flush = () => {
    rows.push(...workRows(pending, turnKey, context));
    pending = [];
  };

  for (const unit of units) {
    if (unit._tag === "Work") {
      if (visible(unit.item, context.visibility)) {
        pending.push(unit.item);
      }
    } else if (unit._tag === "Text") {
      if (!Option.contains(terminalKey, unit.key)) {
        flush();
        rows.push(assistantRow(unit, false, turnKey));
      }
    } else if (unit._tag === "Divider") {
      flush();
      rows.push(dividerRow(unit, turnKey));
    } else {
      flush();
      rows.push(noticeRow(unit.entry, turnKey, context.children));
    }
  }

  flush();

  return rows;
};

const NOTICE_KIND: Partial<Record<ParsedEntry["_tag"], "notice" | "note">> = {
  Notice: "notice",
  Note: "note",
};

const stampOf = (entry: ParsedEntry): Option.Option<number> => {
  if (entry._tag === "Assistant") {
    return Option.map(
      entry.timestampMs,
      (at) => at + Option.getOrElse(entry.durationMs, () => 0)
    );
  }

  return entry._tag === "ToolResult" ||
    entry._tag === "Notice" ||
    entry._tag === "Note"
    ? entry.timestampMs
    : Option.none();
};

const FAILURE_WORDS: Readonly<Partial<Record<RunFailureClass, string>>> = {
  usage_limit: "usage limit",
  provider_error: "provider error",
  transport_error: "connection error",
  brain_restart: "brain restarted",
};

const CHECK_WORDS: Readonly<Record<DoneWhenCheck["status"], string>> = {
  met: "done-when met",
  not_met: "done-when not met",
  not_run: "done-when not run",
};

const OUTCOME_LOOK: Readonly<
  Record<RunOutcome, { readonly word: string; readonly tone: Tone }>
> = {
  completed: { word: "finished", tone: "done" },
  failed: { word: "failed", tone: "failed" },
  stopped: { word: "stopped", tone: "neutral" },
};

const noteParts = (
  parts: ReadonlyArray<readonly [NotePart["format"], Option.Option<string>]>
): ReadonlyArray<NotePart> =>
  parts.flatMap(([format, written]) =>
    Option.toArray(written)
      .map((text) => text.trim())
      .filter((text) => text !== "")
      .map((text) => ({ format, text }))
  );

const REALLY_ENDED: Readonly<Record<RunOutcome, string>> = {
  completed: "it really finished",
  failed: "it really failed",
  stopped: "it really stopped",
};

const correctedText = (
  was: EarlierOutcome,
  outcome: RunOutcome,
  neverStarted: boolean
): string =>
  `First recorded as ${earlierOutcomeWord(was)}; ${neverStarted ? "nothing was started there" : REALLY_ENDED[outcome]}. ${NOTHING_RERUN_TEXT}`;

const subagentNoteOf = (
  note: HarnessNote,
  childTitles: ChildTitles
): Option.Option<SubagentNoteLine> => {
  if (
    note._tag === "BudgetNotice" ||
    note._tag === "CommandEnded" ||
    note._tag === "QuestionAnswered" ||
    note._tag === "ReadOnlyNotApplied" ||
    note._tag === "Verdict"
  ) {
    return Option.none();
  }

  const title = Option.getOrElse(
    Option.orElse(note.title, () => childTitles(note.childThreadId)),
    () => "Subagent"
  );

  if (note._tag === "Question") {
    return Option.some({
      kind: "question",
      childThreadId: note.childThreadId,
      title,
      hand: Option.none(),
      handTitle: Option.none(),
      word: "asks",
      tone: "waiting",
      facts: [],
      body: noteParts([
        ["markdown", Option.some(note.question)],
        [
          "plain",
          note.options.length === 0
            ? Option.none()
            : Option.some(`Choices: ${note.options.join(" · ")}`),
        ],
      ]),
    });
  }

  const folder = Option.flatMap(note.workspace, handFolderOf);
  const standing = endedStandingOf(note, Option.isSome(folder));
  const neverStarted = Option.contains(note.handEnding, "never_started");
  const look = Option.match(standing, {
    onNone: () => OUTCOME_LOOK[note.outcome],
    onSome: (known) => {
      const { tone, word } = standingStatus(known);

      return { tone, word: word.toLowerCase() };
    },
  });
  const failure = Option.isSome(standing)
    ? Option.none<string>()
    : Option.flatMap(note.errorClass, (errorClass) =>
        Option.fromUndefinedOr(FAILURE_WORDS[errorClass])
      );
  const check = Option.map(note.check, (shown) => CHECK_WORDS[shown.status]);
  const reported = Option.flatMap(note.summary, (summary) =>
    Option.filter(summary.status, (status) => status !== "done")
  );
  const facts = [
    ...Option.toArray(failure),
    ...(note.outcome === "stopped" &&
    neverStarted &&
    Option.isNone(note.corrects)
      ? ["nothing was started"]
      : []),
    ...Option.toArray(check),
    ...Option.toArray(reported),
    ...(Option.exists(note.summary, (summary) => summary.truncated)
      ? ["summary cut short"]
      : []),
    ...(note.wakesPaused ? ["wakes paused"] : []),
  ];
  const checkDetail = Option.flatMap(note.check, (shown) =>
    shown.status === "met"
      ? Option.none()
      : Option.map(shown.detail, (detail) => `Done-when: ${detail}`)
  );

  return Option.some({
    kind: Option.isSome(note.corrects) ? "correction" : "settlement",
    childThreadId: note.childThreadId,
    title,
    hand: Option.map(folder, ({ hand }) => hand),
    handTitle: Option.fromUndefinedOr(note.handTitle),
    word: look.word,
    tone: look.tone,
    facts,
    body: noteParts([
      [
        "plain",
        Option.map(note.corrects, (was) =>
          correctedText(was, note.outcome, neverStarted)
        ),
      ],
      ["plain", Option.map(note.errorDetail, withoutOutcomeLead)],
      ["markdown", Option.map(note.summary, (summary) => summary.text)],
      ["plain", checkDetail],
    ]),
  });
};

const noteLineText = (line: SubagentNoteLine): string =>
  [
    [
      line.kind === "correction" ? `Correction: ${line.title}` : line.title,
      line.word,
      ...line.facts,
    ].join(" · "),
    noteBodyText(line),
  ].join("\n");

const noticeRow = (
  entry: ParsedEntry,
  turnKey: Option.Option<string>,
  children: ReadonlyArray<SubagentChild>
): TimelineRow => {
  if (entry._tag === "Note") {
    const line = Option.flatMap(entry.note, (note) =>
      subagentNoteOf(note, childTitlesOf(children))
    );

    if (Option.isSome(line)) {
      return {
        ...base(entry.key, noteLineText(line.value), turnKey),
        _tag: "SubagentNote",
        note: line.value,
        timestampMs: entry.timestampMs,
      };
    }
  }

  const text = entry._tag === "Assistant" ? "" : entry.text;
  const kind = NOTICE_KIND[entry._tag] ?? "other";

  return { ...base(entry.key, text, turnKey), _tag: "Notice", kind, text };
};

const timeBounds = (
  turn: Turn
): {
  readonly start: Option.Option<number>;
  readonly end: Option.Option<number>;
} => {
  const start = Option.flatMap(turn.opener, (opener) => opener.timestampMs);
  let end: Option.Option<number> = Option.none();

  for (const entry of turn.entries) {
    const stamp = stampOf(entry);

    if (Option.isSome(stamp)) {
      end = Option.some(
        Math.max(
          stamp.value,
          Option.getOrElse(end, () => 0)
        )
      );
    }
  }

  return { start, end };
};

const turnDuration = (
  turn: Turn,
  items: ReadonlyArray<WorkItem>
): Option.Option<number> => {
  const { end, start } = timeBounds(turn);

  if (Option.isSome(start) && Option.isSome(end) && end.value >= start.value) {
    return Option.some(end.value - start.value);
  }

  const known = items.flatMap((item) => Option.toArray(item.durationMs));

  return known.length === 0
    ? Option.none()
    : Option.some(known.reduce((sum, ms) => sum + ms, 0));
};

const wasStopped = (turn: Turn): boolean => {
  const last = turn.entries.findLast((entry) => entry._tag === "Assistant");

  return (
    last?._tag === "Assistant" && Option.contains(last.stopReason, "aborted")
  );
};

const openerRows = (
  turn: Turn,
  children: ReadonlyArray<SubagentChild>
): ReadonlyArray<TimelineRow> =>
  Option.match(turn.opener, {
    onNone: () => [],
    onSome: (opener): ReadonlyArray<TimelineRow> => {
      if (opener._tag === "Note") {
        return [noticeRow(opener, NO_KEY, children)];
      }

      return opener._tag === "User"
        ? [
            {
              ...base(opener.key, opener.text),
              _tag: "User",
              entryId: opener.entryId,
              steered: opener.steered,
              text: opener.text,
              images: opener.images,
              files: opener.attachments.filter(
                (attachment) => attachment.kind !== "image"
              ),
              timestampMs: opener.timestampMs,
              groupedWithPrevious: false,
              groupedWithNext: false,
            },
          ]
        : [
            {
              ...base(opener.key, opener.text),
              _tag: "BrainInput",
              text: opener.text,
              timestampMs: opener.timestampMs,
            },
          ];
    },
  });

const isPreview = (item: WorkItem): boolean =>
  Option.exists(item.tool, (tool) => tool.name === HTML_PREVIEW_TOOL);

const imagesRow = (
  turnKey: string,
  items: ReadonlyArray<WorkItem>
): ReadonlyArray<TimelineRow> => {
  const images = items.flatMap((item) =>
    isPreview(item)
      ? []
      : Option.match(item.result, {
          onNone: () => [],
          onSome: (result) => result.images,
        })
  );

  return images.length === 0
    ? []
    : [{ ...base(`images:${turnKey}`, ""), _tag: "ViewedImages", images }];
};

const htmlRenderRows = (
  items: ReadonlyArray<WorkItem>
): ReadonlyArray<TimelineRow> =>
  items.flatMap((item) =>
    Option.match(
      Option.flatMap(item.result, (result) => result.htmlRender),
      {
        onNone: (): ReadonlyArray<TimelineRow> => [],
        onSome: (render) => [
          {
            ...base(`html:${render.attachmentId}`, render.title),
            _tag: "HtmlRender",
            render,
          },
        ],
      }
    )
  );

const planArtifactRows = (
  turnKey: string,
  items: ReadonlyArray<WorkItem>
): ReadonlyArray<TimelineRow> =>
  planArtifactsOf(items).map((artifact) =>
    artifact._tag === "ProposedPlan"
      ? {
          ...base(
            `plan:${artifact.callId}`,
            `${artifact.plan.title}\n${artifact.plan.markdown}`
          ),
          _tag: "PlanArtifact",
          artifact,
          actionable: false,
        }
      : {
          ...base(
            `todos:${turnKey}`,
            artifact.items.map((item) => item.content).join("\n")
          ),
          _tag: "PlanArtifact",
          artifact,
          actionable: false,
        }
  );

const terminalOf = (
  units: ReadonlyArray<Unit>
): Option.Option<Extract<Unit, { readonly _tag: "Text" }>> => {
  for (let index = units.length - 1; index >= 0; index -= 1) {
    const unit = units[index];

    if (unit?._tag === "Text") {
      return Option.some(unit);
    }

    if (unit?._tag === "Work") {
      return Option.none();
    }
  }

  return Option.none();
};

const headerPhase = (context: DeriveContext): WorkingPhase => {
  if (context.stopping === true) {
    return "stopping";
  }

  if (Option.isSome(context.live.retry)) {
    return "retrying";
  }

  if (context.live.compacting) {
    return "compacting";
  }

  return context.phase === "preparing" ? "preparing" : "working";
};

const isWorking = (phase: RunPhase): boolean =>
  phase === "working" || phase === "preparing";

const STATE_ORDER: ReadonlyArray<Tone> = [
  "working",
  "waiting",
  "failed",
  "done",
  "accent",
  "neutral",
];

export const subagentTally = (
  children: ReadonlyArray<SubagentChild>
): string => {
  const counts = new Map<string, number>();
  const ordered = children.toSorted(
    (left, right) =>
      STATE_ORDER.indexOf(left.tone) - STATE_ORDER.indexOf(right.tone)
  );

  for (const child of ordered) {
    const word = child.word.toLowerCase();

    counts.set(word, (counts.get(word) ?? 0) + 1);
  }

  return [
    children.length === 1
      ? "1 subagent"
      : `${String(children.length)} subagents`,
    ...[...counts].map(([word, count]) => countedWord(count, word)),
  ].join(" · ");
};

const subagentRows = (
  key: string,
  children: ReadonlyArray<SubagentChild>,
  context: DeriveContext
): ReadonlyArray<TimelineRow> => {
  if (children.length === 0) {
    return [];
  }

  const groupKey = `subagents:${key}`;

  return [
    {
      ...base(
        groupKey,
        children.map((child) => `${child.title}\n${child.word}`).join("\n"),
        NO_KEY,
        children.length > 1 ? Option.some(groupKey) : NO_KEY
      ),
      _tag: "Subagents",
      children,
      label: subagentTally(children),
      expanded:
        children.length === 1 ||
        context.expandAll ||
        context.expandedGroups.has(groupKey),
    },
  ];
};

const hasAgentStep = (row: TimelineRow): boolean => {
  if (row._tag === "WorkItem") {
    return row.item.kind === "agent";
  }

  return (
    row._tag === "WorkGroup" && row.items.some((item) => item.kind === "agent")
  );
};

const placeAfterStep = (
  rows: ReadonlyArray<TimelineRow>,
  placed: ReadonlyArray<TimelineRow>
): ReadonlyArray<TimelineRow> => {
  if (placed.length === 0) {
    return rows;
  }

  const anchor = rows.findLastIndex(hasAgentStep);

  return anchor === -1
    ? [...rows, ...placed]
    : [...rows.slice(0, anchor + 1), ...placed, ...rows.slice(anchor + 1)];
};

interface TurnPlacements {
  readonly asks: ReadonlyArray<ApprovalLine>;
  readonly children: ReadonlyArray<SubagentChild>;
  readonly answered: ReadonlyArray<TimelineRow>;
}

const withoutLeading = (
  turn: Turn,
  switchedAt: Option.Option<ParsedEntry>
): Turn =>
  Option.match(switchedAt, {
    onNone: () => turn,
    onSome: (leading) => ({
      ...turn,
      entries: turn.entries.filter((entry) => entry !== leading),
    }),
  });

const REMOVED_UNCONFIRMED =
  /^.+ was removed from this brain before it confirmed the end of its work here\./u;

const staysInView = (row: TimelineRow): boolean =>
  row._tag === "Notice" && REMOVED_UNCONFIRMED.test(row.text);

const turnRows = (
  turn: Turn,
  isLast: boolean,
  placements: TurnPlacements,
  context: DeriveContext
): ReadonlyArray<TimelineRow> => {
  const { answered, asks, children } = placements;
  const active = isLast && isWorking(context.phase);
  const stoppedNow = isLast && context.phase === "stopped";
  const switchedAt = leadingSwitchOf(turn.entries);
  const units = unitsOf(withoutLeading(turn, switchedAt), {
    active,
    stopped: stoppedNow,
    live: context.live,
    childTitles: childTitlesOf(context.children),
    gates: isLast ? gatesOf(turn, context.approvals) : NO_GATES,
    unanswered: unansweredCallsOf(
      turn.entries,
      asks.map(({ approval }) => approval)
    ),
  });
  const items = units.flatMap((unit) =>
    unit._tag === "Work" ? [unit.item] : []
  );
  const shownItems = items.filter((item) => visible(item, context.visibility));
  const terminal = active ? Option.none() : terminalOf(units);
  const terminalKey = Option.map(terminal, (unit) => unit.key);
  const head = [
    ...Option.match(switchedAt, {
      onNone: (): ReadonlyArray<TimelineRow> => [],
      onSome: (entry) => [dividerRow({ _tag: "Divider", entry }, NO_KEY)],
    }),
    ...openerRows(turn, context.children),
  ];
  const tail = Option.match(terminal, {
    onNone: (): ReadonlyArray<TimelineRow> => [],
    onSome: (unit) => [assistantRow(unit, true, NO_KEY)],
  });
  const spawned = subagentRows(turn.key, children, context);

  if (context.visibility === "zen") {
    return [
      ...head,
      ...answerOnlyRows(units, context.children),
      ...htmlRenderRows(items),
      ...planArtifactRows(turn.key, items),
      ...answered,
      ...(active ? [] : tail),
    ];
  }

  if (active) {
    return [
      ...head,
      ...placeAfterStep(unitRows(units, NO_KEY, NO_KEY, context), spawned),
      ...htmlRenderRows(items),
      ...planArtifactRows(turn.key, items),
      ...answered,
    ];
  }

  const foldable = shownItems.length > 0 && !stoppedNow;

  if (!foldable) {
    return [
      ...head,
      ...placeAfterStep(unitRows(units, terminalKey, NO_KEY, context), spawned),
      ...imagesRow(turn.key, items),
      ...htmlRenderRows(items),
      ...planArtifactRows(turn.key, items),
      ...answered,
      ...tail,
    ];
  }

  const foldKey = `fold:${turn.key}`;
  const expanded = context.expandedTurns.has(foldKey);
  const stopped = wasStopped(turn);
  const inner = unitRows(units, terminalKey, Option.some(foldKey), context);
  const open = expanded || context.expandAll;

  return [
    ...head,
    {
      ...base(foldKey, ""),
      _tag: "TurnFold",
      foldKey,
      label: foldLabel(turnDuration(turn, items), shownItems, stopped),
      stopped,
      expanded,
      failures: countOf(shownItems, "failed"),
      declined: countOf(shownItems, "declined"),
      unknown: countOf(shownItems, "ended"),
      refusals: refusalsOf(shownItems),
      segments: traceSegments(shownItems),
    },
    ...(open
      ? placeAfterStep(inner, spawned)
      : [...inner.filter(staysInView), ...spawned]),
    ...imagesRow(turn.key, items),
    ...htmlRenderRows(items),
    ...planArtifactRows(turn.key, items),
    ...answered,
    ...tail,
  ];
};

const workingHeaderRow = (
  turns: ReadonlyArray<Turn>,
  context: DeriveContext
): ReadonlyArray<TimelineRow> =>
  isWorking(context.phase)
    ? [
        {
          ...base("working", ""),
          _tag: "WorkingHeader",
          phase: headerPhase(context),
          retry: context.live.retry,
          startedAtMs: Option.orElse(context.runStartedAtMs, () =>
            Option.flatMap(
              Option.flatMap(
                Option.fromUndefinedOr(turns.at(-1)),
                (turn) => turn.opener
              ),
              (opener) => opener.timestampMs
            )
          ),
        },
      ]
    : [];

const childrenByTurn = (
  turns: ReadonlyArray<Turn>,
  children: ReadonlyArray<SubagentChild>
): ReadonlyMap<number, ReadonlyArray<SubagentChild>> => {
  const placed = new Map<number, Array<SubagentChild>>();
  const starts = turns.map((turn) =>
    Option.flatMap(turn.opener, (opener) => opener.timestampMs)
  );

  for (const child of children) {
    const at = Option.match(child.spawnedAtMs, {
      onNone: () => turns.length - 1,
      onSome: (spawnedAt) => {
        const found = starts.findLastIndex((start) =>
          Option.exists(start, (ms) => ms <= spawnedAt)
        );

        return found === -1 ? turns.length - 1 : found;
      },
    });
    const held = placed.get(at) ?? [];

    held.push(child);
    placed.set(at, held);
  }

  return placed;
};

const groupUsers = (
  rows: ReadonlyArray<TimelineRow>
): ReadonlyArray<TimelineRow> =>
  rows.map((row, index) => {
    if (row._tag !== "User") {
      return row;
    }

    return {
      ...row,
      groupedWithPrevious: rows[index - 1]?._tag === "User",
      groupedWithNext: rows[index + 1]?._tag === "User",
    };
  });

const SETTLED_PHASES: ReadonlySet<RunPhase> = new Set<RunPhase>([
  "idle",
  "stopped",
  "failed",
]);

const liveRows = (
  entries: ReadonlyArray<ParsedEntry>,
  context: DeriveContext
): ReadonlyArray<TimelineRow> => {
  const { live } = context;
  const settled = SETTLED_PHASES.has(context.phase);
  const committed = callIdsOf(entries);
  const tools = settled
    ? []
    : live.tools.filter(
        (tool) => tool.status !== "done" && !committed.has(tool.callId)
      );
  const output: Readonly<Record<string, string>> = settled
    ? {}
    : Object.fromEntries(
        Object.entries(live.toolOutput).filter(
          ([callId]) => !committed.has(callId)
        )
      );
  const rows: Array<TimelineRow> = [];

  if (
    context.visibility !== "zen" &&
    (live.thinking !== "" || tools.length > 0 || Object.keys(output).length > 0)
  ) {
    rows.push({
      ...base(
        "live-work",
        `${live.thinking}\n${Object.values(output).join("\n")}`
      ),
      _tag: "LiveWork",
      thinking: live.thinking,
      tools,
      toolOutput: output,
    });
  }

  if (live.text !== "") {
    rows.push({
      ...base("live", live.text),
      _tag: "LiveAssistant",
      text: live.text,
    });
  }

  return rows;
};

const shownPending = (line: ApprovalLine): boolean =>
  isPending(line) &&
  (line.approval.route === "user" || line.approval.kind === "question");

const approvalRows = (
  approvals: ReadonlyArray<ApprovalLine>
): ReadonlyArray<TimelineRow> =>
  approvals.filter(shownPending).map((line): TimelineRow => ({
    ...base(`approval:${line.approvalId}`, ""),
    _tag: "Approval",
    line,
  }));

const sameAttachments = (
  shown: ReadonlyArray<AttachmentRef>,
  held: ReadonlyArray<AttachmentRef>
): boolean =>
  shown.length === held.length &&
  held.every((attachment) => shown.some((ref) => ref.id === attachment.id));

export const outboxRowKey = (requestId: string): string =>
  `outbox:${requestId}`;

export const claimsOutbox = (entry: ParsedEntry, held: OutboxEntry): boolean =>
  entry._tag === "User" &&
  Option.match(entry.requestId, {
    onSome: (requestId) => requestId === held.requestId,
    onNone: () =>
      entry.entryId > held.afterEntryId &&
      entry.text.trim() === held.text.trim() &&
      sameAttachments(entry.attachments, held.attachments),
  });

export const unsentOutbox = (
  outbox: ReadonlyArray<OutboxEntry>,
  entries: ReadonlyArray<ParsedEntry>
): ReadonlyArray<OutboxEntry> => {
  const claimed = new Set<number>();

  return outbox.filter((held) => {
    const shown = entries.find(
      (entry) => !claimed.has(entry.entryId) && claimsOutbox(entry, held)
    );

    if (shown === undefined) {
      return true;
    }

    claimed.add(shown.entryId);

    return false;
  });
};

export const outboxLabel = (entry: OutboxEntry, phase: RunPhase): string => {
  if (entry.state === "sending") {
    return "Not sent yet";
  }

  if (entry.steer) {
    return "Steering";
  }

  return phase === "working" || phase === "preparing" ? "Queued" : "Sent";
};

const outboxRows = (
  entries: ReadonlyArray<ParsedEntry>,
  context: DeriveContext
): ReadonlyArray<TimelineRow> =>
  unsentOutbox(context.outbox, entries).map((entry): TimelineRow => ({
    ...base(outboxRowKey(entry.requestId), entry.text),
    _tag: "Outbox",
    text: entry.text,
    attachments: entry.attachments,
    label: outboxLabel(entry, context.phase),
    sent: entry.state === "accepted",
  }));

const answeredRow = (line: ApprovalLine): TimelineRow => {
  const summary = answeredSummaryOf(line.approval);

  return {
    ...base(`answered:${line.approvalId}`, answeredSearchText(summary)),
    _tag: "AnsweredRequest",
    line,
    summary,
  };
};

const startedAtOf = (entry: ParsedEntry): Option.Option<number> =>
  entry._tag === "Assistant" ? entry.timestampMs : stampOf(entry);

const turnStartOf = (turn: Turn): Option.Option<number> =>
  Option.match(turn.opener, {
    onSome: (opener) => opener.timestampMs,
    onNone: () => {
      const stamps = turn.entries.flatMap((entry) =>
        Option.toArray(startedAtOf(entry))
      );

      return stamps.length === 0
        ? Option.none()
        : Option.some(Math.min(...stamps));
    },
  });

const asksByTurn = (
  turns: ReadonlyArray<Turn>,
  approvals: ReadonlyArray<ApprovalLine>
): ReadonlyMap<number, ReadonlyArray<ApprovalLine>> => {
  const placed = new Map<number, Array<ApprovalLine>>();
  const starts = turns.map(turnStartOf);

  for (const line of approvals.toSorted(byRequestedAt)) {
    const requestedAt = DateTime.toEpochMillis(line.approval.requestedAt);
    const at = starts.findLastIndex((start) =>
      Option.exists(start, (ms) => ms <= requestedAt)
    );

    if (at !== -1) {
      const lines = placed.get(at) ?? [];

      lines.push(line);
      placed.set(at, lines);
    }
  }

  return placed;
};

const isProposedPlan = (row: TimelineRow): boolean =>
  row._tag === "PlanArtifact" && row.artifact._tag === "ProposedPlan";

const withActionablePlan = (
  rows: ReadonlyArray<TimelineRow>
): ReadonlyArray<TimelineRow> => {
  const newest = rows.findLastIndex(isProposedPlan);

  if (
    newest === -1 ||
    rows.slice(newest + 1).some((row) => row._tag === "User")
  ) {
    return rows;
  }

  return rows.map((row, index) =>
    index === newest && row._tag === "PlanArtifact"
      ? { ...row, actionable: true }
      : row
  );
};

export const deriveTimelineRows = (
  entries: ReadonlyArray<ParsedEntry>,
  context: DeriveContext
): ReadonlyArray<TimelineRow> => {
  const turns = turnsOf(withModelSwitches(withCompactionTokens(entries)));
  const lastTurn = turns.at(-1);
  const placed = childrenByTurn(turns, context.children);
  const asks = asksByTurn(turns, context.approvals);
  const rows = turns.flatMap((turn, index) =>
    turnRows(
      turn,
      index === turns.length - 1,
      {
        children: placed.get(index) ?? [],
        asks: asks.get(index) ?? [],
        answered: (asks.get(index) ?? [])
          .filter((line) => !isPending(line))
          .map(answeredRow),
      },
      context
    )
  );
  const orphans =
    turns.length === 0 && context.visibility !== "zen"
      ? subagentRows("none", context.children, context)
      : [];
  const lastTurnEntries = lastTurn?.entries ?? [];

  return groupUsers([
    ...withActionablePlan(rows),
    ...orphans,
    ...liveRows(lastTurnEntries, context),
    ...approvalRows(context.approvals),
    ...workingHeaderRow(turns, context),
    ...outboxRows(entries, context),
  ]);
};

export const VISIT_LINE_KEY = "visit-line";

const stampOfRow = (row: TimelineRow): Option.Option<number> =>
  row._tag === "User" ||
  row._tag === "BrainInput" ||
  row._tag === "Assistant" ||
  row._tag === "SubagentNote"
    ? row.timestampMs
    : Option.none();

const visitLineCache = new WeakMap<
  ReadonlyArray<TimelineRow>,
  { readonly lastVisitMs: number; readonly rows: ReadonlyArray<TimelineRow> }
>();

const placeVisitLine = (
  rows: ReadonlyArray<TimelineRow>,
  lastVisitMs: number
): ReadonlyArray<TimelineRow> => {
  const at = rows.findIndex((row) =>
    Option.exists(stampOfRow(row), (ms) => ms > lastVisitMs)
  );
  const seenBefore = rows
    .slice(0, Math.max(at, 0))
    .some((row) => Option.isSome(stampOfRow(row)));

  return at <= 0 || !seenBefore
    ? rows
    : [
        ...rows.slice(0, at),
        { ...base(VISIT_LINE_KEY, ""), _tag: "VisitLine" },
        ...rows.slice(at),
      ];
};

export const withVisitLine = (
  rows: ReadonlyArray<TimelineRow>,
  lastVisitMs: Option.Option<number>
): ReadonlyArray<TimelineRow> => {
  if (Option.isNone(lastVisitMs)) {
    return rows;
  }

  const held = visitLineCache.get(rows);

  if (held !== undefined && held.lastVisitMs === lastVisitMs.value) {
    return held.rows;
  }

  const placed = placeVisitLine(rows, lastVisitMs.value);

  visitLineCache.set(rows, { lastVisitMs: lastVisitMs.value, rows: placed });

  return placed;
};

const OPENER_TAGS: ReadonlySet<TimelineRowTag> = new Set<TimelineRowTag>([
  "User",
  "BrainInput",
  "SubagentNote",
]);

const TRAILING_TAGS: ReadonlySet<TimelineRowTag> = new Set<TimelineRowTag>([
  "LiveWork",
  "LiveAssistant",
  "Approval",
  "WorkingHeader",
  "Outbox",
]);

const openerAfter = (row: TimelineRow, atMs: number): boolean =>
  OPENER_TAGS.has(row._tag) &&
  Option.exists(stampOfRow(row), (ms) => ms > atMs);

const runEndIndex = (
  rows: ReadonlyArray<TimelineRow>,
  atMs: number
): number => {
  const opener = rows.findIndex((row) => openerAfter(row, atMs));

  if (opener !== -1) {
    return rows[opener - 1]?._tag === "VisitLine" ? opener - 1 : opener;
  }

  const lastOpener = rows.findLastIndex((row) => OPENER_TAGS.has(row._tag));
  const trailing = rows.findIndex(
    (row, index) => index > lastOpener && TRAILING_TAGS.has(row._tag)
  );

  return trailing === -1 ? rows.length : trailing;
};

const changedRunsOf = (
  checkpoints: ReadonlyArray<CheckpointLine>
): ReadonlyArray<{
  readonly turn: CheckpointTurn;
  readonly atMs: number;
  readonly capture: CapturedCheckpoint;
}> =>
  checkpoints.flatMap((line) =>
    line.turn > 0 &&
    line.capture._tag === "Captured" &&
    line.capture.files.length + line.capture.omittedFiles > 0
      ? [
          {
            turn: line.turn,
            atMs: DateTime.toEpochMillis(line.at),
            capture: line.capture,
          },
        ]
      : []
  );

const changedFilesCache = new WeakMap<
  ReadonlyArray<TimelineRow>,
  {
    readonly checkpoints: ReadonlyArray<CheckpointLine>;
    readonly rows: ReadonlyArray<TimelineRow>;
  }
>();

const firstOpenerMs = (
  rows: ReadonlyArray<TimelineRow>
): Option.Option<number> =>
  Option.flatMap(
    Option.fromUndefinedOr(rows.find((row) => OPENER_TAGS.has(row._tag))),
    stampOfRow
  );

const placeChangedFiles = (
  rows: ReadonlyArray<TimelineRow>,
  checkpoints: ReadonlyArray<CheckpointLine>
): ReadonlyArray<TimelineRow> => {
  const placed = new Map<number, Array<TimelineRow>>();
  const firstMs = firstOpenerMs(rows);
  const shown = changedRunsOf(checkpoints).filter((run) =>
    Option.exists(firstMs, (ms) => ms <= run.atMs)
  );

  for (const run of shown) {
    const at = runEndIndex(rows, run.atMs);
    const held = placed.get(at) ?? [];

    held.push({
      ...base(`changes:${String(run.turn)}`, ""),
      _tag: "ChangedFiles",
      turn: run.turn,
      capture: run.capture,
    });
    placed.set(at, held);
  }

  return placed.size === 0
    ? rows
    : [
        ...rows.flatMap((row, index) => [...(placed.get(index) ?? []), row]),
        ...(placed.get(rows.length) ?? []),
      ];
};

export const withChangedFiles = (
  rows: ReadonlyArray<TimelineRow>,
  checkpoints: ReadonlyArray<CheckpointLine>
): ReadonlyArray<TimelineRow> => {
  if (checkpoints.length === 0) {
    return rows;
  }

  const held = changedFilesCache.get(rows);

  if (held !== undefined && held.checkpoints === checkpoints) {
    return held.rows;
  }

  const placed = placeChangedFiles(rows, checkpoints);

  changedFilesCache.set(rows, { checkpoints, rows: placed });

  return placed;
};

export interface RowsMemo {
  readonly rows: (
    entries: ReadonlyArray<ParsedEntry>,
    context: DeriveContext,
    inputs: ReadonlyArray<unknown>
  ) => ReadonlyArray<TimelineRow>;
}

export const makeRowsMemo = (): RowsMemo => {
  let held:
    | {
        readonly entries: ReadonlyArray<ParsedEntry>;
        readonly inputs: ReadonlyArray<unknown>;
        readonly rows: ReadonlyArray<TimelineRow>;
      }
    | undefined;

  return {
    rows: (entries, context, inputs) => {
      if (
        held !== undefined &&
        held.entries === entries &&
        held.inputs.length === inputs.length &&
        held.inputs.every((input, index) => input === inputs[index])
      ) {
        return held.rows;
      }

      const rows = deriveTimelineRows(entries, context);

      held = { entries, inputs, rows };

      return rows;
    },
  };
};

export const deriveFromItems = (
  items: ReadonlyArray<TranscriptItem>,
  context: DeriveContext
): ReadonlyArray<TimelineRow> =>
  deriveTimelineRows(parseTranscriptItems(items), context);

export interface UserTurnMark {
  readonly key: string;
  readonly prompt: string;
  readonly answer: string;
}

const attachedPrompt = (
  images: ReadonlyArray<ImageRef>,
  files: ReadonlyArray<AttachmentRef>
): string => {
  const imageLabel =
    images.length === 1 ? "1 image" : `${String(images.length)} images`;
  const labels = [
    ...(images.length > 0 ? [imageLabel] : []),
    ...files.map((file) => file.name),
  ];
  return labels.join(", ");
};

export const userTurnsOf = (
  rows: ReadonlyArray<TimelineRow>
): ReadonlyArray<UserTurnMark> => {
  const marks: Array<{ key: string; prompt: string; answer: string }> = [];

  for (const row of rows) {
    if (row._tag === "User") {
      marks.push({
        key: row.key,
        prompt:
          row.text.trim() === ""
            ? attachedPrompt(row.images, row.files)
            : row.text,
        answer: "",
      });
    } else if (row._tag === "Assistant" && row.isTerminal) {
      const last = marks.at(-1);

      if (last !== undefined && last.answer === "") {
        last.answer = row.text;
      }
    }
  }

  return marks;
};

export interface FindMatch {
  readonly rowKey: string;
  readonly turnKey: Option.Option<string>;
  readonly groupKey: Option.Option<string>;
  readonly itemKey: Option.Option<string>;
  readonly messageKey: Option.Option<string>;
}

const matchOf = (
  row: TimelineRow,
  itemKey: Option.Option<string>
): FindMatch => ({
  rowKey: row.key,
  turnKey: row.turnKey,
  groupKey: row.groupKey,
  itemKey,
  messageKey: row._tag === "User" ? Option.some(row.key) : NO_KEY,
});

export const findMatches = (
  rows: ReadonlyArray<TimelineRow>,
  query: string
): ReadonlyArray<FindMatch> => {
  const needle = query.trim().toLowerCase();

  if (needle === "") {
    return [];
  }

  return rows.flatMap((row): ReadonlyArray<FindMatch> => {
    if (!row.searchText.toLowerCase().includes(needle)) {
      return [];
    }

    if (row._tag === "WorkGroup") {
      const items = row.items.filter((item) =>
        searchOfItem(item).toLowerCase().includes(needle)
      );

      return items.length === 0
        ? [matchOf(row, NO_KEY)]
        : items.map((item) => matchOf(row, Option.some(item.key)));
    }

    return [
      matchOf(
        row,
        row._tag === "WorkItem" ? Option.some(row.item.key) : NO_KEY
      ),
    ];
  });
};

const brainFoundEntryOf = (row: TimelineRow): Option.Option<number> => {
  if (row._tag === "User" || row._tag === "Assistant") {
    return Option.some(row.entryId);
  }

  const keyed =
    row._tag === "Notice" && row.kind === "notice"
      ? /^entry:(?<entryId>\d+)$/u.exec(row.key)?.groups?.entryId
      : undefined;

  return keyed === undefined ? Option.none() : Option.some(Number(keyed));
};

export const entryMatches = (
  rows: ReadonlyArray<TimelineRow>,
  query: string
): ReadonlyArray<FindMatch> => {
  const needle = query.trim().toLowerCase();

  if (needle === "") {
    return [];
  }

  const found = new Set<number>();

  return rows.flatMap((row): ReadonlyArray<FindMatch> => {
    const entry = brainFoundEntryOf(row);

    if (
      Option.isNone(entry) ||
      found.has(entry.value) ||
      !row.searchText.toLowerCase().includes(needle)
    ) {
      return [];
    }

    found.add(entry.value);

    return [matchOf(row, NO_KEY)];
  });
};

export const userPromptsOf = (
  entries: ReadonlyArray<ParsedEntry>
): ReadonlyArray<string> =>
  entries.flatMap((entry) =>
    entry._tag === "User" && entry.text.trim() !== "" ? [entry.text] : []
  );
