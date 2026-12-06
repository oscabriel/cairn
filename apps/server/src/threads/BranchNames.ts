import type { ThreadId } from "@cairn/protocol/Ids";
import { Context, Effect, Layer, Option, Schema } from "effect";

import { sanitizeBranchFragment } from "../projects/Worktrees.ts";
import { decodeJsonAnswer, TitleModel } from "./TitleModel.ts";

const limitSection = (value: string, maxChars: number) =>
  value.length <= maxChars
    ? value
    : `${value.slice(0, maxChars)}\n\n[truncated]`;

const BranchAnswer = Schema.Struct({ branch: Schema.String });

export const buildBranchNamePrompt = (message: string) =>
  [
    "You generate concise git branch names.",
    "Return a JSON object with key: branch.",
    "Rules:",
    "- Branch should describe the requested work from the user message.",
    "- Return a valid Git branch name without spaces.",
    "- Keep it short and specific (2-6 words), in lowercase with hyphen-separated words.",
    "- Return only the descriptive branch fragment, without a prefix or namespace. The application adds the configured prefix.",
    "- If images are attached, use them as primary context for visual/UI issues.",
    "",
    "User message:",
    limitSection(message, 8000),
  ].join("\n");

export const slugBranchName = (message: string) =>
  sanitizeBranchFragment(
    message
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter((word) => word.length > 0)
      .slice(0, 5)
      .join("-")
  );

export class BranchNames extends Context.Service<
  BranchNames,
  {
    generate(threadId: ThreadId, message: string): Effect.Effect<string>;
  }
>()("cairn/server/threads/BranchNames") {
  static readonly layerNoDeps = Layer.effect(
    BranchNames,
    Effect.gen(function* () {
      const model = yield* TitleModel;

      const generate = Effect.fn("BranchNames.generate")(function* (
        threadId: ThreadId,
        message: string
      ) {
        const answer = yield* model.complete(buildBranchNamePrompt(message), {
          source: "branch-name",
          key: threadId,
          threadId: Option.some(threadId),
        });

        const fromModel = Option.flatMap(answer, (text) =>
          Option.map(decodeJsonAnswer(BranchAnswer, text), (decoded) =>
            decoded.branch.trim()
          )
        ).pipe(Option.filter((branch) => branch !== ""));

        return Option.match(fromModel, {
          onNone: () => slugBranchName(message),
          onSome: sanitizeBranchFragment,
        });
      });

      return BranchNames.of({ generate });
    })
  );
}
