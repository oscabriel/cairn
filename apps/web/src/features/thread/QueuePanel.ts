import type { AttachmentRef } from "@cairn/domain/Types";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { TYPE, WEIGHT_MEDIUM } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type {
  QueuedFrom,
  QueuedRow,
  QueueState,
} from "../../queries/TranscriptWire.ts";
import { outboxLabel, unsentOutbox } from "./TranscriptModel.ts";
import type { OutboxEntry, RunPhase } from "./TranscriptModel.ts";
import type { ParsedEntry } from "./TranscriptParse.ts";

export interface QueuePanelRow {
  readonly key: string;
  readonly submissionId: Option.Option<number>;
  readonly from: QueuedFrom;
  readonly steer: boolean;
  readonly text: string;
  readonly attachments: ReadonlyArray<AttachmentRef>;
  readonly label: string;
  readonly pending: boolean;
}

export interface QueuePanel {
  readonly held: boolean;
  readonly phase: RunPhase;
  readonly rows: ReadonlyArray<QueuePanelRow>;
}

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

export const transcriptOutbox = (
  outbox: ReadonlyArray<OutboxEntry>,
  queue: QueueState,
  phase: RunPhase
): ReadonlyArray<OutboxEntry> => {
  const listed = listedRequestIds(queue);

  return outbox.filter(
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
  submissionId: Option.none(),
  from: "user",
  steer: entry.steer,
  text: entry.text,
  attachments: entry.attachments,
  label: outboxLabel(entry, phase),
  pending: true,
});

export const queuePanelRows = (
  queue: QueueState,
  outbox: ReadonlyArray<OutboxEntry>,
  entries: ReadonlyArray<ParsedEntry>,
  phase: RunPhase
): ReadonlyArray<QueuePanelRow> => {
  const placed = placedRequestIds(entries);
  const listed = listedRequestIds(queue);

  return [
    ...queue.items
      .filter(
        (row) => !Option.exists(row.requestId, (known) => placed.has(known))
      )
      .map(brainRow),
    ...unsentOutbox(outbox, entries)
      .filter((entry) => !listed.has(entry.requestId) && queuesSends(phase))
      .map((entry) => pendingRow(entry, phase)),
  ];
};

const attachmentCount = <Msg>(h: Html.H<Msg>, row: QueuePanelRow) =>
  row.attachments.length > 0 &&
  h.span
    .attrs({
      "data-slot": "queued-attachments",
      "aria-label": `${String(row.attachments.length)} attached`,
    })
    .class("inline-flex shrink-0 items-center gap-0.5 text-ink-3", TYPE.micro)
    .children(Icon(h, "Paperclip", "small"), String(row.attachments.length));

const rowView = <Msg>(h: Html.H<Msg>, row: QueuePanelRow) =>
  h.li
    .key(row.key)
    .attrs({
      "data-slot": "queued-row",
      "data-from": row.from,
      "data-pending": row.pending ? "true" : "false",
    })
    .class(
      "flex min-w-0 items-center gap-(--space-2) px-(--space-3) py-(--space-1-5)",
      TYPE.small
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
        .children(row.text),
      attachmentCount(h, row),
      h.span
        .attrs({ "data-slot": "queued-label", role: "status" })
        .class("shrink-0 text-ink-3", TYPE.micro)
        .children(row.label)
    );

export const queuePanelView = <Msg>(
  h: Html.H<Msg>,
  { held, phase, rows }: QueuePanel
) =>
  rows.length > 0 &&
  h.section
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
              "flex items-baseline gap-(--space-2) px-(--space-3) pt-(--space-2) text-ink-2",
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
                  .class("min-w-0 truncate text-ink-3")
                  .children("Your next message sends these first.")
            ),
          h.ol
            .attr("data-slot", "queue-list")
            .class(
              "flex max-h-[min(10rem,25dvh)] flex-col overflow-y-auto overscroll-contain py-(--space-1)"
            )
            .children(rows.map((row) => rowView(h, row)))
        )
    );
