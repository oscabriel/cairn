import type {
  ConversationId,
  EntryId,
  SubmissionId,
  TaskId,
} from "@cairn/protocol/Ids";
import type {
  ConversationId as PiConversationId,
  EntryId as PiEntryId,
  SubmissionId as PiSubmissionId,
  TaskId as PiTaskId,
} from "@earendil-works/pi-durable";

export const piConversationId = (id: ConversationId) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  Number(id) as PiConversationId;

export const piEntryId = (id: EntryId) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  Number(id) as PiEntryId;

export const piSubmissionId = (id: SubmissionId) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  Number(id) as PiSubmissionId;

export const piTaskId = (id: TaskId) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  Number(id) as PiTaskId;
