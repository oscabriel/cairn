import { couldNotStart } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import type {
  ApprovalLine,
  ThreadDetail,
} from "@cairn/domain/views/ThreadDetailView";
import { Duration, Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CairnUi } from "../../queries/CairnUi.ts";
import { TranscriptQuery } from "../../queries/TranscriptQuery.ts";
import type { TranscriptState } from "../../queries/TranscriptState.ts";
import { describeThreadState, threadStandingOf } from "../Describe.ts";
import { detailOf, threadOf } from "./ThreadDetailResult.ts";
import { humanToolName } from "./ToolPresentation.ts";
import { decodedArgsSummary } from "./TranscriptView.ts";

export const AnnouncedPhase = Schema.Literals([
  "idle",
  "working",
  "failed",
  "stopped",
]);

export type AnnouncedPhase = typeof AnnouncedPhase.Type;

export interface RunMark {
  readonly key: string;
  readonly label: string;
}

export interface RunSnapshot {
  readonly phase: AnnouncedPhase;
  readonly outcome: string;
  readonly requests: ReadonlyArray<RunMark>;
  readonly steps: ReadonlyArray<RunMark>;
}

export const AnnouncerMemory = Schema.Struct({
  phase: AnnouncedPhase,
  requests: Schema.Array(Schema.String),
  steps: Schema.Array(Schema.String),
});

export type AnnouncerMemory = typeof AnnouncerMemory.Type;

export interface Announcement {
  readonly memory: AnnouncerMemory;
  readonly lines: ReadonlyArray<string>;
  readonly step: Option.Option<string>;
}

export const STEP_GAP = Duration.seconds(2);

export const STEP_LABEL_LIMIT = 120;

const REMEMBERED_STEPS = 200;

export const STOPPED_WORD = "Stopped";

export const WORKING_WORD = "Working";

const memoryOf = (
  snapshot: RunSnapshot,
  previous: ReadonlyArray<string>
): AnnouncerMemory => ({
  phase: snapshot.phase,
  requests: snapshot.requests.map((request) => request.key),
  steps: [
    ...new Set([...previous, ...snapshot.steps.map((step) => step.key)]),
  ].slice(-REMEMBERED_STEPS),
});

const phaseLine = (
  previous: AnnouncedPhase,
  next: RunSnapshot
): Option.Option<string> => {
  if (previous === next.phase) {
    return Option.none();
  }

  if (next.phase === "working") {
    return Option.some(WORKING_WORD);
  }

  return previous === "working" ? Option.some(next.outcome) : Option.none();
};

export const nextAnnouncement = (
  previous: Option.Option<AnnouncerMemory>,
  next: RunSnapshot
): Announcement => {
  if (Option.isNone(previous)) {
    return {
      memory: memoryOf(next, []),
      lines: [],
      step: Option.none(),
    };
  }

  const held = previous.value;
  const asked = new Set(held.requests);
  const stepped = new Set(held.steps);
  const requestLines = [
    ...new Set(
      next.requests
        .filter((request) => !asked.has(request.key))
        .map((request) => request.label)
    ),
  ];
  const newSteps = next.steps.filter((step) => !stepped.has(step.key));

  return {
    memory: memoryOf(next, held.steps),
    lines: [...Option.toArray(phaseLine(held.phase, next)), ...requestLines],
    step:
      next.phase === "working" && next.requests.length === 0
        ? Option.map(
            Option.fromUndefinedOr(newSteps.at(-1)),
            (step) => step.label
          )
        : Option.none(),
  };
};

export const sameMemory = (
  left: AnnouncerMemory,
  right: AnnouncerMemory
): boolean =>
  left.phase === right.phase &&
  left.requests.join("\n") === right.requests.join("\n") &&
  left.steps.join("\n") === right.steps.join("\n");

const PHASE: Readonly<Record<ThreadRecord["run"]["activity"], AnnouncedPhase>> =
  {
    preparing: "working",
    working: "working",
    idle: "idle",
    failed: "failed",
    stopped: "stopped",
  };

const isAsked = (line: ApprovalLine): boolean =>
  line.approval.status === "pending" &&
  (line.approval.route === "user" || line.approval.kind === "question");

const isRunning = (thread: ThreadRecord): boolean =>
  thread.run.activity === "working" || thread.run.activity === "preparing";

const outcomeOf = (
  threadId: ThreadId,
  thread: ThreadRecord,
  detail: ThreadDetail
): string =>
  thread.run.activity === "stopped"
    ? STOPPED_WORD
    : describeThreadState({
        standing: threadStandingOf(threadId, thread),
        activity: thread.run.activity,
        failure: thread.run.errorClass,
        couldNotStart: couldNotStart(threadId, thread.run),
        requestKinds: [],
        liveChildren: detail.children.filter((child) => isRunning(child.thread))
          .length,
        unseen: true,
      }).word;

const stepLabel = (label: string): string =>
  label.length > STEP_LABEL_LIMIT
    ? `${label.slice(0, STEP_LABEL_LIMIT).trimEnd()}…`
    : label;

export const runSnapshotOf = (
  threadId: ThreadId,
  thread: ThreadRecord,
  detail: ThreadDetail,
  transcript: TranscriptState
): RunSnapshot => ({
  phase: PHASE[thread.run.activity],
  outcome: outcomeOf(threadId, thread, detail),
  requests: detail.approvals.filter(isAsked).map((line) => ({
    key: line.approvalId,
    label: describeThreadState({
      standing: Option.none(),
      activity: thread.run.activity,
      failure: Option.none(),
      couldNotStart: false,
      requestKinds: [line.approval.kind],
      liveChildren: 0,
      unseen: false,
    }).word,
  })),
  steps: transcript.live.tools
    .filter((slot) => slot.status !== "pending")
    .map((slot) => ({
      key: slot.callId,
      label: stepLabel(
        Option.getOrElse(
          Option.filter(decodedArgsSummary(slot), (summary) => summary !== ""),
          () => humanToolName(slot.name)
        ).replaceAll(/\s+/gu, " ")
      ),
    })),
});

export const RunAnnouncerProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export const RunAnnouncerModel = Schema.Struct({
  memory: Schema.Option(AnnouncerMemory),
  spoken: Schema.String,
  serial: Schema.Finite,
  quiet: Schema.Boolean,
  waiting: Schema.Option(Schema.String),
});

export type RunAnnouncerModel = typeof RunAnnouncerModel.Type;

export const RunAnnouncerMessage = UiSchema.TaggedEnum({
  Observed: {},
  Quieted: { serial: Schema.Finite },
});

export const QuietAnnouncer = Command.make(
  "QuietAnnouncer",
  { args: { serial: Schema.Finite } },
  ({ serial }) =>
    Effect.sleep(STEP_GAP).pipe(
      Effect.as(RunAnnouncerMessage.Quieted({ serial }))
    )
);

const transcriptOf = (
  result: AsyncResult.AsyncResult<TranscriptState, unknown>
): Option.Option<TranscriptState> =>
  AsyncResult.isSuccess(result) ? Option.some(result.value) : Option.none();

const RunAnnouncerDef = Html.component({
  name: "RunAnnouncer",
  props: RunAnnouncerProps,
  model: RunAnnouncerModel,
  message: RunAnnouncerMessage,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
      onChange: () => RunAnnouncerMessage.Observed(),
    },
    transcript: {
      query: TranscriptQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
      }),
      onChange: () => RunAnnouncerMessage.Observed(),
    },
  },
});

const said = (model: RunAnnouncerModel, text: string): RunAnnouncerModel => ({
  ...model,
  spoken: text,
  serial: model.serial + 1,
  quiet: true,
});

export const announcementText = (lines: ReadonlyArray<string>): string =>
  lines
    .map((line, index) =>
      index === lines.length - 1 || /[.!?:…]$/u.test(line) ? line : `${line}.`
    )
    .join(" ");

export const RunAnnouncerNoDeps = RunAnnouncerDef.make({
  init: () => ({
    memory: Option.none(),
    spoken: "",
    serial: 0,
    quiet: false,
    waiting: Option.none(),
  }),
  update: {
    Observed: ($) => {
      const snapshot = Option.flatMap(threadOf($.queries.detail), (thread) =>
        Option.flatMap(detailOf($.queries.detail), (detail) =>
          Option.map(transcriptOf($.queries.transcript), (transcript) =>
            runSnapshotOf($.props.threadId, thread, detail, transcript)
          )
        )
      );

      if (Option.isNone(snapshot)) {
        return $.model;
      }

      const next = nextAnnouncement($.model.memory, snapshot.value);
      const remembered = Option.exists($.model.memory, (held) =>
        sameMemory(held, next.memory)
      );
      const base: RunAnnouncerModel = {
        ...$.model,
        memory: remembered ? $.model.memory : Option.some(next.memory),
        waiting:
          next.memory.phase === "working" ? $.model.waiting : Option.none(),
      };

      if (next.lines.length > 0) {
        const spoken = said(
          { ...base, waiting: Option.orElse(next.step, () => base.waiting) },
          announcementText(next.lines)
        );

        return $.set(spoken).run(
          QuietAnnouncer.make({ serial: spoken.serial })
        );
      }

      if (Option.isSome(next.step)) {
        if (base.quiet) {
          return $.set({ ...base, waiting: next.step });
        }

        const spoken = said(base, next.step.value);

        return $.set(spoken).run(
          QuietAnnouncer.make({ serial: spoken.serial })
        );
      }

      return remembered &&
        Option.isNone($.model.waiting) === Option.isNone(base.waiting)
        ? $.model
        : $.set(base);
    },
    Quieted: ($, { serial }) => {
      if (serial !== $.model.serial) {
        return $.model;
      }

      if (Option.isNone($.model.waiting)) {
        return $.set({ ...$.model, quiet: false });
      }

      const spoken = said(
        { ...$.model, waiting: Option.none() },
        $.model.waiting.value
      );

      return $.set(spoken).run(QuietAnnouncer.make({ serial: spoken.serial }));
    },
  },
  view: (h, model) =>
    h.div
      .attrs({ "data-slot": "run-announcer", "aria-live": "polite" })
      .class("sr-only")
      .children(
        model.spoken !== "" &&
          h.p.key(String(model.serial)).children(model.spoken)
      ),
});
