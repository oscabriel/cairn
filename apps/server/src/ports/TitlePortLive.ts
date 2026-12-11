import type { ThreadId } from "@cairn/domain/Ids";
import { TitlePort } from "@cairn/domain/Ports";
import type { TitleRequest } from "@cairn/domain/Ports";
import { Title } from "@cairn/domain/Types";
import {
  FALLBACK_TITLE,
  fallbackTitle,
  firstLineTitle,
  OneShotRunner,
} from "@cairn/harness/oneshots/OneShots";
import type { GeneratedTitle } from "@cairn/harness/oneshots/OneShots";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { USER_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import { Effect, Layer, Option, Predicate, Schedule, Schema } from "effect";

export const TITLE_DIGEST_MAX = 4000;

export const TITLE_RETRIES = 2;

export const TITLE_RETRY_BASE = "2 seconds";

type ConversationEntry = Effect.Success<
  ReturnType<PiHarness["Service"]["readEntries"]>
>[number];

type EntryMessage = NonNullable<ConversationEntry["model"]>[number];

export interface TitleLine {
  readonly speaker: "user" | "assistant";
  readonly text: string;
}

class TitleAttemptFailed extends Schema.TaggedError<TitleAttemptFailed>()(
  "TitleAttemptFailed",
  { first: Schema.String }
) {}

const UserEntryData = Schema.Struct({
  typed: Schema.OptionFromOptionalKey(Schema.String),
});

const decodeUserEntryData = Schema.decodeUnknownOption(UserEntryData);

const decodeTitle = Schema.decodeOption(Title);

const messageText = (message: EntryMessage): string => {
  if (message.role === "user") {
    return Predicate.isString(message.content)
      ? message.content
      : message.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n");
  }

  return message.role === "assistant"
    ? message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
    : "";
};

const typedOf = (entry: ConversationEntry): Option.Option<string> =>
  Option.flatMap(decodeUserEntryData(entry.data ?? {}), (data) => data.typed);

const linesOfEntry = (entry: ConversationEntry): ReadonlyArray<TitleLine> => {
  const messages = entry.model ?? [];

  if (entry.kind === USER_ENTRY_KIND) {
    const text = Option.getOrElse(typedOf(entry), () =>
      messages
        .filter((message) => message.role === "user")
        .map(messageText)
        .join("\n")
    );

    return [{ speaker: "user", text }];
  }

  return messages
    .filter((message) => message.role === "assistant")
    .map((message) => ({ speaker: "assistant", text: messageText(message) }));
};

export const titleLinesOf = (
  entries: ReadonlyArray<ConversationEntry>
): ReadonlyArray<TitleLine> =>
  entries
    .flatMap(linesOfEntry)
    .map((line) => ({ ...line, text: line.text.trim() }))
    .filter((line) => line.text.length > 0);

export const conversationDigest = (lines: ReadonlyArray<TitleLine>): string =>
  lines
    .map(
      (line) =>
        `${line.speaker === "user" ? "User" : "Assistant"}: ${line.text}`
    )
    .join("\n\n")
    .slice(0, TITLE_DIGEST_MAX);

export const titleSourceOf = (
  basis: TitleRequest["basis"],
  first: TitleLine,
  lines: ReadonlyArray<TitleLine>
): string =>
  basis === "first_message"
    ? first.text.slice(0, TITLE_DIGEST_MAX)
    : conversationDigest(lines);

const titleOfMade = (
  made: GeneratedTitle,
  first: string
): Option.Option<Title> => {
  const text = made.source === "model" ? made.title : firstLineTitle(first);

  return text === FALLBACK_TITLE ? Option.none() : decodeTitle(text);
};

export const TitlePortLive = Layer.effect(
  TitlePort,
  Effect.gen(function* () {
    const harness = yield* PiHarness;
    const runner = yield* OneShotRunner;

    const linesOf = (threadId: ThreadId) =>
      harness.readEntries(threadId).pipe(
        Effect.map(titleLinesOf),
        Effect.catchTags({
          ThreadNotOpen: () =>
            Effect.succeed<ReadonlyArray<TitleLine>>([]).pipe(
              Effect.tap(
                Effect.logDebug("the thread has no conversation to title").pipe(
                  Effect.annotateLogs({ threadId })
                )
              )
            ),
          PiDurableError: (error) =>
            Effect.logWarning(
              "could not read the thread to title it",
              error
            ).pipe(
              Effect.annotateLogs({ threadId }),
              Effect.as<ReadonlyArray<TitleLine>>([])
            ),
        })
      );

    const generate = Effect.fn("TitlePort.generate")(function* (
      request: TitleRequest
    ) {
      const lines = yield* linesOf(request.threadId);
      const first = lines.find((line) => line.speaker === "user");

      if (first === undefined) {
        return Option.none<Title>();
      }

      const message = titleSourceOf(request.basis, first, lines);
      const made = yield* runner
        .generateTitle({ firstMessage: message, modelSpec: request.model })
        .pipe(
          Effect.filterOrFail(
            (attempt) => !Option.contains(attempt.fallback, "model_failed"),
            () => new TitleAttemptFailed({ first: first.text })
          ),
          Effect.retry({
            times: request.basis === "first_message" ? TITLE_RETRIES : 0,
            schedule: Schedule.exponential(TITLE_RETRY_BASE),
          }),
          Effect.catchTag("TitleAttemptFailed", (failed) =>
            Effect.succeed(fallbackTitle(failed.first, "model_failed"))
          )
        );

      return titleOfMade(made, first.text);
    });

    return TitlePort.of({ generate });
  })
);
