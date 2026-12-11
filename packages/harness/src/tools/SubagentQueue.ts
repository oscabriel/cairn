import { ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  SubagentQueueAction,
  SubagentQueueDetails,
  SubagentQueueOutcome,
} from "@cairn/domain/SubagentTools";
import { BriefText, NonNegativeInt, Title } from "@cairn/domain/Types";
import { Option, Result, Schema, SchemaTransformation } from "effect";

import { QueuedMode } from "../transcript/TranscriptQueue.ts";

export const QUEUE_KEY_MEMO = "cairn.subagent.queue.key";

export const QUEUE_RESULT_MEMO = "cairn.subagent.queue.result";

export const QUEUE_PREVIEW_LIMIT = 400;

export const QUEUE_READ_LIMIT = 16_000;

export const SEND_REQUEST_PREFIX = "subagent-send:";

export const sendRequestIdOf = (key: string): RequestId =>
  RequestId.make(`${SEND_REQUEST_PREFIX}${key}`);

export const isSentByParent = (requestId: string): boolean =>
  requestId.startsWith(SEND_REQUEST_PREFIX);

export const QueuedOwner = Schema.Literals(["parent", "user", "note", "brain"]);

export type QueuedOwner = typeof QueuedOwner.Type;

export const QueuedMessage = Schema.Struct({
  item: NonNegativeInt,
  owner: QueuedOwner,
  mode: QueuedMode,
  text: Schema.String,
});

export type QueuedMessage = typeof QueuedMessage.Type;

export const SubagentQueueCommand = Schema.Union([
  Schema.TaggedStruct("List", {}),
  Schema.TaggedStruct("Read", { item: NonNegativeInt }),
  Schema.TaggedStruct("Withdraw", { item: NonNegativeInt }),
  Schema.TaggedStruct("Promote", { item: NonNegativeInt }),
  Schema.TaggedStruct("Edit", {
    item: NonNegativeInt,
    text: BriefText,
    requestId: RequestId,
  }),
]);

export type SubagentQueueCommand = typeof SubagentQueueCommand.Type;

export const QueueSubagentRequest = Schema.Struct({
  callerThreadId: ThreadId,
  childThreadId: ThreadId,
  command: SubagentQueueCommand,
});

export type QueueSubagentRequest = typeof QueueSubagentRequest.Type;

export const SubagentQueueResult = Schema.Struct({
  childThreadId: ThreadId,
  title: Schema.Option(Title),
  working: Schema.Boolean,
  outcome: SubagentQueueOutcome,
  queue: Schema.Array(QueuedMessage),
  target: Schema.Option(QueuedMessage),
  newItem: Schema.Option(NonNegativeInt),
});

export type SubagentQueueResult = typeof SubagentQueueResult.Type;

export const QueueAnswer = Schema.Struct({
  text: Schema.String,
  failed: Schema.Boolean,
  details: SubagentQueueDetails,
});

export type QueueAnswer = typeof QueueAnswer.Type;

const trimmed = <A>(schema: Schema.Codec<A, string>, description: string) =>
  Schema.String.annotate({ description }).pipe(
    Schema.decodeTo(schema, SchemaTransformation.trim())
  );

export const QueueArgs = Schema.Struct({
  thread_id: trimmed(
    ThreadId,
    "The subagent's thread id, as subagent_spawn or subagent_status gave it."
  ),
  action: SubagentQueueAction.annotate({
    description:
      '"list" shows its queued messages, numbered, in the order it reads them; "read" shows one in full; "withdraw", "edit" and "promote" change one this thread sent.',
  }),
  item: Schema.optionalKey(
    NonNegativeInt.annotate({
      description:
        "The message's number, as list gave it. Needed for read, withdraw, edit and promote.",
    })
  ),
  text: Schema.optionalKey(
    trimmed(
      BriefText,
      "For edit only: the whole new text, which replaces the message's."
    )
  ),
});

export type QueueArgs = typeof QueueArgs.Type;

export const QUEUE_DESCRIPTION =
  'Manage the messages queued for one of this thread\'s subagents: the follow-ups that wait behind its current answer. "list" shows them in the order it reads them, numbered, with whose each one is; "read" shows one in full. "withdraw" takes back a message this thread sent; "edit" replaces its text under a new number, a follow-up going again to the end of the queue and a steer staying a steer; "promote" turns it into a steer the subagent reads at its next step. Only messages this thread sent can be changed: the user\'s own queued messages, Cairn\'s notes and scheduled prompts are listed and never changed. A message the subagent has already read cannot change; send a correction with subagent_send. A stop withdraws the messages this thread queued and holds the rest; a subagent_send to a stopped subagent starts it again, with the held messages read first.';

const ITEM_TEXT = "the message's number, as subagent_queue's list gave it";

export const queueCommandOf = (
  args: QueueArgs,
  editRequestId: RequestId
): Result.Result<SubagentQueueCommand, string> => {
  if (args.text !== undefined && args.action !== "edit") {
    return Result.fail(
      `text is only for edit, and ${args.action} does not change a message's text, so nothing was done. Call subagent_queue with action "edit" to replace a message.`
    );
  }

  if (args.action === "list") {
    return Result.succeed({ _tag: "List" });
  }

  if (args.item === undefined) {
    return Result.fail(
      `${args.action} needs item: ${ITEM_TEXT}. Nothing was done.`
    );
  }

  const { item } = args;

  switch (args.action) {
    case "read": {
      return Result.succeed({ _tag: "Read", item });
    }
    case "withdraw": {
      return Result.succeed({ _tag: "Withdraw", item });
    }
    case "promote": {
      return Result.succeed({ _tag: "Promote", item });
    }
    case "edit": {
      return args.text === undefined
        ? Result.fail(
            "edit needs text: the whole new text for the message. Nothing was done."
          )
        : Result.succeed({
            _tag: "Edit",
            item,
            text: args.text,
            requestId: editRequestId,
          });
    }
    default: {
      return args.action satisfies never;
    }
  }
};

export const changesQueue = (command: SubagentQueueCommand): boolean =>
  command._tag !== "List" && command._tag !== "Read";

const ACTION_OF: Readonly<
  Record<SubagentQueueCommand["_tag"], SubagentQueueAction>
> = {
  List: "list",
  Read: "read",
  Withdraw: "withdraw",
  Promote: "promote",
  Edit: "edit",
};

const itemOf = (command: SubagentQueueCommand): Option.Option<number> =>
  command._tag === "List" ? Option.none() : Option.some(command.item);

const OWNER_WORDS: Readonly<Record<QueuedOwner, string>> = {
  parent: "yours",
  user: "the user's",
  note: "a Cairn note",
  brain: "from Cairn, not yours",
};

const MODE_WORDS: Readonly<Record<QueuedMode, string>> = {
  followUp: "follow-up",
  steer: "steer",
};

const thousands = (count: number): string => count.toLocaleString("en-US");

const nameOf = (result: SubagentQueueResult): string =>
  Option.match(result.title, {
    onNone: () => result.childThreadId,
    onSome: (title) => `${JSON.stringify(title)} (${result.childThreadId})`,
  });

export const previewOf = (text: string): string =>
  text.length <= QUEUE_PREVIEW_LIMIT
    ? text
    : `${text.slice(0, QUEUE_PREVIEW_LIMIT)} [cut at ${thousands(QUEUE_PREVIEW_LIMIT)} of ${thousands(text.length)} characters; read it whole with action "read"]`;

const fullTextOf = (text: string): string =>
  text.length <= QUEUE_READ_LIMIT
    ? text
    : `${text.slice(0, QUEUE_READ_LIMIT)}\n[Cut at ${thousands(QUEUE_READ_LIMIT)} of ${thousands(text.length)} characters.]`;

const labelOf = (message: QueuedMessage, word = "item"): string =>
  `${word} ${String(message.item)} (${OWNER_WORDS[message.owner]}, ${MODE_WORDS[message.mode]})`;

const messageLine = (message: QueuedMessage): string =>
  `- ${labelOf(message)}: ${JSON.stringify(previewOf(message.text))}`;

export const queueListText = (result: SubagentQueueResult): string => {
  if (result.queue.length === 0) {
    return `Nothing is queued for subagent ${nameOf(result)}.`;
  }

  return [
    `${String(result.queue.length)} message(s) queued for subagent ${nameOf(result)}, in the order it reads them:`,
    ...result.queue.map(messageLine),
    ...(result.working
      ? []
      : [
          "It is not working, so these wait as a held queue until it runs again.",
        ]),
    ...(result.queue.every((message) => message.owner === "parent")
      ? []
      : [
          "Only your own messages can be changed; the others are listed so you know what it reads.",
        ]),
  ].join("\n");
};

const NOT_YOURS_TEXT: Readonly<Record<Exclude<QueuedOwner, "parent">, string>> =
  {
    user: "is the user's own message. Only messages this thread sent can be changed; if the user's should change, tell the user.",
    note: "is a note Cairn delivered, not a message this thread sent, so only Cairn places or withdraws it.",
    brain:
      "was queued by Cairn, such as a scheduled task's prompt, not by this thread, so it is not yours to change.",
  };

const goneText = (
  outcome: "not_found" | "already_placed" | "settled",
  item: string,
  name: string
): string => {
  switch (outcome) {
    case "not_found": {
      return `Subagent ${name} has no queued message numbered ${item}, so nothing was done. A note riding on a settlement wake or a queued reset is not a message and cannot be changed. Call subagent_queue with action "list" for the current numbers.`;
    }
    case "already_placed": {
      return `Item ${item} has already reached subagent ${name}'s conversation, so it can no longer change and nothing was done. Send a correction with subagent_send if it needs one.`;
    }
    case "settled": {
      return `Item ${item} is no longer queued for subagent ${name}: it was withdrawn, moved or answered already, so nothing was done. Call subagent_queue with action "list" for the current queue.`;
    }
    default: {
      return outcome satisfies never;
    }
  }
};

const idleText = (
  command: SubagentQueueCommand,
  item: string,
  name: string
): string =>
  command._tag === "Edit"
    ? `Subagent ${name} is not working: its queue is held until it runs again, and editing item ${item} would start it again, so nothing was done. Withdraw the message, and send a new one with subagent_send only if it should run now; that starts it with the held messages first.`
    : `Subagent ${name} is not working: its queue is held until it runs again, so there is no run to steer and nothing was done. Withdraw item ${item}, or leave it for when the subagent runs again.`;

const editedPlaceOf = (result: SubagentQueueResult): string => {
  const edited = Option.orElse(
    Option.flatMap(result.newItem, (newItem) =>
      Option.fromUndefinedOr(
        result.queue.find((message) => message.item === newItem)
      )
    ),
    () => result.target
  );

  return Option.exists(edited, (message) => message.mode === "steer")
    ? "still a steer it reads at its next step"
    : "at the end of its queue";
};

const withQueue = (text: string, result: SubagentQueueResult): string =>
  `${text}\n\n${queueListText(result)}`;

export const queueText = (
  result: SubagentQueueResult,
  command: SubagentQueueCommand
): string => {
  const name = nameOf(result);
  const item = Option.match(itemOf(command), {
    onNone: () => "",
    onSome: String,
  });

  switch (result.outcome) {
    case "listed": {
      return queueListText(result);
    }
    case "read": {
      return Option.match(result.target, {
        onNone: () => goneText("not_found", item, name),
        onSome: (message) =>
          `${labelOf(message, "Item")}, queued for subagent ${name}:\n${fullTextOf(message.text)}`,
      });
    }
    case "withdrawn": {
      return withQueue(
        `Withdrew item ${item} from subagent ${name}'s queue; it will not read it.`,
        result
      );
    }
    case "promoted": {
      return withQueue(
        `Item ${item} is now a steer: subagent ${name} reads it at its next step instead of after its current answer.`,
        result
      );
    }
    case "edited": {
      return withQueue(
        `Replaced item ${item}: your new text is queued for subagent ${name} as item ${Option.match(result.newItem, { onNone: () => "(not numbered yet)", onSome: String })}, ${editedPlaceOf(result)}.`,
        result
      );
    }
    case "edit_unsent": {
      return withQueue(
        `Withdrew item ${item} from subagent ${name}'s queue, but Cairn could not queue your new text, so the subagent will read neither. Send the new text with subagent_send.`,
        result
      );
    }
    case "not_yours": {
      return Option.match(result.target, {
        onNone: () => goneText("not_found", item, name),
        onSome: (message) =>
          message.owner === "parent"
            ? goneText("not_found", item, name)
            : `Item ${item} in subagent ${name}'s queue ${NOT_YOURS_TEXT[message.owner]} It was left as it is.`,
      });
    }
    case "not_found":
    case "already_placed":
    case "settled": {
      return goneText(result.outcome, item, name);
    }
    case "idle": {
      return idleText(command, item, name);
    }
    default: {
      return result.outcome satisfies never;
    }
  }
};

const ANSWERED: ReadonlySet<SubagentQueueOutcome> = new Set([
  "listed",
  "read",
  "edited",
  "withdrawn",
  "promoted",
]);

export const queueAnswerOf = (
  result: SubagentQueueResult,
  command: SubagentQueueCommand
): QueueAnswer => ({
  text: queueText(result, command),
  failed: !ANSWERED.has(result.outcome),
  details: {
    childThreadId: result.childThreadId,
    action: ACTION_OF[command._tag],
    outcome: result.outcome,
    item: itemOf(command),
    newItem: result.newItem,
    queued: result.queue.length,
  },
});
