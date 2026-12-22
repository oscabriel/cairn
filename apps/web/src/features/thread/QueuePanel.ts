import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { AttachmentRef } from "@cairn/domain/Types";
import type { QueueItemChange } from "@cairn/domain/wire/ThreadRequests";
import { QueuedFrom } from "@cairn/domain/wire/Transcript";
import type { QueueState, QueuedRow } from "@cairn/domain/wire/Transcript";
import { Effect, Option, Schema, Stream } from "effect";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { Dismissal } from "effect/ui/kit";

import { Button, buttonDefaults, IconButton } from "../../kit/Button.ts";
import {
  classNames,
  FOCUS_RING,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import {
  ChangeQueuedMessage,
  ClearQueue,
  SubmitTurn,
} from "../../queries/BrainCommands.ts";
import type {
  BrainCallFailed,
  SubmitFailed,
} from "../../queries/BrainCommands.ts";
import { MintId } from "../../queries/ClientCommands.ts";
import type { TranscriptState } from "../../queries/TranscriptState.ts";
import { callFailureText } from "../Describe.ts";
import { pressedKey } from "../shell/ThreadKeys.ts";
import type { ThreadKeyPayload } from "../shell/ThreadKeys.ts";
import { PanelKeys } from "./PanelRequests.ts";
import { outboxLabel, unsentOutbox } from "./TranscriptModel.ts";
import type { OutboxEntry, RunPhase } from "./TranscriptModel.ts";
import type { ParsedEntry } from "./TranscriptParse.ts";

export const QueuePanelRow = Schema.Struct({
  key: Schema.String,
  requestId: Schema.Option(Schema.String),
  submissionId: Schema.Option(Schema.Int),
  from: QueuedFrom,
  steer: Schema.Boolean,
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
  label: Schema.String,
  pending: Schema.Boolean,
});

export type QueuePanelRow = typeof QueuePanelRow.Type;

export const QueuePhase = Schema.Literals([
  "idle",
  "preparing",
  "working",
  "stopped",
  "failed",
  "other",
]);

export const QueuePanelProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  held: Schema.Boolean,
  phase: QueuePhase,
  rows: Schema.Array(QueuePanelRow),
  keys: PanelKeys,
});

export type QueuePanelProps = typeof QueuePanelProps.Type;

const QueueAction = Schema.Literals([
  "steer",
  "remove",
  "edit",
  "move",
  "resume",
  "clear",
]);

type QueueAction = typeof QueueAction.Type;

const PANEL_KEY = "queue";

export const QueuePanelModel = Schema.Struct({
  editing: Schema.Option(
    Schema.Struct({ key: Schema.String, draft: Schema.String })
  ),
  busy: Schema.Option(
    Schema.Struct({ key: Schema.String, action: QueueAction })
  ),
  refusal: Schema.Option(Schema.String),
});

export type QueuePanelModel = typeof QueuePanelModel.Type;

export const QueuePanelMessage = UiSchema.TaggedEnum({
  ClickedSendNow: { key: Schema.String },
  ClickedRemove: { key: Schema.String },
  ClickedMove: { key: Schema.String, beforeKey: Schema.Option(Schema.String) },
  ClickedEdit: { key: Schema.String },
  ChangedDraft: { text: Schema.String },
  SubmittedEdit: {},
  CancelledEdit: {},
  EditLeftQueue: {},
  ClickedResume: {},
  MintedResume: { requestId: Schema.String },
  ClickedRemoveAll: {},
  PressedSendOldest: {},
  Changed: {},
  Refused: { reason: Schema.String },
});

export type QueuePanelMessage = typeof QueuePanelMessage.Type;

export const QueuePanelEvents = UiSchema.TaggedEnum({
  Withdrew: { requestIds: Schema.Array(Schema.String) },
});

const FROM_WORD: Readonly<Record<QueuedRow["from"], Option.Option<string>>> = {
  user: Option.none(),
  brain: Option.some("Brain input"),
  note: Option.some("Note"),
};

const HELD_HEADING: Readonly<Record<RunPhase, string>> = {
  stopped: "Held after Stop",
  failed: "Held after a failed run",
  idle: "Held",
  preparing: "Held",
  working: "Held",
  other: "Held",
};

const listedRequestIds = (queue: QueueState): ReadonlySet<string> =>
  new Set(queue.items.flatMap((row) => Option.toArray(row.requestId)));

const placedRequestIds = (
  entries: ReadonlyArray<ParsedEntry>
): ReadonlySet<string> =>
  new Set(
    entries.flatMap((entry) =>
      entry._tag === "User" ? Option.toArray(entry.requestId) : []
    )
  );

export const queuesSends = (phase: RunPhase): boolean =>
  phase === "working" || phase === "preparing";

export const keptOutbox = (
  outbox: ReadonlyArray<OutboxEntry>,
  transcript: TranscriptState,
  phase: RunPhase
): ReadonlyArray<OutboxEntry> => {
  const lastEntryId = transcript.items.at(-1)?.entryId ?? -1;
  const withdrawn = new Set(
    transcript.departed
      .filter(
        (departed) => departed.afterEntryId < lastEntryId || !queuesSends(phase)
      )
      .map((departed) => departed.requestId)
  );

  return outbox.filter((entry) => !withdrawn.has(entry.requestId));
};

export const transcriptOutbox = (
  outbox: ReadonlyArray<OutboxEntry>,
  transcript: TranscriptState,
  phase: RunPhase
): ReadonlyArray<OutboxEntry> => {
  const listed = listedRequestIds(transcript.queue);

  return keptOutbox(outbox, transcript, phase).filter(
    (entry) => !listed.has(entry.requestId) && !queuesSends(phase)
  );
};

const keyOf = (row: QueuedRow): string =>
  Option.match(row.requestId, {
    onSome: (requestId) => `request:${requestId}`,
    onNone: () => `submission:${String(row.submissionId)}`,
  });

const brainRow = (row: QueuedRow): QueuePanelRow => ({
  key: keyOf(row),
  requestId: row.requestId,
  submissionId: Option.some(row.submissionId),
  from: row.from,
  steer: row.mode === "steer",
  text: row.text,
  attachments: row.attachments,
  label: row.mode === "steer" ? "Steering" : "Queued",
  pending: false,
});

const pendingRow = (entry: OutboxEntry, phase: RunPhase): QueuePanelRow => ({
  key: `request:${entry.requestId}`,
  requestId: Option.some(entry.requestId),
  submissionId: Option.none(),
  from: "user",
  steer: entry.steer,
  text: entry.text,
  attachments: entry.attachments,
  label: outboxLabel(entry, phase),
  pending: true,
});

export const queuePanelRows = (
  transcript: TranscriptState,
  outbox: ReadonlyArray<OutboxEntry>,
  entries: ReadonlyArray<ParsedEntry>,
  phase: RunPhase
): ReadonlyArray<QueuePanelRow> => {
  const placed = placedRequestIds(entries);
  const listed = listedRequestIds(transcript.queue);

  return [
    ...transcript.queue.items
      .filter(
        (row) => !Option.exists(row.requestId, (known) => placed.has(known))
      )
      .map(brainRow),
    ...unsentOutbox(keptOutbox(outbox, transcript, phase), entries)
      .filter((entry) => !listed.has(entry.requestId) && queuesSends(phase))
      .map((entry) => pendingRow(entry, phase)),
  ];
};

interface Listed {
  readonly row: QueuePanelRow;
  readonly submissionId: number;
}

const listedRows = (
  rows: ReadonlyArray<QueuePanelRow>
): ReadonlyArray<Listed> =>
  rows.flatMap((row) =>
    row.pending
      ? []
      : Option.toArray(
          Option.map(row.submissionId, (submissionId) => ({
            row,
            submissionId,
          }))
        )
  );

const listedOf = (
  rows: ReadonlyArray<QueuePanelRow>,
  key: string
): Option.Option<Listed> =>
  Option.fromUndefinedOr(
    listedRows(rows).find((found) => found.row.key === key)
  );

export const oldestFollowUp = (
  rows: ReadonlyArray<QueuePanelRow>
): Option.Option<QueuePanelRow> =>
  Option.map(
    Option.fromUndefinedOr(listedRows(rows).find(({ row }) => !row.steer)),
    ({ row }) => row
  );

export interface MoveTargets {
  readonly up: Option.Option<Option.Option<string>>;
  readonly down: Option.Option<Option.Option<string>>;
}

const NO_MOVES: MoveTargets = { up: Option.none(), down: Option.none() };

export const moveTargetsOf = (
  rows: ReadonlyArray<QueuePanelRow>,
  key: string
): MoveTargets => {
  const listed = listedRows(rows).map(({ row }) => row);
  const at = listed.findIndex((row) => row.key === key);
  const yours = (from: number): boolean =>
    listed.slice(from).every((row) => row.from === "user");
  const keyAt = (index: number): Option.Option<string> =>
    Option.map(Option.fromUndefinedOr(listed[index]), (row) => row.key);

  if (at === -1 || listed[at]?.steer === true) {
    return NO_MOVES;
  }

  return {
    up: at > 0 && yours(at - 1) ? Option.some(keyAt(at - 1)) : Option.none(),
    down:
      at < listed.length - 1 && yours(at)
        ? Option.some(keyAt(at + 2))
        : Option.none(),
  };
};

const failureText = (failure: BrainCallFailed | SubmitFailed): string => {
  if (failure._tag === "AttachmentsUnavailable") {
    return "The brain refused the attachments.";
  }

  return failure._tag === "BrainRequestFailed"
    ? Option.getOrElse(failure.detail, () => callFailureText(failure))
    : callFailureText(failure);
};

export const FocusDraft = Mount.make(
  "FocusQueuedDraft",
  { args: { key: Schema.String } },
  (node: HTMLTextAreaElement, _args, changes) =>
    Stream.runForEach(changes, () =>
      Effect.sync(() => {
        node.focus();
        node.setSelectionRange(node.value.length, node.value.length);
      })
    ).pipe(Effect.as(Component.noop))
);

const QueuePanelDef = Html.component({
  name: "QueuePanel",
  props: QueuePanelProps,
  model: QueuePanelModel,
  message: QueuePanelMessage,
  events: QueuePanelEvents,
});

const answered = Command.match({
  onSuccess: () => QueuePanelMessage.Changed(),
  onFailure: (failure: BrainCallFailed | SubmitFailed) =>
    QueuePanelMessage.Refused({ reason: failureText(failure) }),
});

const changeCommand = (
  props: QueuePanelProps,
  submissionId: number,
  change: QueueItemChange
) =>
  ChangeQueuedMessage.make({
    brainId: props.brainId,
    threadId: props.threadId,
    submissionId,
    change,
  }).pipe(answered);

const resumeCommand = (props: QueuePanelProps, requestId: string) =>
  SubmitTurn.make({
    brainId: props.brainId,
    threadId: props.threadId,
    text: "",
    requestId: RequestId.make(requestId),
    continue: true,
  }).pipe(answered);

const clearCommand = (props: QueuePanelProps) =>
  ClearQueue.make({ brainId: props.brainId, threadId: props.threadId }).pipe(
    answered
  );

const mintCommand = MintId.make({ prefix: "msg" }).pipe(
  Command.map((requestId) => QueuePanelMessage.MintedResume({ requestId }))
);

type QueueCommand =
  | ReturnType<typeof changeCommand>
  | ReturnType<typeof resumeCommand>
  | ReturnType<typeof clearCommand>
  | typeof mintCommand;

interface Plan {
  readonly model: QueuePanelModel;
  readonly commands: ReadonlyArray<QueueCommand>;
}

const unchanged = (model: QueuePanelModel): Plan => ({ model, commands: [] });

const GONE_TEXT =
  "This message has already left the queue, so nothing changed.";

const changePlan = (
  props: QueuePanelProps,
  model: QueuePanelModel,
  key: string,
  action: QueueAction,
  change: (rows: ReadonlyArray<QueuePanelRow>) => Option.Option<QueueItemChange>
): Plan => {
  if (Option.isSome(model.busy)) {
    return unchanged(model);
  }

  const listed = listedOf(props.rows, key);
  const made = change(props.rows);

  if (Option.isNone(listed) || Option.isNone(made)) {
    return unchanged({ ...model, refusal: Option.some(GONE_TEXT) });
  }

  return {
    model: {
      ...model,
      busy: Option.some({ key, action }),
      refusal: Option.none(),
    },
    commands: [changeCommand(props, listed.value.submissionId, made.value)],
  };
};

const resumePlan = (model: QueuePanelModel): Plan =>
  Option.isSome(model.busy)
    ? unchanged(model)
    : {
        model: {
          ...model,
          busy: Option.some({ key: PANEL_KEY, action: "resume" }),
          refusal: Option.none(),
        },
        commands: [mintCommand],
      };

const steerPlan = (
  props: QueuePanelProps,
  model: QueuePanelModel,
  key: string
): Plan =>
  changePlan(props, model, key, "steer", () =>
    Option.some({ action: "steer" })
  );

const sendOldestPlan = (
  props: QueuePanelProps,
  model: QueuePanelModel
): Plan => {
  if (props.held) {
    return resumePlan(model);
  }

  return Option.match(oldestFollowUp(props.rows), {
    onNone: () => unchanged(model),
    onSome: (row) => steerPlan(props, model, row.key),
  });
};

const handleClickedMove = QueuePanelDef.update(
  "ClickedMove",
  ($, { key, beforeKey }) => {
    const plan = changePlan($.props, $.model, key, "move", (rows) =>
      Option.match(beforeKey, {
        onNone: () =>
          Option.some<QueueItemChange>({
            action: "move",
            before: Option.none(),
          }),
        onSome: (target) =>
          Option.map(listedOf(rows, target), (found): QueueItemChange => ({
            action: "move",
            before: Option.some(found.submissionId),
          })),
      })
    );

    return $.set(plan.model).run(...plan.commands);
  }
);

const handleSubmittedEdit = QueuePanelDef.update("SubmittedEdit", ($) => {
  if (Option.isNone($.model.editing)) {
    return $.model;
  }

  const { key, draft } = $.model.editing.value;
  const plan = changePlan($.props, $.model, key, "edit", () =>
    Option.some({ action: "edit", text: draft })
  );

  return $.set(plan.model).run(...plan.commands);
});

const withdrew = (rows: ReadonlyArray<QueuePanelRow>) =>
  QueuePanelEvents.Withdrew({
    requestIds: rows.flatMap((row) => Option.toArray(row.requestId)),
  });

const handleChanged = QueuePanelDef.update("Changed", ($) =>
  $.evolve({
    busy: Option.none(),
    editing: Option.exists($.model.busy, (busy) => busy.action === "edit")
      ? Option.none()
      : $.model.editing,
  })
);

const queueKeyMessage =
  (props: QueuePanelProps, model: QueuePanelModel) =>
  (payload: ThreadKeyPayload): QueuePanelMessage | undefined => {
    if (
      props.keys === "off" ||
      Option.isSome(model.editing) ||
      (!props.held && Option.isNone(oldestFollowUp(props.rows)))
    ) {
      return undefined;
    }

    const scoped =
      props.keys === "overlay" ? { ...payload, modal: false } : payload;

    return Option.isSome(pressedKey("queue", scoped))
      ? QueuePanelMessage.PressedSendOldest()
      : undefined;
  };

type H = Html.H<QueuePanelMessage>;

const isBusy = (model: QueuePanelModel, key: string, action: QueueAction) =>
  Option.exists(
    model.busy,
    (busy) => busy.key === key && busy.action === action
  );

const rowButton = (
  h: H,
  model: QueuePanelModel,
  row: QueuePanelRow,
  action: QueueAction,
  label: string,
  icon: IconName,
  message: QueuePanelMessage
) =>
  IconButton(
    h,
    {
      ...buttonDefaults<QueuePanelMessage>(),
      variant: "ghost",
      size: "small",
      isBusy: isBusy(model, row.key, action),
      isDisabled: Option.isSome(model.busy),
      onPress: Option.some(message),
    },
    label,
    Icon(h, icon, "small")
  ).attr("data-action", action);

const sendNowButton = (h: H, model: QueuePanelModel, row: QueuePanelRow) =>
  Button(
    h,
    {
      ...buttonDefaults<QueuePanelMessage>(),
      variant: "ghost",
      size: "small",
      label: Option.some("Send now"),
      isBusy: isBusy(model, row.key, "steer"),
      isDisabled: Option.isSome(model.busy),
      onPress: Option.some(QueuePanelMessage.ClickedSendNow({ key: row.key })),
    },
    [
      Icon(h, "CornerDownLeft", "small"),
      h.span.class("max-sm:hidden").children("Send now"),
    ]
  ).attrs({ "data-action": "steer", title: "Send into the current turn" });

const rowActions = (
  h: H,
  model: QueuePanelModel,
  props: QueuePanelProps,
  row: QueuePanelRow
) => {
  if (row.pending || Option.isNone(row.submissionId)) {
    return null;
  }

  const moves =
    row.from === "user" ? moveTargetsOf(props.rows, row.key) : NO_MOVES;

  return h.span
    .attr("data-slot", "queued-actions")
    .class("flex shrink-0 items-center")
    .children(
      !props.held && !row.steer && sendNowButton(h, model, row),
      Option.match(moves.up, {
        onNone: () => null,
        onSome: (beforeKey) =>
          rowButton(
            h,
            model,
            row,
            "move",
            "Move up",
            "ChevronUp",
            QueuePanelMessage.ClickedMove({ key: row.key, beforeKey })
          ),
      }),
      Option.match(moves.down, {
        onNone: () => null,
        onSome: (beforeKey) =>
          rowButton(
            h,
            model,
            row,
            "move",
            "Move down",
            "ChevronDown",
            QueuePanelMessage.ClickedMove({ key: row.key, beforeKey })
          ),
      }),
      row.from === "user" &&
        rowButton(
          h,
          model,
          row,
          "edit",
          "Edit",
          "Pencil",
          QueuePanelMessage.ClickedEdit({ key: row.key })
        ),
      rowButton(
        h,
        model,
        row,
        "remove",
        "Remove from queue",
        "X",
        QueuePanelMessage.ClickedRemove({ key: row.key })
      )
    );
};

const attachmentCount = (h: H, row: QueuePanelRow) =>
  row.attachments.length > 0 &&
  h.span
    .attrs({
      "data-slot": "queued-attachments",
      "aria-label": `${String(row.attachments.length)} attached`,
    })
    .class("inline-flex shrink-0 items-center gap-0.5 text-ink-3", TYPE.micro)
    .children(Icon(h, "Paperclip", "small"), String(row.attachments.length));

const editView = (
  h: H,
  model: QueuePanelModel,
  row: QueuePanelRow,
  draft: string
) =>
  h.li
    .key(row.key)
    .attrs({
      "data-slot": "queued-row",
      "data-from": row.from,
      "data-pending": "false",
      "data-editing": "true",
    })
    .class("px-(--space-3) py-(--space-1-5)", TYPE.small)
    .children(
      h.form
        .attrs({
          "aria-label": "Edit queued message",
          "data-slot": "queued-edit",
        })
        .class("flex flex-col gap-(--space-1-5)")
        .on("submit", QueuePanelMessage.SubmittedEdit(), {
          preventDefault: true,
        })
        .onMount(
          Dismissal.TrackDismissal({ reasons: ["escape-key"] }).pipe(
            Mount.map(() => QueuePanelMessage.CancelledEdit())
          )
        )
        .children(
          h.textarea
            .attrs({
              "aria-label": "Queued message",
              "data-slot": "queued-draft",
              rows: String(Math.min(6, Math.max(2, draft.split("\n").length))),
            })
            .class(
              classNames(
                "w-full resize-none rounded-(--radius-small) border border-stroke-2 bg-surface px-2 py-1 text-ink-1",
                FOCUS_RING
              ),
              TYPE.small,
              TOUCH_INPUT_TEXT
            )
            .value(draft)
            .onMount(FocusDraft({ key: row.key }))
            .on("input", ({ value }) =>
              QueuePanelMessage.ChangedDraft({ text: value })
            )
            .on(
              "keydown",
              (key) =>
                key.key === "Enter" && !key.shift && !key.composing
                  ? QueuePanelMessage.SubmittedEdit()
                  : undefined,
              { preventDefault: true }
            ),
          h.div
            .class("flex items-center justify-end gap-(--space-1-5)")
            .children(
              Button(
                h,
                {
                  ...buttonDefaults<QueuePanelMessage>(),
                  variant: "ghost",
                  size: "small",
                  onPress: Option.some(QueuePanelMessage.CancelledEdit()),
                },
                ["Cancel"]
              ),
              Button(
                h,
                {
                  ...buttonDefaults<QueuePanelMessage>(),
                  variant: "primary",
                  size: "small",
                  isBusy: isBusy(model, row.key, "edit"),
                  element: Option.some(h.button.attr("type", "submit")),
                },
                ["Save"]
              )
            )
        )
    );

const rowView = (
  h: H,
  model: QueuePanelModel,
  props: QueuePanelProps,
  row: QueuePanelRow
) =>
  h.li
    .key(row.key)
    .attrs({
      "data-slot": "queued-row",
      "data-from": row.from,
      "data-pending": row.pending ? "true" : "false",
    })
    .class(
      "flex min-w-0 flex-wrap items-center gap-x-(--space-2) py-(--space-0-5) ps-(--space-3) pe-(--space-1)",
      TYPE.small
    )
    .children(
      h.span
        .class(
          "flex min-w-0 flex-1 items-center gap-(--space-2) max-sm:basis-full max-sm:py-(--space-1)"
        )
        .children(
          Icon(h, row.steer ? "CornerDownLeft" : "Clock", "small"),
          Option.match(FROM_WORD[row.from], {
            onNone: () => null,
            onSome: (word) =>
              h.span
                .attr("data-slot", "queued-from")
                .class(
                  "shrink-0 rounded-(--radius-small) bg-select-1 px-1.5 text-ink-2",
                  TYPE.micro
                )
                .children(word),
          }),
          h.span
            .attr("data-slot", "queued-text")
            .class(
              "min-w-0 flex-1 truncate text-ink-1",
              row.pending && "opacity-60"
            )
            .children(row.text)
        ),
      attachmentCount(h, row),
      h.span
        .attrs({ "data-slot": "queued-label", role: "status" })
        .class("shrink-0 text-ink-3 max-sm:ms-auto", TYPE.micro)
        .children(row.label),
      rowActions(h, model, props, row)
    );

const heldActions = (h: H, model: QueuePanelModel) =>
  h.span
    .attr("data-slot", "queue-held-actions")
    .class("ms-auto flex shrink-0 items-center gap-(--space-1)")
    .children(
      Button(
        h,
        {
          ...buttonDefaults<QueuePanelMessage>(),
          variant: "ghost",
          size: "small",
          isBusy: isBusy(model, PANEL_KEY, "clear"),
          isDisabled: Option.isSome(model.busy),
          onPress: Option.some(QueuePanelMessage.ClickedRemoveAll()),
        },
        ["Remove all"]
      ),
      Button(
        h,
        {
          ...buttonDefaults<QueuePanelMessage>(),
          size: "small",
          isBusy: isBusy(model, PANEL_KEY, "resume"),
          isDisabled: Option.isSome(model.busy),
          onPress: Option.some(QueuePanelMessage.ClickedResume()),
        },
        [Icon(h, "Play", "small"), "Resume"]
      )
    );

export const QueuePanelNoDeps = QueuePanelDef.make({
  init: () => ({
    editing: Option.none(),
    busy: Option.none(),
    refusal: Option.none(),
  }),
  update: {
    ClickedSendNow: ($, { key }) => {
      const plan = steerPlan($.props, $.model, key);

      return $.set(plan.model).run(...plan.commands);
    },
    ClickedRemove: ($, { key }) => {
      const plan = changePlan($.props, $.model, key, "remove", () =>
        Option.some({ action: "remove" })
      );
      const next = $.set(plan.model).run(...plan.commands);

      return plan.commands.length === 0
        ? next
        : next.emit(
            withdrew(
              $.props.rows.filter((row) => row.key === key && !row.pending)
            )
          );
    },
    ClickedMove: handleClickedMove,
    ClickedEdit: ($, { key }) =>
      Option.match(listedOf($.props.rows, key), {
        onNone: () => $.model,
        onSome: ({ row }) =>
          $.evolve({
            editing: Option.some({ key, draft: row.text }),
            refusal: Option.none(),
          }),
      }),
    ChangedDraft: ($, { text }) =>
      $.evolve({
        editing: Option.map($.model.editing, (editing) => ({
          ...editing,
          draft: text,
        })),
      }),
    SubmittedEdit: handleSubmittedEdit,
    CancelledEdit: ($) =>
      $.evolve({ editing: Option.none(), refusal: Option.none() }),
    EditLeftQueue: ($) =>
      $.evolve({ editing: Option.none(), refusal: Option.some(GONE_TEXT) }),
    ClickedResume: ($) => {
      const plan = resumePlan($.model);

      return $.set(plan.model).run(...plan.commands);
    },
    MintedResume: ($, { requestId }) =>
      $.run(resumeCommand($.props, requestId)),
    ClickedRemoveAll: ($) =>
      Option.isSome($.model.busy)
        ? $.model
        : $.evolve({
            busy: Option.some({ key: PANEL_KEY, action: "clear" }),
            refusal: Option.none(),
          })
            .run(clearCommand($.props))
            .emit(withdrew(listedRows($.props.rows).map(({ row }) => row))),
    PressedSendOldest: ($) => {
      const plan = sendOldestPlan($.props, $.model);

      return $.set(plan.model).run(...plan.commands);
    },
    Changed: handleChanged,
    Refused: ($, { reason }) =>
      $.evolve({ busy: Option.none(), refusal: Option.some(reason) }),
  },
  subscriptions: ($) => [
    HtmlSubscription.onDocument("keydown", queueKeyMessage($.props, $.model), {
      preventDefault: true,
    }),
    ...Option.toArray(
      Option.filter($.model.editing, ({ key }) =>
        Option.isNone(listedOf($.props.rows, key))
      )
    ).map(({ key }) =>
      Subscription.make("edit-left-queue", key, () =>
        Stream.make(QueuePanelMessage.EditLeftQueue())
      )
    ),
  ],
  view: (h, model) => {
    const { held, phase, rows } = h.props;

    if (rows.length === 0) {
      return h.div.class("contents");
    }

    const editing = Option.getOrNull(model.editing);

    return h.section
      .attrs({
        "data-slot": "queue-panel",
        "data-held": held ? "true" : "false",
        "aria-label": held ? HELD_HEADING[phase] : "Queued messages",
      })
      .class("mx-auto w-full max-w-(--chat-content-max-width) px-(--space-5)")
      .children(
        h.div
          .class(
            "mx-(--space-3) overflow-hidden rounded-t-(--radius-large) border border-b-0 border-stroke-1 bg-surface-sunken"
          )
          .children(
            h.div
              .class(
                "flex min-h-8 items-center gap-(--space-2) ps-(--space-3) pe-(--space-1) pt-(--space-1) text-ink-2",
                TYPE.micro
              )
              .children(
                h.span
                  .attr("data-slot", "queue-heading")
                  .class(
                    "inline-flex shrink-0 items-baseline gap-(--space-1-5) whitespace-nowrap"
                  )
                  .children(
                    h.span
                      .class(WEIGHT_MEDIUM, held && "text-tone-waiting")
                      .children(held ? HELD_HEADING[phase] : "Queued"),
                    h.span
                      .class("tabular-nums text-ink-3")
                      .children(String(rows.length))
                  ),
                held &&
                  h.span
                    .class("min-w-0 truncate text-ink-3 max-sm:hidden")
                    .children("Your next message sends these first."),
                held && heldActions(h, model)
              ),
            h.ol
              .attr("data-slot", "queue-list")
              .class(
                "flex max-h-[min(10rem,25dvh)] flex-col overflow-y-auto overscroll-contain py-(--space-1)"
              )
              .children(
                rows.map((row) =>
                  editing !== null && editing.key === row.key && !row.pending
                    ? editView(h, model, row, editing.draft)
                    : rowView(h, model, h.props, row)
                )
              ),
            Option.match(model.refusal, {
              onNone: () => null,
              onSome: (reason) =>
                h.p
                  .attrs({ role: "alert", "data-slot": "queue-error" })
                  .class(
                    "px-(--space-3) pb-(--space-1-5) text-tone-failed",
                    TYPE.small
                  )
                  .children(reason),
            })
          )
      );
  },
});
