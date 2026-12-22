import { createHash } from "node:crypto";

import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { Option, Predicate, Schema } from "effect";

import type { HeldState } from "./ClaudeInstructions.ts";
import type { ConversationMessage } from "./ClaudeTranscript.ts";
import { conversationMessages } from "./ClaudeTranscript.ts";

export const STAMP_TYPE = "cairn.claude";

export const ClaudeStamp = Schema.Struct({
  ccSessionId: Schema.String,
  ccUuid: Schema.String,
  piSessionId: Schema.String,
  historyDigest: Schema.String,
  held: Schema.Struct({
    digest: Schema.String,
    base: Schema.String,
    sections: Schema.Record(Schema.String, Schema.String),
  }),
  cliModel: Schema.String,
  cwd: Schema.String,
});

export type ClaudeStamp = typeof ClaudeStamp.Type;

const decodeStamp = Schema.decodeUnknownOption(ClaudeStamp);

const encodeStamp = Schema.encodeSync(ClaudeStamp);

export const heldOfStamp = (stamp: ClaudeStamp): HeldState => stamp.held;

export const stampMessage = (
  message: AssistantMessage,
  stamp: ClaudeStamp,
  timestamp: number
): void => {
  const others = (message.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.type !== STAMP_TYPE
  );

  message.diagnostics = [
    ...others,
    { type: STAMP_TYPE, timestamp, details: encodeStamp(stamp) },
  ];
};

export const stampOf = (message: Message): Option.Option<ClaudeStamp> => {
  if (message.role !== "assistant") {
    return Option.none();
  }

  return Option.fromNullishOr(
    message.diagnostics?.find((diagnostic) => diagnostic.type === STAMP_TYPE)
      ?.details
  ).pipe(Option.flatMap(decodeStamp));
};

export interface FoundStamp {
  readonly stamp: ClaudeStamp;
  readonly index: number;
}

export const latestStamp = (
  messages: ReadonlyArray<ConversationMessage>
): Option.Option<FoundStamp> => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];

    if (message === undefined) {
      continue;
    }

    const stamp = stampOf(message);

    if (Option.isSome(stamp)) {
      return Option.some({ stamp: stamp.value, index });
    }
  }

  return Option.none();
};

const DIGEST_VERSION = "h2";

const imageDigest = (data: string): string =>
  createHash("sha256").update(data).digest("hex").slice(0, 16);

const covered = (message: ConversationMessage): ReadonlyArray<string> => {
  switch (message.role) {
    case "user": {
      const content = Predicate.isString(message.content)
        ? [{ type: "text" as const, text: message.content }]
        : message.content;

      return content.map((block) =>
        block.type === "text"
          ? `t:${block.text}`
          : `i:${block.mimeType}:${imageDigest(block.data)}`
      );
    }

    case "assistant": {
      return message.content.flatMap((block) => {
        if (block.type === "text") {
          return block.text.length > 0 ? [`t:${block.text}`] : [];
        }

        if (block.type === "toolCall") {
          return [
            `c:${block.id}:${block.name}:${JSON.stringify(block.arguments)}`,
          ];
        }

        return [];
      });
    }

    case "toolResult": {
      return [`r:${message.toolCallId}`];
    }

    default: {
      return [];
    }
  }
};

export const historyDigest = (messages: ReadonlyArray<Message>): string => {
  const digest = createHash("sha256");

  for (const message of conversationMessages(messages)) {
    digest.update(JSON.stringify([message.role, covered(message)]));
    digest.update("\n");
  }

  return `${DIGEST_VERSION}:${digest.digest("hex")}`;
};

export const stampMatches = (
  messages: ReadonlyArray<ConversationMessage>,
  found: FoundStamp
): boolean =>
  historyDigest(messages.slice(0, found.index + 1)) ===
  found.stamp.historyDigest;
