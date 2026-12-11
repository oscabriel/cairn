import { AttachmentRef, NonNegativeInt } from "@cairn/domain/Types";
import type { JsonValue } from "@earendil-works/chord/json";
import type { InboxItem, SubmissionId } from "@earendil-works/pi-durable";
import { Option, Predicate, Schema } from "effect";

import { NOTE_ENTRY_KIND, USER_ENTRY_KIND } from "./TranscriptProjection.ts";

export const QueuedFrom = Schema.Literals(["user", "brain", "note"]);

export type QueuedFrom = typeof QueuedFrom.Type;

export const QueuedMode = Schema.Literals(["steer", "followUp"]);

export type QueuedMode = typeof QueuedMode.Type;

export const QueuedRow = Schema.Struct({
  submissionId: NonNegativeInt,
  requestId: Schema.OptionFromNullOr(Schema.String),
  mode: QueuedMode,
  from: QueuedFrom,
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
});

export type QueuedRow = typeof QueuedRow.Type;

export type QueuedInput = Exclude<InboxItem, { readonly mode: "write" }>;

const isSubmissionId = (value: number): value is SubmissionId =>
  Number.isSafeInteger(value) && value >= 0;

export const queuedSubmissionId = (id: number): Option.Option<SubmissionId> =>
  isSubmissionId(id) ? Option.some(id) : Option.none();

const UserEntryData = Schema.Struct({
  requestId: Schema.OptionFromOptionalKey(Schema.String),
  typed: Schema.OptionFromOptionalKey(Schema.String),
  attachments: Schema.OptionFromOptionalKey(Schema.Array(AttachmentRef)),
});

const decodeUserEntryData = Schema.decodeUnknownOption(UserEntryData);

export const isQueuedInput = (item: InboxItem): item is QueuedInput =>
  item.mode !== "write";

export const queuedFromOf = (item: QueuedInput): QueuedFrom => {
  if (item.entry?.kind === USER_ENTRY_KIND) {
    return "user";
  }

  return item.entry?.kind === NOTE_ENTRY_KIND ? "note" : "brain";
};

const blockText = (block: JsonValue): ReadonlyArray<string> =>
  Predicate.isObject(block) &&
  Predicate.hasProperty(block, "type") &&
  block.type === "text" &&
  Predicate.hasProperty(block, "text") &&
  Predicate.isString(block.text)
    ? [block.text]
    : [];

export const queuedContentText = (content: QueuedInput["content"]): string =>
  Predicate.isString(content)
    ? content
    : content.flatMap((block) => blockText(block)).join("\n");

const userDataOf = (item: QueuedInput) =>
  item.entry?.kind === USER_ENTRY_KIND
    ? decodeUserEntryData(item.entry.data ?? {})
    : Option.none();

export const queuedRequestIdOf = (item: QueuedInput): Option.Option<string> =>
  Option.flatMap(userDataOf(item), (data) => data.requestId);

export const queuedRowOf = (item: QueuedInput): QueuedRow => {
  const data = userDataOf(item);

  return {
    submissionId: item.id,
    requestId: Option.flatMap(data, (found) => found.requestId),
    mode: item.mode,
    from: queuedFromOf(item),
    text: Option.getOrElse(
      Option.flatMap(data, (found) => found.typed),
      () => queuedContentText(item.content)
    ),
    attachments: Option.getOrElse(
      Option.flatMap(data, (found) => found.attachments),
      () => []
    ),
  };
};

export const queuedRowsOf = (
  items: ReadonlyArray<InboxItem>
): ReadonlyArray<QueuedRow> => items.filter(isQueuedInput).map(queuedRowOf);
