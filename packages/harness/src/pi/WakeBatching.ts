import type { RunId, ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import type { JsonValue } from "@earendil-works/chord/json";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import type {
  ConversationHandle,
  ConversationId,
  InboxItem,
  LiveState,
  SubmissionDraft,
  SubmissionId,
  Tx,
} from "@earendil-works/pi-durable";
import { Array as Arr, Option, Schema } from "effect";

import { NOTE_ENTRY_KIND } from "../transcript/TranscriptProjection.ts";
import { holdsQueue, placeNoteWrite, queueBehindHold } from "./InboxQueue.ts";

export type SettlementNote = Extract<
  HarnessNote,
  { readonly _tag: "Settlement" }
>;

export type NotePlacement =
  | "already_admitted"
  | "passive"
  | "follows"
  | "steers"
  | "rides"
  | "held";

export interface AdmittedNote {
  readonly id: SubmissionId;
  readonly placement: NotePlacement;
}

export interface NoteAdmission {
  readonly requestId: string;
  readonly note: HarnessNote;
  readonly text: string;
  readonly data: JsonValue;
  readonly wake: boolean;
  readonly now: number;
}

export interface QueuedWake {
  readonly id: SubmissionId;
  readonly settlement: SettlementNote;
}

export const READ_BEFORE_WAKE_TEXT =
  "This thread read this result with subagent_status before the note reached it, so the note did not wake it.";

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

const isSettlement = (note: HarnessNote): note is SettlementNote =>
  note._tag === "Settlement";

const joinsWakes = (note: HarnessNote): boolean =>
  note._tag === "Settlement" || note._tag === "CommandEnded";

const settlementOf = (
  kind: string,
  data: unknown
): Option.Option<SettlementNote> =>
  kind === NOTE_ENTRY_KIND
    ? Option.filter(decodeNote(data), isSettlement)
    : Option.none();

const joiningNoteOf = (
  kind: string,
  data: unknown
): Option.Option<HarnessNote> =>
  kind === NOTE_ENTRY_KIND
    ? Option.filter(decodeNote(data), joinsWakes)
    : Option.none();

const holdsJoiningWake = (items: ReadonlyArray<InboxItem>): boolean =>
  items.some(
    (item) =>
      item.mode !== "write" &&
      item.entry !== undefined &&
      Option.isSome(joiningNoteOf(item.entry.kind, item.entry.data))
  );

export const queuedSettlementWakes = (
  items: ReadonlyArray<InboxItem>
): ReadonlyArray<QueuedWake> =>
  items.flatMap((item) =>
    item.mode === "write" || item.entry === undefined
      ? []
      : Option.toArray(settlementOf(item.entry.kind, item.entry.data)).map(
          (settlement) => ({ id: item.id, settlement })
        )
  );

export const queuedWakeFor = (
  items: ReadonlyArray<InboxItem>,
  childThreadId: ThreadId,
  runId: RunId
): Option.Option<QueuedWake> =>
  Arr.findFirst(
    queuedSettlementWakes(items),
    (queued) =>
      queued.settlement.childThreadId === childThreadId &&
      queued.settlement.runId === runId
  );

const isJoiningInput = async (tx: Tx, id: SubmissionId): Promise<boolean> => {
  const record = await tx.submission(id);

  if (record?.type !== "input" || record.status !== "placed") {
    return false;
  }

  const entry = await tx.entry(record.entry);

  return (
    entry !== undefined && Option.isSome(joiningNoteOf(entry.kind, entry.data))
  );
};

const unansweredWakeRun = async (tx: Tx, live: LiveState): Promise<boolean> => {
  const { run } = live;

  if (
    run === undefined ||
    run.inputs.length === 0 ||
    run.afterRun !== undefined ||
    run.yield !== undefined
  ) {
    return false;
  }

  const inputs = await Promise.all(
    run.inputs.map(async (id) => await isJoiningInput(tx, id))
  );

  return inputs.every(Boolean);
};

type AdmittedPlacement = Exclude<NotePlacement, "already_admitted" | "held">;

const placementOf = async (
  tx: Tx,
  conversationId: ConversationId,
  admission: NoteAdmission
): Promise<AdmittedPlacement> => {
  if (!admission.wake) {
    return "passive";
  }

  if (!joinsWakes(admission.note)) {
    return "follows";
  }

  const inbox = await tx.doc(InboxDoc, conversationId);

  if (holdsJoiningWake(inbox.items)) {
    return "rides";
  }

  return (await unansweredWakeRun(tx, await tx.doc(LiveDoc, conversationId)))
    ? "steers"
    : "follows";
};

export const passiveNoteDraft = (
  requestId: string,
  data: JsonValue,
  text: string,
  now: number
): SubmissionDraft => ({
  type: "write",
  requestId,
  entry: {
    kind: NOTE_ENTRY_KIND,
    data,
    model: [{ role: "user", content: text, timestamp: now }],
  },
});

const draftOf = (
  admission: NoteAdmission,
  placement: AdmittedPlacement
): SubmissionDraft =>
  placement === "passive" || placement === "rides"
    ? passiveNoteDraft(
        admission.requestId,
        admission.data,
        admission.text,
        admission.now
      )
    : {
        type: "input",
        requestId: admission.requestId,
        content: admission.text,
        whenBusy: placement === "steers" ? "steer" : "followUp",
        onAbort: "keep",
        entry: { kind: NOTE_ENTRY_KIND, data: admission.data },
      };

const admitBehindHold = async (
  tx: Tx,
  conversationId: ConversationId,
  admission: NoteAdmission
): Promise<AdmittedNote> => {
  if (admission.wake) {
    const id = await queueBehindHold(tx, conversationId, {
      requestId: admission.requestId,
      content: admission.text,
      entry: Option.some({ kind: NOTE_ENTRY_KIND, data: admission.data }),
    });

    return { id, placement: "held" };
  }

  const id = await placeNoteWrite(tx, conversationId, {
    requestId: admission.requestId,
    data: admission.data,
    text: admission.text,
    now: admission.now,
  });

  return { id, placement: "passive" };
};

export const admitNote = async (
  conversation: Pick<ConversationHandle, "id" | "admit">,
  tx: Tx,
  admission: NoteAdmission
): Promise<AdmittedNote> => {
  const known = await tx.submissionByRequest(
    conversation.id,
    admission.requestId
  );

  if (known !== undefined) {
    return { id: known.id, placement: "already_admitted" };
  }

  if (await holdsQueue(tx, conversation.id)) {
    return await admitBehindHold(tx, conversation.id, admission);
  }

  const placement = await placementOf(tx, conversation.id, admission);
  const id = await conversation.admit(tx, draftOf(admission, placement));

  return { id, placement };
};
