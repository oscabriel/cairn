import { pendingSubagentRequests } from "@cairn/client-logic/SubagentRollup";
import type { ChildStep } from "@cairn/client-logic/SubagentSteps";
import {
  childStepsOf,
  doneStepCount,
  lastRunAnsweredIn,
} from "@cairn/client-logic/SubagentSteps";
import type { Lineage } from "@cairn/client-logic/ThreadLineage";
import {
  hasLineage,
  lineageOf,
  settledOutcomesOf,
} from "@cairn/client-logic/ThreadLineage";
import type { WorkflowGroup } from "@cairn/client-logic/WorkflowSteps";
import { workflowGroupsOf } from "@cairn/client-logic/WorkflowSteps";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ShellSnapshot } from "@cairn/protocol/Shell";
import {
  CHILD_DOCUMENT,
  ChildDocument,
  SUBAGENTS_DOCUMENT,
} from "@cairn/protocol/Subagents";
import type { Entry } from "@cairn/protocol/Thread";
import { WORKFLOWS_DOCUMENT } from "@cairn/protocol/Workflows";
import { Option, Predicate, Schema, Struct } from "effect";
import type { Html } from "effect/ui/html";

import type { AppRoute } from "../Route.ts";
import { buttonClass } from "../ui/Button.ts";
import { classNames } from "../ui/ClassNames.ts";
import type { StatusMark } from "../ui/Glyph.ts";
import { glyph, markOfTone, statusGlyph } from "../ui/Glyph.ts";
import { ListTree } from "../ui/Phosphor.ts";
import type { Tone } from "../ui/Tone.ts";
import { TONE_TEXT } from "../ui/Tone.ts";
import { Message } from "./Message.ts";
import type { WorkState } from "./Model.ts";

type H = Html.H<Message>;

export const WORK_PANEL_ID = "work-panel";

export interface WorkInputs {
  readonly threadId: ThreadId;
  readonly lineage: Lineage;
  readonly steps: Option.Option<ReadonlyArray<ChildStep>>;
  readonly workflows: ReadonlyArray<WorkflowGroup>;
}

const ChildStepsOf = ChildDocument.mapFields(Struct.pick(["report", "check"]));

const decodeChildSteps = Schema.decodeUnknownOption(ChildStepsOf);

const hasReportIn = (document: Schema.Json | undefined): boolean =>
  Option.exists(decodeChildSteps(document), ({ report }) => report !== null);

const checkIn = (document: Schema.Json | undefined) =>
  Option.flatMap(decodeChildSteps(document), ({ check }) =>
    Option.fromUndefinedOr(check)
  );

interface Memo {
  readonly shell: ShellSnapshot;
  readonly threadId: string;
  readonly subagents: Schema.Json | undefined;
  readonly workflows: Schema.Json | undefined;
  readonly child: Schema.Json | undefined;
  readonly entries: ReadonlyArray<Entry>;
  readonly inputs: Option.Option<WorkInputs>;
}

const memo = new Map<"last", Memo>();

const NO_DOCS: Readonly<Record<string, Schema.Json>> = {};

const NO_ENTRIES: ReadonlyArray<Entry> = [];

interface ThreadRecords {
  readonly docs: Readonly<Record<string, Schema.Json>>;
  readonly entries: ReadonlyArray<Entry>;
}

export interface WorkThreadInput extends ThreadRecords {
  readonly threadId: ThreadId;
}

export interface WorkSource {
  readonly route: AppRoute;
  readonly shell: Option.Option<ShellSnapshot>;
  readonly thread: Option.Option<WorkThreadInput>;
}

const NO_RECORDS: ThreadRecords = { docs: NO_DOCS, entries: NO_ENTRIES };

const deriveInputs = (
  shell: ShellSnapshot,
  threadId: ThreadId,
  { docs, entries }: ThreadRecords
): Option.Option<WorkInputs> => {
  const lineage = lineageOf(
    threadId,
    shell.threads,
    settledOutcomesOf(docs[SUBAGENTS_DOCUMENT])
  );

  const row = shell.threads.find((thread) => thread.id === threadId);

  const steps =
    row === undefined || Option.isNone(row.lineage)
      ? Option.none()
      : Option.some(
          childStepsOf(row, {
            request: Option.fromUndefinedOr(
              pendingSubagentRequests(shell.threads).get(threadId)
            ),
            hasReport: hasReportIn(docs[CHILD_DOCUMENT]),
            answered: lastRunAnsweredIn(entries),
            check: checkIn(docs[CHILD_DOCUMENT]),
          })
        );

  const workflows = workflowGroupsOf(docs[WORKFLOWS_DOCUMENT]);

  return hasLineage(lineage) || workflows.length > 0
    ? Option.some({ threadId, lineage, steps, workflows })
    : Option.none();
};

export const workInputsOf = (source: WorkSource): Option.Option<WorkInputs> => {
  const { route } = source;

  if (!Predicate.isTagged(route, "Thread") || Option.isNone(source.shell)) {
    return Option.none();
  }

  const { threadId } = route.params;
  const shell = source.shell.value;

  const records = Option.match(
    Option.filter(source.thread, (thread) => thread.threadId === threadId),
    { onNone: () => NO_RECORDS, onSome: (thread): ThreadRecords => thread }
  );

  const { docs, entries } = records;

  const subagents = docs[SUBAGENTS_DOCUMENT];
  const workflows = docs[WORKFLOWS_DOCUMENT];
  const child = docs[CHILD_DOCUMENT];
  const last = memo.get("last");

  if (
    last?.shell === shell &&
    last.threadId === threadId &&
    last.subagents === subagents &&
    last.workflows === workflows &&
    last.child === child &&
    last.entries === entries
  ) {
    return last.inputs;
  }

  const inputs = deriveInputs(shell, threadId, records);

  memo.set("last", {
    shell,
    threadId,
    subagents,
    workflows,
    child,
    entries,
    inputs,
  });

  return inputs;
};

export const mark = (h: H, tone: Tone, which: StatusMark = markOfTone(tone)) =>
  h.span
    .class(classNames("inline-flex shrink-0", TONE_TEXT[tone]))
    .children(statusGlyph(h, which, "regular"));

const stepsTone = (steps: ReadonlyArray<ChildStep>): Tone => {
  if (steps.some((step) => step.state === "failed")) {
    return "failed";
  }

  if (steps.some((step) => step.state === "now")) {
    return "working";
  }

  return steps.every((step) => step.state === "done") ? "done" : "neutral";
};

export const stepsCountText = (steps: ReadonlyArray<ChildStep>): string =>
  `${String(doneStepCount(steps))}/${String(steps.length)} steps`;

export interface WorkViewInputs {
  readonly inputs: Option.Option<WorkInputs>;
  readonly isWide: boolean;
}

export const workToggleText = (inputs: WorkInputs): string => {
  if (Option.isSome(inputs.steps)) {
    return stepsCountText(inputs.steps.value);
  }

  const children =
    inputs.lineage.active.length + inputs.lineage.previous.length;

  if (children > 0) {
    return `${String(children)} ${children === 1 ? "subagent" : "subagents"}`;
  }

  const count = inputs.workflows.length;

  return `${String(count)} ${count === 1 ? "workflow" : "workflows"}`;
};

const toggleTone = (inputs: WorkInputs): Tone =>
  Option.match(inputs.steps, {
    onSome: stepsTone,
    onNone: () => (inputs.lineage.active.length > 0 ? "working" : "neutral"),
  });

export const workToggleView = (
  h: H,
  work: WorkState,
  { inputs }: WorkViewInputs
) =>
  Option.match(inputs, {
    onNone: () => null,
    onSome: (shown) => {
      const tone = toggleTone(shown);

      return h.button
        .attr("type", "button")
        .attr("data-testid", "work-toggle")
        .attr("data-slot", "button")
        .attr("aria-expanded", work.isOpen ? "true" : "false")
        .attr("aria-controls", WORK_PANEL_ID)
        .attr("aria-label", `Work: ${workToggleText(shown)}`)
        .on("click", Message.ClickedWork())
        .class(classNames(buttonClass("secondary", "small"), "shrink-0"))
        .children(
          Option.isSome(shown.steps)
            ? mark(h, tone)
            : h.span
                .class(classNames("inline-flex shrink-0", TONE_TEXT[tone]))
                .children(glyph(h, ListTree, "list-tree", "small")),
          h.span
            .attr("data-slot", "work-toggle-count")
            .class("tabular-nums")
            .children(workToggleText(shown))
        );
    },
  });
