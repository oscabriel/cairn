import { Option, Schema } from "effect";

export const TURN_TEXT_MAX_CHARS = 120_000;

export type SubmissionTarget = "turn" | "pending-user-input";

const numbers = new Intl.NumberFormat("en-US");

export const composerPromptLengthMessage = (
  prompt: string
): Option.Option<string> => {
  const excess = prompt.trim().length - TURN_TEXT_MAX_CHARS;

  if (excess <= 0) {
    return Option.none();
  }

  const unit = excess === 1 ? "character" : "characters";

  return Option.some(
    `Prompt is ${numbers.format(excess)} ${unit} over the ${numbers.format(TURN_TEXT_MAX_CHARS)}-character limit. Shorten or split it before sending.`
  );
};

export const ComposerSubmission = Schema.TaggedUnion({
  Dispatch: { text: Schema.String },
  Refuse: { message: Schema.String },
  Empty: {},
});

export type ComposerSubmission = typeof ComposerSubmission.Type;

const { Dispatch, Empty, Refuse } = ComposerSubmission.cases;

export const submitComposerDraft = (
  prompt: string,
  target: SubmissionTarget,
  hasAttachments: boolean
): ComposerSubmission => {
  const text = prompt.trim();

  if (text.length === 0 && !hasAttachments) {
    return Empty.make({});
  }

  if (target === "pending-user-input") {
    return Dispatch.make({ text });
  }

  return Option.match(composerPromptLengthMessage(prompt), {
    onNone: () => Dispatch.make({ text }),
    onSome: (message) => Refuse.make({ message }),
  });
};
