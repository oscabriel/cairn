// Scene tests for a code block in the streaming message, with a highlighter stub that counts what it
// tokenizes: a fence still growing stays plain and costs nothing; a short one is tokenized once
// when it closes, and the commit reuses it; a long one is tokenized once, a slice at a time, by its
// Mount after the message commits, drawn as far as the slices have gone, and never tokenized in one
// go by a render.

import { onlyIf } from "@cairn/client-logic/OnlyIf";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Schema, Stream } from "effect";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { beforeEach } from "vitest";

import { LoadHighlighting } from "../Command.ts";
import { Message } from "../Message.ts";
import { setHighlighter, SLICE_CHARS, sliceTokens } from "./Highlight.ts";
import type { Highlighter } from "./Highlight.ts";
import { markdownView } from "./View.ts";

const FRAMES = 200;

const tokenized: Array<string> = [];

const linesTokenized = (): number =>
  tokenized.reduce((sum, code) => sum + code.split("\n").length, 0);

const countingHighlighter: Highlighter = {
  getLoadedLanguages: () => ["typescript"],
  codeToTokens: (code) => {
    tokenized.push(code);

    return {
      tokens: code.split("\n").map((line) => [
        {
          content: line,
          offset: 0,
          htmlStyle: { "--shiki-light": "#0550ae", "--shiki-dark": "#79c0ff" },
        },
      ]),
    };
  },
};

/** The first `count` lines of a fence named `name`; each name gives its own cache entries. */
const fenceCode = (name: string, count: number): string =>
  Array.from(
    { length: count },
    (_, line) =>
      `export const ${name}${String(line)} = (value: number): number => value * ${String(line)};`
  ).join("\n");

/** The streaming reply: a fence growing to `lines` lines over `FRAMES` frames. */
interface Reply {
  readonly name: string;
  readonly lines: number;
  readonly frame: number;
  readonly closed: boolean;
  readonly streaming: boolean;
}

/** The reply after `frame` of `FRAMES` frames: a TS fence whose lines grow to `reply.lines`. */
const textOf = (reply: Reply): string =>
  [
    "Here is the module:",
    "",
    "```ts",
    fenceCode(reply.name, Math.ceil((reply.lines * reply.frame) / FRAMES)),
    ...onlyIf(reply.closed, "```", "", "Done."),
  ].join("\n");

const ReplyProps = Schema.Struct({
  text: Schema.String,
  streaming: Schema.Boolean,
});

type ReplyProps = typeof ReplyProps.Type;

const propsOf = (reply: Reply): ReplyProps => ({
  text: textOf(reply),
  streaming: reply.streaming,
});

/** The message's markdown alone, its grammar loaded, as the transcript draws it. */
const ReplyView = Html.component({
  name: "Reply",
  props: ReplyProps,
  model: Schema.Struct({}),
  message: Message,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    markdownView(
      {
        h,
        rowId: "reply",
        highlightedLanguages: ["typescript"],
        copiedRowId: Option.none(),
      },
      h.props.text,
      h.props.streaming
    ),
});

const streaming = (name: string, lines: number): Reply => ({
  name,
  lines,
  frame: 1,
  closed: false,
  streaming: true,
});

const plainMount = LoadHighlighting({
  language: "typescript",
  code: Option.none(),
});

const slicedMount = (code: string) =>
  LoadHighlighting({ language: "typescript", code: Option.some(code) });

const code = Locator.inside(
  Locator.attr("data-slot", "code-block"),
  Locator.tag("code")
);

/** A scene of `reply`, its block's grammar mount acknowledged. */
const sceneOf = (reply: Reply) =>
  Effect.map(HtmlScene.make(ReplyView, propsOf(reply)), (scene) =>
    scene.expectMount(plainMount)
  );

/** Every frame after the first, as the reply streams in. */
const grow = <S extends { readonly props: (next: ReplyProps) => S }>(
  scene: S,
  reply: Reply
): S => {
  let grown = scene;

  for (let frame = 2; frame <= FRAMES; frame += 1) {
    grown = grown.props(propsOf({ ...reply, frame }));
  }

  return grown;
};

const textIn = (scene: {
  readonly get: (locator: Locator.Locator) => Locator.Node;
}) => Locator.textOf(scene.get(code));

describe("a code block in the streaming message", () => {
  beforeEach(() => {
    tokenized.length = 0;
    setHighlighter(countingHighlighter);
  });

  it.live(
    "stays plain through 200 frames of a 300-line fence, then is tokenized once, in slices, at commit",
    () =>
      Effect.gen(function* () {
        const grown = streaming("grown", 300);
        const done: Reply = { ...grown, frame: FRAMES, streaming: false };
        const code300 = fenceCode("grown", 300);

        const first = yield* sceneOf(grown);

        grow(first, grown)
          .expect(code)
          .toHaveAttribute("data-highlighted", "false");

        assert.strictEqual(tokenized.length, 0);

        first
          .props(propsOf(done))
          .expectMount(slicedMount(code300))
          .expect(code)
          .toHaveAttribute("data-highlighted", "false");

        assert.strictEqual(tokenized.length, 0);

        // What the block's Mount does once the message has committed: one slice, then (as after an
        // unmount and a new mount) the rest, going on from where the first stopped.
        const sliced = yield* Stream.runCollect(
          Stream.take(sliceTokens(code300, "typescript"), 1)
        );

        assert.strictEqual(tokenized.length, 1);

        const partly = yield* sceneOf({ ...grown, frame: FRAMES });

        partly
          .props(propsOf(done))
          .expectMount(slicedMount(code300))
          .expect(code)
          .toHaveAttribute("data-highlighted", "partly");

        assert.strictEqual(textIn(partly), code300);

        const rest = yield* Stream.runCollect(
          sliceTokens(code300, "typescript")
        );

        assert.deepStrictEqual([...sliced, ...rest].at(-1), 300);
        assert.strictEqual(linesTokenized(), 300);
        assert.isAbove(tokenized.length, 2);
        assert.isTrue(tokenized.every((slice) => slice.length <= SLICE_CHARS));

        const slices = tokenized.length;

        const whole = yield* sceneOf({ ...grown, frame: FRAMES });

        whole
          .props(propsOf(done))
          .expectMount(slicedMount(code300))
          .expect(code)
          .toHaveAttribute("data-highlighted", "true");

        assert.strictEqual(textIn(whole), code300);

        const again = yield* Stream.runCollect(
          sliceTokens(code300, "typescript")
        );

        assert.strictEqual(again.length, 0);
        assert.strictEqual(tokenized.length, slices);
      })
  );

  it.effect(
    "is tokenized once when a short fence closes, and the commit reuses it",
    () =>
      Effect.gen(function* () {
        assert.isAtMost(fenceCode("short", 10).length, SLICE_CHARS);

        const short = streaming("short", 10);
        const closed: Reply = { ...short, frame: FRAMES, closed: true };

        const scene = yield* sceneOf(short);

        grow(scene, short)
          .expect(code)
          .toHaveAttribute("data-highlighted", "false")
          .props(propsOf(closed))
          .expect(code)
          .toHaveAttribute("data-highlighted", "true")
          .props(propsOf({ ...closed, streaming: false }))
          .expect(code)
          .toHaveAttribute("data-highlighted", "true");

        assert.deepStrictEqual(tokenized, [fenceCode("short", 10)]);
      })
  );
});
