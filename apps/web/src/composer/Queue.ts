import { isAddedUserPart } from "@cairn/protocol/Attachments";
import { SubmissionId } from "@cairn/protocol/Ids";
import { Array, Option, Schema } from "effect";

const TextPart = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
});

const UserContent = Schema.Union([Schema.String, Schema.Array(Schema.Json)]);

const InboxItem = Schema.Struct({
  id: SubmissionId,
  mode: Schema.Literals(["steer", "followUp"]),
  content: UserContent,
});

const InboxDoc = Schema.Struct({ items: Schema.Array(Schema.Json) });

const decodeInbox = Schema.decodeUnknownOption(InboxDoc);

const decodeItem = Schema.decodeUnknownOption(InboxItem);

const decodeTextPart = Schema.decodeUnknownOption(TextPart);

export interface QueuedInput {
  readonly submissionId: SubmissionId;
  readonly mode: "steer" | "followUp";
  readonly text: string;
}

const contentText = (content: typeof UserContent.Type): string => {
  if (Schema.is(Schema.String)(content)) {
    return content;
  }

  return Array.getSomes(content.map((part) => decodeTextPart(part)))
    .map(({ text }) => text)
    .filter((text) => !isAddedUserPart(text))
    .join("\n");
};

export const queuedInputs = (
  inbox: Option.Option<Schema.Json>
): ReadonlyArray<QueuedInput> =>
  Option.match(Option.flatMap(inbox, decodeInbox), {
    onNone: () => [],
    onSome: (doc) =>
      Array.getSomes(doc.items.map((item) => decodeItem(item))).map((item) => {
        const text = contentText(item.content).trim();

        return {
          submissionId: item.id,
          mode: item.mode,
          text: text.length === 0 ? "(attachments)" : text,
        };
      }),
  });
