import type { JsonValue } from "@earendil-works/chord/json";
import type {
  ConversationId,
  EntryDraft,
  EntryId,
  InboxState,
  JsonObject,
  SubmissionRecord,
  Tx,
} from "@earendil-works/pi-durable";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { Predicate } from "effect";

const isEntryDraft = (entry: JsonObject): entry is JsonObject & EntryDraft =>
  Predicate.isString(entry.kind);

export const placeQueuedWrites = async (
  tx: Tx,
  conversationId: ConversationId,
  inbox: InboxState,
  head: EntryId | undefined
): Promise<void> => {
  let active = head;
  const placed: Array<number> = [];

  for (const [index, item] of inbox.items.entries()) {
    if (item.mode !== "write" || !isEntryDraft(item.entry)) {
      continue;
    }

    placed.push(index);

    const draft = item.entry;
    const target = draft.head;

    if (Predicate.isNumber(target) && active !== undefined && target < active) {
      tx.settleSubmission(item.id, { status: "unanswered", reason: "stale" });
      continue;
    }

    // oxlint-disable-next-line no-await-in-loop
    const entry = await tx.appendEntry(conversationId, draft);

    if (target !== undefined) {
      active = target === "self" ? entry.id : target;
    }

    tx.placeSubmission(item.id, entry.id);
  }

  for (const index of placed.toReversed()) {
    inbox.items.splice(index, 1);
  }
};

export interface NoteDraft {
  readonly kind: string;
  readonly data: JsonValue;
  readonly text: string;
  readonly at: number;
}

export const noteEntry = (note: NoteDraft) => ({
  kind: note.kind,
  data: note.data,
  model: [
    {
      role: "user" as const,
      content: [{ type: "text" as const, text: note.text }],
      timestamp: note.at,
    },
  ],
});

export type NoteEntry = ReturnType<typeof noteEntry>;

export interface DisplayEntry {
  [key: string]: JsonValue;
  kind: string;
  data: JsonValue;
}

export const hasQueuedReset = (inbox: InboxState): boolean =>
  inbox.items.some(
    (item) => item.mode === "write" && item.entry.head === "self"
  );

export interface NoteReads {
  readonly existing: SubmissionRecord | undefined;
  readonly head: EntryId | undefined;
}

export const readNote = async (
  tx: Tx,
  conversationId: ConversationId,
  requestId: string
): Promise<NoteReads> => {
  const existing = await tx.submissionByRequest(conversationId, requestId);
  const marker = await tx.latestHeadMarker(conversationId);

  return { existing, head: marker?.head };
};

export const applyNote = async (
  tx: Tx,
  conversationId: ConversationId,
  requestId: string,
  reads: NoteReads,
  draft: NoteEntry | DisplayEntry
): Promise<void> => {
  if (reads.existing !== undefined) {
    return;
  }

  const live = await tx.doc(LiveDoc, conversationId);
  const inbox = await tx.doc(InboxDoc, conversationId);

  if (live.run === undefined) {
    await placeQueuedWrites(tx, conversationId, inbox, reads.head);

    const appended = await tx.appendEntry(conversationId, draft);

    await tx.createSubmission({
      conversationId,
      requestId,
      type: "write",
      status: "done",
      entry: appended.id,
    });

    return;
  }

  const queued = await tx.createSubmission({
    conversationId,
    requestId,
    type: "write",
    status: "queued",
  });

  inbox.items.push({ id: queued.id, mode: "write", entry: draft });
};

export const admitNote = async (
  tx: Tx,
  conversationId: ConversationId,
  requestId: string,
  draft: NoteEntry
): Promise<void> => {
  await applyNote(
    tx,
    conversationId,
    requestId,
    await readNote(tx, conversationId, requestId),
    draft
  );
};
