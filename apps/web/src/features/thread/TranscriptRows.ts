import { Match, Option, Predicate, Schema } from "effect";

import type { TranscriptItem } from "../../queries/TranscriptWire.ts";

export type ItemPart =
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Thinking"; readonly text: string }
  | {
      readonly _tag: "ToolCall";
      readonly name: string;
      readonly input: string;
    };

const ModelPart = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("thinking"), thinking: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("toolCall"),
    name: Schema.String,
    arguments: Schema.optional(Schema.Json),
  }),
]);

const ModelMessage = Schema.Struct({
  content: Schema.Union([Schema.String, Schema.Array(Schema.Unknown)]),
});

const TextData = Schema.Struct({ text: Schema.String });

const TypedData = Schema.Struct({ typed: Schema.String });

const decodePart = Schema.decodeUnknownOption(ModelPart);

const decodeMessage = Schema.decodeUnknownOption(ModelMessage);

const decodeTextData = Schema.decodeUnknownOption(TextData);

const decodeTypedData = Schema.decodeUnknownOption(TypedData);

const partOf = (value: unknown): ReadonlyArray<ItemPart> => {
  if (Predicate.isString(value)) {
    return value === "" ? [] : [{ _tag: "Text", text: value }];
  }

  return Option.match(decodePart(value), {
    onNone: () => [],
    onSome: (part): ReadonlyArray<ItemPart> => [
      Match.value(part).pipe(
        Match.when({ type: "text" }, (shown): ItemPart => ({
          _tag: "Text",
          text: shown.text,
        })),
        Match.when({ type: "thinking" }, (shown): ItemPart => ({
          _tag: "Thinking",
          text: shown.thinking,
        })),
        Match.when({ type: "toolCall" }, (shown): ItemPart => ({
          _tag: "ToolCall",
          name: shown.name,
          input: JSON.stringify(shown.arguments ?? null),
        })),
        Match.exhaustive
      ),
    ],
  });
};

const messageParts = (message: unknown): ReadonlyArray<ItemPart> =>
  Option.match(decodeMessage(message), {
    onNone: () => partOf(message),
    onSome: ({ content }) =>
      Predicate.isString(content) ? partOf(content) : content.flatMap(partOf),
  });

export const partsOf = (item: TranscriptItem): ReadonlyArray<ItemPart> => {
  const typed = decodeTypedData(item.data);

  if (item.role === "user" && Option.isSome(typed)) {
    return partOf(typed.value.typed);
  }

  const fromContent = Array.isArray(item.content)
    ? item.content.flatMap(messageParts)
    : messageParts(item.content);

  if (fromContent.length > 0) {
    return fromContent;
  }

  return Option.match(decodeTextData(item.data), {
    onNone: () => [],
    onSome: ({ text }) => partOf(text),
  });
};

export const plainTextOf = (item: TranscriptItem): string =>
  partsOf(item)
    .flatMap((part) => (part._tag === "Text" ? [part.text] : []))
    .join("\n");

const LINE_PX = 22;

const ROW_PADDING_PX = 32;

const CHARS_PER_LINE = 80;

export const estimatedHeightOf = (text: string): number =>
  ROW_PADDING_PX +
  LINE_PX *
    Math.max(
      1,
      text
        .split("\n")
        .reduce(
          (lines, line) =>
            lines + Math.max(1, Math.ceil(line.length / CHARS_PER_LINE)),
          0
        )
    );
