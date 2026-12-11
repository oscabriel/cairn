import { Effect, Option, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { GrammarName, loadedGrammar, loadGrammar } from "./GrammarLoader.ts";
import { grammarOf, highlightFence } from "./SyntaxHighlight.ts";
import type { HighlightLine } from "./SyntaxHighlight.ts";

export const HighlightedCodeProps = Schema.Struct({
  text: Schema.String,
  fence: Schema.String,
  streaming: Schema.Boolean,
});

export type HighlightedCodeProps = typeof HighlightedCodeProps.Type;

export interface HighlightedCodeParts {
  readonly lines: ReadonlyArray<HighlightLine>;
}

export const HighlightedCodeMessage = UiSchema.TaggedEnum({
  LoadedGrammar: {},
});

export const LoadGrammar = Command.make(
  "LoadGrammar",
  { args: { grammar: GrammarName } },
  ({ grammar }) =>
    loadGrammar(grammar).pipe(
      Effect.as(HighlightedCodeMessage.LoadedGrammar()),
      Effect.catchTag("GrammarUnavailable", (unavailable) =>
        Effect.logWarning(
          `LoadGrammar could not load the ${unavailable.grammar} grammar, so its code blocks keep the built-in highlighting.`,
          unavailable.cause
        ).pipe(Effect.as(Component.noop))
      )
    )
);

export const HighlightedCode = Html.component({
  name: "HighlightedCode",
  props: HighlightedCodeProps,
  model: Schema.Struct({ grammarLoaded: Schema.Boolean }),
  message: HighlightedCodeMessage,
  restore: false,
}).make({
  init: ($) =>
    Option.match(grammarOf($.props.fence), {
      onNone: () => $.set({ grammarLoaded: false }),
      onSome: (grammar) =>
        Option.isSome(loadedGrammar(grammar))
          ? $.set({ grammarLoaded: true })
          : $.set({ grammarLoaded: false }).run(LoadGrammar.make({ grammar })),
    }),
  update: {
    LoadedGrammar: ($) => $.evolve({ grammarLoaded: true }),
  },
  parts: (p, model): HighlightedCodeParts => ({
    lines: highlightFence(
      p.props.text,
      p.props.fence,
      model.grammarLoaded && !p.props.streaming
    ),
  }),
});
