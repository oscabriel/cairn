import type { Message } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { Option, Predicate } from "effect";

export const JUDGE_TRANSCRIPT_CHARS = 12_000;

export const JUDGE_TURN_CHARS = 2000;

const TOOL_CALL_ARGUMENT_CHARS = 300;

export type JudgeTurnFrom = "user" | "assistant" | "tool";

export interface JudgeTurn {
  readonly from: JudgeTurnFrom;
  readonly tool: Option.Option<string>;
  readonly text: string;
}

const partText = (part: { readonly type: string; readonly text?: string }) =>
  part.type === "text" ? (part.text ?? "") : "[image]";

const contentText = (
  content:
    | string
    | ReadonlyArray<{ readonly type: string; readonly text?: string }>
): string =>
  Predicate.isString(content) ? content : content.map(partText).join("");

export const judgeTurnOf = (message: Message): Option.Option<JudgeTurn> => {
  switch (message.role) {
    case "user": {
      return Option.some({
        from: "user",
        tool: Option.none(),
        text: contentText(message.content).slice(0, JUDGE_TURN_CHARS),
      });
    }
    case "assistant": {
      const text = message.content
        .map((part) => {
          if (part.type === "text") {
            return part.text;
          }

          return part.type === "toolCall"
            ? `[calls ${part.name} ${JSON.stringify(part.arguments).slice(0, TOOL_CALL_ARGUMENT_CHARS)}]`
            : "";
        })
        .join("");

      return text.trim().length === 0
        ? Option.none()
        : Option.some({
            from: "assistant",
            tool: Option.none(),
            text: text.slice(0, JUDGE_TURN_CHARS),
          });
    }
    case "toolResult": {
      return Option.some({
        from: "tool",
        tool: Option.some(message.toolName),
        text: contentText(message.content).slice(-JUDGE_TURN_CHARS),
      });
    }
    case "system": {
      return Option.none();
    }
    default: {
      return message satisfies never;
    }
  }
};

const escaped = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const toolAttribute = (tool: string): string =>
  tool.replaceAll(/[^\w.:-]/gu, "");

const fenced = (turn: JudgeTurn): string => {
  const tool = Option.match(turn.tool, {
    onNone: () => "",
    onSome: (name) => ` tool="${toolAttribute(name)}"`,
  });

  return `<turn from="${turn.from}"${tool}>\n${escaped(turn.text)}\n</turn>`;
};

export const judgeTranscriptText = (
  turns: ReadonlyArray<JudgeTurn>
): Option.Option<string> => {
  const kept: Array<string> = [];
  let size = 0;

  for (const turn of turns.toReversed()) {
    const block = fenced(turn);

    if (kept.length > 0 && size + block.length > JUDGE_TRANSCRIPT_CHARS) {
      break;
    }

    kept.unshift(block);
    size += block.length + 1;
  }

  if (kept.length === 0) {
    return Option.none();
  }

  return Option.some(
    kept.length < turns.length
      ? ["[earlier turns left out]", ...kept].join("\n")
      : kept.join("\n")
  );
};

export const judgeTranscriptOf = (
  entries: ReadonlyArray<EntryRecord>
): Option.Option<string> =>
  judgeTranscriptText(
    entries.flatMap((entry) =>
      (entry.model ?? []).flatMap((message) =>
        Option.toArray(judgeTurnOf(message))
      )
    )
  );
