import type { ThreadId } from "@cairn/protocol/Ids";
import { Context, Effect, Layer, Option, Schema } from "effect";

import { decodeJsonAnswer, TitleModel } from "./TitleModel.ts";

export const DEFAULT_THREAD_TITLE = "New thread";

const MAX_THREAD_TITLE_CHARS = 120;

const MAX_PLACEHOLDER_CHARS = 80;

const TRUNCATED = "\n[Content truncated]\n";

const INITIAL_THREAD_TITLE_PROMPT = `Generate a title that will help the user recognize this Cairn thread weeks later.
Return JSON with keys title and needsRefinement.
Set needsRefinement to true only if the subject is still unknown, such as an unresolved link, "fix this", or an unexplained attachment. Otherwise set it to false.

Before answering, silently reduce the request to:
- Subject: What system, feature, or problem is this really about?
- Outcome: What does the user ultimately want to understand or change?
- Incidental instructions: What only describes how the agent should do the work?

Title the subject and outcome. Discard incidental instructions.

Editorial rules:
- 3-8 words, fewer than 40 characters.
- Use a compact noun phrase or clear action phrase.
- Capture the umbrella goal when the request lists several symptoms or steps.
- Name the product change, not the mock, plan, report, branch, or PR used to produce it.
- Models, subagents, tools, output formats, and monitoring instructions do not belong in the title unless they are themselves the topic.
- For reviews, name what is being reviewed and the relevant concern. Avoid generic titles such as "Review PR 123" when linked or attached context reveals the subject.
- For research, name the question domain rather than the requested research process.
- Do not claim the work is complete.
- Do not copy and truncate the user's message.
- Avoid project names already visible in the UI, quotes, labels, filler, and trailing punctuation.
- Use attached images as primary context for UI issues.
- When a URL or attachment is the only source of the subject, use available tools to inspect it directly.
- Local git history is not evidence of what a linked PR or issue is about. Never title the thread after branch names, commit messages, or merged commits found in the checkout.
- If a linked PR or issue cannot be read, fall back to the user's stated action plus its number, such as "Take Over PR 8588". This is the one case where a PR or issue number belongs in the title.`;

const TitleAnswer = Schema.Struct({ title: Schema.String });

export const limitTitleMessage = (text: string, budget: number) => {
  if (text.length <= budget) {
    return text;
  }

  if (budget <= TRUNCATED.length) {
    return "";
  }

  const available = budget - TRUNCATED.length;
  const head = Math.ceil(available / 2);
  const tailLength = available - head;

  return `${text.slice(0, head)}${TRUNCATED}${tailLength > 0 ? text.slice(-tailLength) : ""}`;
};

export const buildThreadTitlePrompt = (message: string) =>
  `${INITIAL_THREAD_TITLE_PROMPT}\n\nUser message:\n${limitTitleMessage(message, 8000)}`;

export const sanitizeThreadTitle = (raw: string): Option.Option<string> => {
  const normalized = (raw.trim().split(/\r?\n/u)[0] ?? "")
    .trim()
    .replaceAll(/^['"`]+|['"`]+$/gu, "")
    .trim()
    .replaceAll(/\s+/gu, " ");

  if (normalized.length === 0) {
    return Option.none();
  }

  return Option.some(
    normalized.length <= MAX_THREAD_TITLE_CHARS
      ? normalized
      : `${normalized.slice(0, MAX_THREAD_TITLE_CHARS - 3).trimEnd()}...`
  );
};

export const placeholderTitle = (message: string) =>
  Option.getOrElse(
    Option.map(sanitizeThreadTitle(message), (line) =>
      line.length <= MAX_PLACEHOLDER_CHARS
        ? line
        : `${line.slice(0, MAX_PLACEHOLDER_CHARS - 3).trimEnd()}...`
    ),
    () => DEFAULT_THREAD_TITLE
  );

export class ThreadTitles extends Context.Service<
  ThreadTitles,
  {
    generate(
      threadId: ThreadId,
      message: string
    ): Effect.Effect<Option.Option<string>>;
  }
>()("cairn/server/threads/ThreadTitles") {
  static readonly layerNoDeps = Layer.effect(
    ThreadTitles,
    Effect.gen(function* () {
      const model = yield* TitleModel;

      const generate = Effect.fn("ThreadTitles.generate")(function* (
        threadId: ThreadId,
        message: string
      ) {
        if (message.trim() === "") {
          return Option.none<string>();
        }

        const answer = yield* model.complete(buildThreadTitlePrompt(message), {
          source: "thread-title",
          key: threadId,
          threadId: Option.some(threadId),
        });

        return Option.flatMap(answer, (text) =>
          Option.flatMap(
            Option.map(
              decodeJsonAnswer(TitleAnswer, text),
              (decoded) => decoded.title
            ),
            sanitizeThreadTitle
          )
        );
      });

      return ThreadTitles.of({ generate });
    })
  );
}
