import { isAddedUserPart } from "@cairn/protocol/Attachments";
import { Array, Option, Schema } from "effect";

export interface ComposerPromptHistoryMessage {
  readonly id: string;
  readonly role: string;
  readonly texts: ReadonlyArray<string>;
}

export interface ComposerPromptHistoryEntry {
  readonly id: string;
  readonly prompt: string;
}

export const ComposerPromptHistoryPosition = Schema.Struct({
  entryId: Schema.String,
  recalled: Schema.String,
});

export type ComposerPromptHistoryPosition =
  typeof ComposerPromptHistoryPosition.Type;

export interface ComposerPromptHistoryStep {
  readonly position: Option.Option<ComposerPromptHistoryPosition>;
  readonly prompt: string;
}

const SKILL_BLOCK = /^<skill name="[^"]*"/u;

const isAddedPart = (text: string): boolean =>
  isAddedUserPart(text) || SKILL_BLOCK.test(text.trim());

export const recallableComposerPrompt = (
  texts: ReadonlyArray<string>
): string =>
  Array.filter(texts, (text) => !isAddedPart(text))
    .join("\n")
    .trim();

export const buildComposerPromptHistoryEntries = (
  messages: ReadonlyArray<ComposerPromptHistoryMessage>
): ReadonlyArray<ComposerPromptHistoryEntry> => {
  const entries: Array<ComposerPromptHistoryEntry> = [];

  for (const message of messages) {
    const prompt =
      message.role === "user" ? recallableComposerPrompt(message.texts) : "";

    if (prompt.length > 0) {
      const previous = entries.at(-1);

      if (previous !== undefined && previous.prompt === prompt) {
        entries[entries.length - 1] = { id: message.id, prompt };
      } else {
        entries.push({ id: message.id, prompt });
      }
    }
  }

  return entries;
};

const findActive = (
  entries: ReadonlyArray<ComposerPromptHistoryEntry>,
  position: ComposerPromptHistoryPosition
): number => {
  const byId = entries.findIndex((entry) => entry.id === position.entryId);

  return byId === -1
    ? entries.findLastIndex((entry) => entry.prompt === position.recalled)
    : byId;
};

const stepTo = (
  entry: ComposerPromptHistoryEntry
): ComposerPromptHistoryStep => ({
  position: Option.some({ entryId: entry.id, recalled: entry.prompt }),
  prompt: entry.prompt,
});

export const stepComposerPromptHistory = (
  direction: "backward" | "forward",
  entries: ReadonlyArray<ComposerPromptHistoryEntry>,
  position: Option.Option<ComposerPromptHistoryPosition>,
  currentPrompt: string
): Option.Option<ComposerPromptHistoryStep> => {
  const activeIndex = Option.match(
    Option.filter(position, ({ recalled }) => recalled === currentPrompt),
    {
      onNone: () => -1,
      onSome: (current) => findActive(entries, current),
    }
  );

  if (direction === "backward") {
    if (activeIndex < 0 && currentPrompt.length > 0) {
      return Option.none();
    }

    const index = activeIndex < 0 ? entries.length - 1 : activeIndex - 1;

    return Option.map(Array.get(entries, index), stepTo);
  }

  if (activeIndex < 0) {
    return Option.none();
  }

  return Option.some(
    Option.match(Array.get(entries, activeIndex + 1), {
      onNone: () => ({ position: Option.none(), prompt: "" }),
      onSome: stepTo,
    })
  );
};
