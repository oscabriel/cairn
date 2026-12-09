import { Effect, Option, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { classNames, FOCUS_RING } from "../../kit/Classes.ts";
import type { MathSpan } from "./MathParse.ts";

export class MathTypesetUnavailable extends Schema.TaggedError<MathTypesetUnavailable>()(
  "MathTypesetUnavailable",
  { cause: Schema.Defect() }
) {}

const loadTypeset = Effect.tryPromise({
  try: async () => await import("./MathTypeset.ts"),
  catch: (cause) => new MathTypesetUnavailable({ cause }),
});

export const TypesetMath = Mount.make(
  "TypesetMath",
  { args: { tex: Schema.String, display: Schema.Boolean } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, ({ display, tex }) =>
      Effect.gen(function* () {
        const typeset = yield* loadTypeset;
        const html = typeset.typesetMath(tex, display);

        yield* Effect.sync(() => {
          node.innerHTML = Option.getOrElse(html, () => "");
        });
      }).pipe(
        Effect.catchTag("MathTypesetUnavailable", (unavailable) =>
          Effect.logWarning(
            "MathTypeset did not load, so formulas show their TeX as written.",
            unavailable.cause
          )
        )
      )
    ).pipe(Effect.as(Component.noop))
);

export const mathView = <Msg>(
  h: Html.H<Msg>,
  math: MathSpan,
  block: boolean
) => {
  const attributes = {
    role: "group" as const,
    tabindex: "0",
    "aria-label": math.display ? "Display equation" : "Inline equation",
    "data-slot": "markdown-math",
    "data-markdown-math": math.display ? "display" : "inline",
  };
  const className = classNames("chat-markdown-math", FOCUS_RING);
  const typeset = h.span
    .class("chat-markdown-math-typeset")
    .onMount(TypesetMath({ tex: math.tex, display: math.display }));
  const source = h.span
    .class("chat-markdown-math-source")
    .children(math.source);

  return block
    ? h.div.attrs(attributes).class(className).children(typeset, source)
    : h.span.attrs(attributes).class(className).children(typeset, source);
};
