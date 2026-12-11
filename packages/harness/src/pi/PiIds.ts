import type {
  ConversationId,
  EntryId,
  SubmissionId,
  TaskId,
} from "@earendil-works/pi-durable";
import { Option } from "effect";

const isStoredId = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 0;

const isConversationId = (value: number): value is ConversationId =>
  isStoredId(value);

const isTaskId = (value: number): value is TaskId => isStoredId(value);

const isSubmissionId = (value: number): value is SubmissionId =>
  isStoredId(value);

const isEntryId = (value: number): value is EntryId => isStoredId(value);

export const piConversationId = (id: number): Option.Option<ConversationId> =>
  isConversationId(id) ? Option.some(id) : Option.none();

export const piTaskId = (id: number): Option.Option<TaskId> =>
  isTaskId(id) ? Option.some(id) : Option.none();

export const piSubmissionId = (id: number): Option.Option<SubmissionId> =>
  isSubmissionId(id) ? Option.some(id) : Option.none();

export const piEntryId = (id: number): Option.Option<EntryId> =>
  isEntryId(id) ? Option.some(id) : Option.none();
