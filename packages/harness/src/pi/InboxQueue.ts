import type { JsonValue } from "@earendil-works/chord/json";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import type {
  ConversationId,
  EntryDraft,
  InboxItem,
  InputEntry,
  JsonObject,
  SubmissionId,
  Tx,
} from "@earendil-works/pi-durable";
import { Option, Predicate, Schema } from "effect";

import {
  NOTE_ENTRY_KIND,
  USER_ENTRY_KIND,
} from "../transcript/TranscriptProjection.ts";
import {
  isQueuedInput,
  queuedFromOf,
  queuedRequestIdOf,
} from "../transcript/TranscriptQueue.ts";
import type { QueuedInput } from "../transcript/TranscriptQueue.ts";

export const STOPPED_BEFORE_WAKE_TEXT =
  "This thread was stopped before the note reached it, so the note did not wake it.";

export const WITHDRAWN_WAKE_TEXT =
  "The wake this note came with was withdrawn from the queue, so the note did not wake this thread.";

export type QueueItemGone = "already_placed" | "settled" | "not_found";

export type WithdrawOutcome = "aborted" | QueueItemGone;

export type PromoteOutcome = "promoted" | "idle" | QueueItemGone;

export type EditOutcome = "edited" | "not_user" | "empty" | QueueItemGone;

export type MoveOutcome =
  | "moved"
  | "unchanged"
  | "target_not_queued"
  | "brain_in_tail"
  | QueueItemGone;

export type WakeReplacement = "replaced" | QueueItemGone;

export interface HeldInput {
  readonly requestId: string;
  readonly content: QueuedInput["content"];
  readonly entry: Option.Option<InputEntry>;
}

export interface NoteEntry {
  readonly data: JsonValue;
  readonly text: string;
  readonly now: number;
}

export interface NoteWrite extends NoteEntry {
  readonly requestId: string;
}

export interface QueuedEdit {
  readonly content: string;
  readonly typed: string;
}

export interface StoppedQueue {
  readonly kept: number;
  readonly withdrawn: number;
  readonly notes: number;
}

const WITHDRAWN = { status: "unanswered", reason: "aborted" } as const;

const MOVED = { status: "unanswered", reason: "moved" } as const;

const StoredNoteWrite = Schema.Struct({
  kind: Schema.Literal(NOTE_ENTRY_KIND),
  model: Schema.Tuple([
    Schema.Struct({
      role: Schema.Literal("user"),
      content: Schema.String,
      timestamp: Schema.Finite,
    }),
  ]),
});

const decodeStoredNoteWrite = Schema.decodeUnknownOption(StoredNoteWrite);

const hasQueuedReset = (items: ReadonlyArray<InboxItem>): boolean =>
  items.some((item) => item.mode === "write" && item.entry.head === "self");

const passiveWriteOf = (entry: JsonObject): Option.Option<NoteEntry> =>
  Predicate.hasProperty(entry, "head") || Predicate.hasProperty(entry, "edits")
    ? Option.none()
    : Option.map(decodeStoredNoteWrite(entry), (stored) => ({
        data: entry.data ?? null,
        text: stored.model[0].content,
        now: stored.model[0].timestamp,
      }));

const noteEntryDraft = (write: NoteEntry): EntryDraft => ({
  kind: NOTE_ENTRY_KIND,
  data: write.data,
  model: [{ role: "user", content: write.text, timestamp: write.now }],
});

const noteEntryJson = (write: NoteEntry): JsonObject => ({
  kind: NOTE_ENTRY_KIND,
  data: write.data,
  model: [{ role: "user", content: write.text, timestamp: write.now }],
});

const goneOutcome = async (
  tx: Tx,
  conversationId: ConversationId,
  id: SubmissionId
): Promise<QueueItemGone> => {
  const record = await tx.submission(id);

  if (record?.conversationId !== conversationId || record.type !== "input") {
    return "not_found";
  }

  return record.status === "placed" ? "already_placed" : "settled";
};

const removeItem = (items: Array<InboxItem>, id: SubmissionId): void => {
  const index = items.findIndex((item) => item.id === id);

  if (index !== -1) {
    items.splice(index, 1);
  }
};

const queuedInputOf = (
  items: ReadonlyArray<InboxItem>,
  id: SubmissionId
): Option.Option<QueuedInput> =>
  Option.fromUndefinedOr(
    items.filter(isQueuedInput).find((item) => item.id === id)
  );

export const holdsQueue = async (
  tx: Tx,
  conversationId: ConversationId
): Promise<boolean> => {
  const live = await tx.doc(LiveDoc, conversationId);

  if (live.run !== undefined) {
    return false;
  }

  const inbox = await tx.doc(InboxDoc, conversationId);

  return inbox.items.some(isQueuedInput);
};

export const queueBehindHold = async (
  tx: Tx,
  conversationId: ConversationId,
  input: HeldInput
): Promise<SubmissionId> => {
  const record = await tx.createSubmission({
    conversationId,
    requestId: input.requestId,
    type: "input",
    status: "queued",
  });
  const inbox = await tx.doc(InboxDoc, conversationId);

  inbox.items.push({
    id: record.id,
    mode: "followUp",
    content: input.content,
    ...Option.match(input.entry, {
      onNone: () => ({}),
      onSome: (entry) => ({ entry }),
    }),
    onAbort: "keep",
  });

  return record.id;
};

export const placeNoteWrite = async (
  tx: Tx,
  conversationId: ConversationId,
  write: NoteWrite
): Promise<SubmissionId> => {
  const live = await tx.doc(LiveDoc, conversationId);
  const inbox = await tx.doc(InboxDoc, conversationId);

  if (live.run !== undefined || hasQueuedReset(inbox.items)) {
    const record = await tx.createSubmission({
      conversationId,
      requestId: write.requestId,
      type: "write",
      status: "queued",
    });

    inbox.items.push({
      id: record.id,
      mode: "write",
      entry: noteEntryJson(write),
    });

    return record.id;
  }

  const entry = await tx.appendEntry(conversationId, noteEntryDraft(write));
  const record = await tx.createSubmission({
    conversationId,
    requestId: write.requestId,
    type: "write",
    status: "done",
    entry: entry.id,
  });

  return record.id;
};

export const replaceQueuedWake = async (
  tx: Tx,
  conversationId: ConversationId,
  wakeId: SubmissionId,
  write: NoteWrite
): Promise<WakeReplacement> => {
  const record = await tx.submission(wakeId);

  if (record?.conversationId !== conversationId) {
    return "not_found";
  }

  if (record.status !== "queued") {
    return record.status === "placed" ? "already_placed" : "settled";
  }

  const inbox = await tx.doc(InboxDoc, conversationId);

  tx.settleSubmission(wakeId, WITHDRAWN);
  removeItem(inbox.items, wakeId);
  await placeNoteWrite(tx, conversationId, write);

  return "replaced";
};

const inOrder = async <A>(
  items: ReadonlyArray<A>,
  step: (item: A) => Promise<void>
): Promise<void> => {
  const [first, ...rest] = items;

  if (first === undefined) {
    return;
  }

  await step(first);
  await inOrder(rest, step);
};

const queueAsRider = async (
  tx: Tx,
  conversationId: ConversationId,
  wake: QueuedInput,
  now: number
): Promise<void> => {
  if (
    wake.entry?.kind !== NOTE_ENTRY_KIND ||
    !Predicate.isString(wake.content)
  ) {
    return;
  }

  const record = await tx.createSubmission({
    conversationId,
    requestId: `rides:${String(wake.id)}`,
    type: "write",
    status: "queued",
  });
  const inbox = await tx.doc(InboxDoc, conversationId);

  tx.settleSubmission(wake.id, MOVED);
  removeItem(inbox.items, wake.id);
  inbox.items.push({
    id: record.id,
    mode: "write",
    entry: noteEntryJson({
      data: wake.entry.data ?? null,
      text: wake.content,
      now,
    }),
  });
};

export const queueAsRiders = async (
  tx: Tx,
  conversationId: ConversationId,
  wakes: ReadonlyArray<QueuedInput>,
  now: number
): Promise<void> => {
  await inOrder(wakes, async (wake) => {
    await queueAsRider(tx, conversationId, wake, now);
  });
};

const wakeNoteOf = (
  item: QueuedInput,
  sentence: string,
  now: number
): Option.Option<NoteEntry> =>
  item.entry?.kind === NOTE_ENTRY_KIND && Predicate.isString(item.content)
    ? Option.some({
        data: item.entry.data ?? null,
        text: `${item.content}\n\n${sentence}`,
        now,
      })
    : Option.none();

export const withdrawQueuedInput = async (
  tx: Tx,
  conversationId: ConversationId,
  id: SubmissionId,
  now: number
): Promise<WithdrawOutcome> => {
  const inbox = await tx.doc(InboxDoc, conversationId);
  const found = queuedInputOf(inbox.items, id);

  if (Option.isNone(found)) {
    return await goneOutcome(tx, conversationId, id);
  }

  const landed = wakeNoteOf(found.value, WITHDRAWN_WAKE_TEXT, now);

  tx.settleSubmission(id, WITHDRAWN);
  removeItem(inbox.items, id);

  if (Option.isSome(landed)) {
    await placeNoteWrite(tx, conversationId, {
      ...landed.value,
      requestId: `withdrawn:${String(id)}`,
    });
  }

  return "aborted";
};

type StopStep =
  | {
      readonly _tag: "PlaceNote";
      readonly id: SubmissionId;
      readonly note: NoteEntry;
    }
  | {
      readonly _tag: "LandWake";
      readonly id: SubmissionId;
      readonly note: NoteEntry;
    }
  | { readonly _tag: "Keep"; readonly id: SubmissionId }
  | { readonly _tag: "Withdraw"; readonly id: SubmissionId }
  | { readonly _tag: "Leave"; readonly id: SubmissionId };

const stopStepOf = (
  item: InboxItem,
  placesNotes: boolean,
  keepQueue: boolean,
  now: number
): StopStep => {
  if (item.mode === "write") {
    return Option.match(
      placesNotes ? passiveWriteOf(item.entry) : Option.none(),
      {
        onNone: (): StopStep => ({ _tag: "Leave", id: item.id }),
        onSome: (note): StopStep => ({ _tag: "PlaceNote", id: item.id, note }),
      }
    );
  }

  return Option.match(
    placesNotes
      ? wakeNoteOf(item, STOPPED_BEFORE_WAKE_TEXT, now)
      : Option.none(),
    {
      onNone: (): StopStep =>
        keepQueue
          ? { _tag: "Keep", id: item.id }
          : { _tag: "Withdraw", id: item.id },
      onSome: (note): StopStep => ({ _tag: "LandWake", id: item.id, note }),
    }
  );
};

const applyStopStep = async (
  tx: Tx,
  conversationId: ConversationId,
  step: StopStep
): Promise<void> => {
  if (step._tag === "PlaceNote") {
    const entry = await tx.appendEntry(
      conversationId,
      noteEntryDraft(step.note)
    );

    tx.placeSubmission(step.id, entry.id);

    return;
  }

  if (step._tag === "LandWake") {
    tx.settleSubmission(step.id, WITHDRAWN);
    await tx.appendEntry(conversationId, noteEntryDraft(step.note));

    return;
  }

  if (step._tag === "Withdraw") {
    tx.settleSubmission(step.id, WITHDRAWN);
  }
};

const countOf = (
  steps: ReadonlyArray<StopStep>,
  tags: ReadonlyArray<StopStep["_tag"]>
): number => steps.filter((step) => tags.includes(step._tag)).length;

export const settleStoppedQueue = async (
  tx: Tx,
  conversationId: ConversationId,
  keepQueue: boolean,
  now: number
): Promise<StoppedQueue> => {
  const live = await tx.doc(LiveDoc, conversationId);
  const inbox = await tx.doc(InboxDoc, conversationId);
  const placesNotes = live.run === undefined && !hasQueuedReset(inbox.items);
  const steps = inbox.items.map((item) =>
    stopStepOf(item, placesNotes, keepQueue, now)
  );

  await inOrder(steps, async (step) => {
    await applyStopStep(tx, conversationId, step);
  });

  for (const step of steps) {
    if (step._tag !== "Keep" && step._tag !== "Leave") {
      removeItem(inbox.items, step.id);
    }
  }

  return {
    kept: countOf(steps, ["Keep"]),
    withdrawn: countOf(steps, ["Withdraw"]),
    notes: countOf(steps, ["PlaceNote", "LandWake"]),
  };
};

export const promoteQueuedInput = async (
  tx: Tx,
  conversationId: ConversationId,
  id: SubmissionId
): Promise<PromoteOutcome> => {
  const live = await tx.doc(LiveDoc, conversationId);
  const inbox = await tx.doc(InboxDoc, conversationId);
  const found = queuedInputOf(inbox.items, id);

  if (Option.isNone(found)) {
    return await goneOutcome(tx, conversationId, id);
  }

  if (live.run === undefined) {
    return "idle";
  }

  const item = found.value;
  const data = item.entry?.data;

  item.mode = "steer";

  if (item.entry?.kind === USER_ENTRY_KIND && Predicate.isObject(data)) {
    data.steered = true;
  }

  return "promoted";
};

const blocksWithText = (
  blocks: Exclude<QueuedInput["content"], string>,
  text: string
): void => {
  const at = blocks.findIndex(
    (block) => Predicate.isObject(block) && block.type === "text"
  );

  if (at === -1) {
    if (text.length > 0) {
      blocks.unshift({ type: "text", text });
    }

    return;
  }

  if (text.length === 0) {
    blocks.splice(at, 1);

    return;
  }

  const block = blocks[at];

  if (block !== undefined && block.type === "text") {
    block.text = text;
  }
};

export const editQueuedInput = async (
  tx: Tx,
  conversationId: ConversationId,
  id: SubmissionId,
  edit: QueuedEdit
): Promise<EditOutcome> => {
  const inbox = await tx.doc(InboxDoc, conversationId);
  const found = queuedInputOf(inbox.items, id);

  if (Option.isNone(found)) {
    return await goneOutcome(tx, conversationId, id);
  }

  const item = found.value;
  const data = item.entry?.data;

  if (item.entry?.kind !== USER_ENTRY_KIND || !Predicate.isObject(data)) {
    return "not_user";
  }

  const attached = !Predicate.isString(item.content);

  if (edit.content.length === 0 && !attached) {
    return "empty";
  }

  if (Predicate.isString(item.content)) {
    item.content = edit.content;
  } else {
    blocksWithText(item.content, edit.content);
  }

  if (attached || edit.content !== edit.typed) {
    data.typed = edit.typed;
  } else {
    delete data.typed;
  }

  return "edited";
};

const reordered = (
  order: ReadonlyArray<SubmissionId>,
  id: SubmissionId,
  before: Option.Option<SubmissionId>
): ReadonlyArray<SubmissionId> => {
  const rest = order.filter((queued) => queued !== id);

  return Option.match(before, {
    onNone: () => [...rest, id],
    onSome: (target) => {
      const at = rest.indexOf(target);

      return [...rest.slice(0, at), id, ...rest.slice(at)];
    },
  });
};

const movedRequestId = async (tx: Tx, item: QueuedInput): Promise<string> => {
  const record = await tx.submission(item.id);
  const base = Option.getOrElse(
    Option.orElse(queuedRequestIdOf(item), () =>
      Option.fromUndefinedOr(record?.requestId)
    ),
    () => "queued"
  );

  return `${base}:moved:${String(item.id)}`;
};

export const moveQueuedInput = async (
  tx: Tx,
  conversationId: ConversationId,
  id: SubmissionId,
  before: Option.Option<SubmissionId>
): Promise<MoveOutcome> => {
  const inbox = await tx.doc(InboxDoc, conversationId);
  const inputs = inbox.items.filter(isQueuedInput);
  const order = inputs.map((item) => item.id);

  if (!order.includes(id)) {
    return await goneOutcome(tx, conversationId, id);
  }

  if (Option.exists(before, (target) => !order.includes(target))) {
    return "target_not_queued";
  }

  const next = reordered(order, id, before);
  const from = next.findIndex((queued, index) => queued !== order[index]);

  if (from === -1) {
    return "unchanged";
  }

  const tail = next
    .slice(from)
    .flatMap((queued) => inputs.filter((item) => item.id === queued));

  if (tail.some((item) => queuedFromOf(item) !== "user")) {
    return "brain_in_tail";
  }

  const moves = await Promise.all(
    tail.map(async (item) => ({
      item,
      requestId: await movedRequestId(tx, item),
    }))
  );

  await inOrder(moves, async ({ item, requestId }) => {
    const record = await tx.createSubmission({
      conversationId,
      requestId,
      type: "input",
      status: "queued",
    });

    tx.settleSubmission(item.id, MOVED);
    inbox.items.push({
      id: record.id,
      mode: item.mode,
      content: item.content,
      ...(item.entry === undefined ? {} : { entry: item.entry }),
      ...(item.onAbort === undefined ? {} : { onAbort: item.onAbort }),
    });
  });

  for (const item of tail) {
    removeItem(inbox.items, item.id);
  }

  return "moved";
};
