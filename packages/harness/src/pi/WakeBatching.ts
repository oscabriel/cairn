import type { RunId, ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  InboxDoc,
  LiveDoc,
} from "@earendil-works/pi-durable";
import type {
  ConversationHandle,
  ConversationId,
  InboxItem,
  JsonObject,
  LiveRun,
  SubmissionDraft,
  SubmissionId,
  Tx,
} from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";

import { NOTE_ENTRY_KIND } from "../transcript/TranscriptProjection.ts";
import { isQueuedInput } from "../transcript/TranscriptQueue.ts";
import type { QueuedInput } from "../transcript/TranscriptQueue.ts";
import {
  holdsQueue,
  placeNoteWrite,
  queueAsRiders,
  queueBehindHold,
} from "./InboxQueue.ts";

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

export const decodeNote = Schema.decodeUnknownOption(
  Schema.toCodecJson(HarnessNote)
);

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

const joinsAsWake = (item: QueuedInput): boolean =>
  item.entry !== undefined &&
  Option.isSome(joiningNoteOf(item.entry.kind, item.entry.data));

const holdsJoiningWake = (items: ReadonlyArray<InboxItem>): boolean =>
  items.filter(isQueuedInput).some(joinsAsWake);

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

export const queuedWakesFor = (
  items: ReadonlyArray<InboxItem>,
  childThreadId: ThreadId,
  runId: RunId
): ReadonlyArray<QueuedWake> =>
  queuedSettlementWakes(items).filter(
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

const answered = (run: LiveRun): boolean =>
  run.afterRun !== undefined || run.yield !== undefined;

const startedByWakes = async (tx: Tx, run: LiveRun): Promise<boolean> => {
  if (run.inputs.length === 0) {
    return false;
  }

  const inputs = await Promise.all(
    run.inputs.map(async (id) => await isJoiningInput(tx, id))
  );

  return inputs.every(Boolean);
};

const unansweredWakeRun = async (
  tx: Tx,
  run: LiveRun | undefined
): Promise<boolean> =>
  run !== undefined && !answered(run) && (await startedByWakes(tx, run));

const leadingWake = (
  items: ReadonlyArray<InboxItem>
): Option.Option<ReadonlyArray<QueuedInput>> => {
  const [first, ...rest] = items
    .filter(isQueuedInput)
    .filter((item) => item.mode === "followUp");

  return first !== undefined && joinsAsWake(first)
    ? Option.some(rest.filter(joinsAsWake))
    : Option.none();
};

const ridesAtOnce = async (
  tx: Tx,
  run: LiveRun | undefined,
  items: ReadonlyArray<InboxItem>
): Promise<boolean> => {
  if (run === undefined) {
    return false;
  }

  return answered(run)
    ? Option.isSome(leadingWake(items))
    : holdsJoiningWake(items) && (await startedByWakes(tx, run));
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
  const { run } = await tx.doc(LiveDoc, conversationId);

  if (await ridesAtOnce(tx, run, inbox.items)) {
    return "rides";
  }

  return (await unansweredWakeRun(tx, run)) ? "steers" : "follows";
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

export const rideQueuedWakes = async (
  tx: Tx,
  conversationId: ConversationId,
  now: number
): Promise<void> => {
  const { run } = await tx.doc(LiveDoc, conversationId);

  if (run !== undefined && !answered(run)) {
    return;
  }

  const inbox = await tx.doc(InboxDoc, conversationId);
  const riders = Option.getOrElse(leadingWake(inbox.items), () => []);

  await queueAsRiders(tx, conversationId, riders, now);
};

const releasesHeldQueue = async (
  tx: Tx,
  conversationId: ConversationId,
  draft: SubmissionDraft
): Promise<boolean> => {
  const { run } = await tx.doc(LiveDoc, conversationId);

  if (run !== undefined || draft.whenIdle === "reject") {
    return false;
  }

  const known =
    draft.requestId === undefined
      ? undefined
      : await tx.submissionByRequest(conversationId, draft.requestId);

  return known === undefined;
};

export const rideBeforeSubmission = async (
  tx: Tx,
  conversationId: ConversationId,
  draft: SubmissionDraft,
  now: number
): Promise<void> => {
  if (await releasesHeldQueue(tx, conversationId, draft)) {
    await rideQueuedWakes(tx, conversationId, now);
  }
};

interface RideCheckpoint {
  readonly phase: "ride";
}

const RideQueuedWakes = defineTask<JsonObject, RideCheckpoint, null>({
  name: "cairn.ride-queued-wakes",
  version: 1,
  initial: () => ({ phase: "ride" }),
  phases: {
    ride: async (_task, runtime, context) => {
      const now = runtime.now();

      await runtime.commit(async (tx) => {
        await rideQueuedWakes(tx, runtime.conversationId, now);

        return {
          status: "terminal",
          outcome: { status: "completed", result: null },
        };
      }, context);
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context
    );
  },
});

export const wakeRidingExtension = defineExtension({
  name: "cairn.wake-riding",
  tasks: [RideQueuedWakes],
  hooks: [
    hook(GenerationTask, {
      onYield: async (_answer, api, context) => {
        const inbox = await api.snapshot(InboxDoc, api.conversationId, context);

        return Option.isSome(leadingWake(inbox?.items ?? []))
          ? { kind: "tasks" as const, tasks: [hookTask(RideQueuedWakes, {})] }
          : undefined;
      },
    }),
  ],
});
