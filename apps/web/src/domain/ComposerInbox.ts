import type { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { AttachmentRef } from "@cairn/domain/Types";
import {
  Context,
  Effect,
  HashMap,
  Layer,
  Option,
  Queue,
  Schema,
  Stream,
  SynchronizedRef,
} from "effect";
import { Command } from "effect/ui";

import { joinedDraft } from "./DraftStore.ts";
import type { Draft } from "./DraftStore.ts";

export const threadComposerScope = (threadId: ThreadId): string => threadId;

export const heroComposerScope = (projectId: ProjectId): string =>
  `hero-${projectId}`;

export const InsertPlacement = Schema.Literals(["append", "replaceText"]);

export type InsertPlacement = typeof InsertPlacement.Type;

export const ComposerInsert = Schema.Struct({
  text: Schema.String,
  attachments: Schema.Array(AttachmentRef),
  files: Schema.Array(Schema.instanceOf(File)),
  placement: InsertPlacement,
});

export type ComposerInsert = typeof ComposerInsert.Type;

export const REPLY_QUOTE_CHARS = 300;

const LINE_BREAKS = /\r\n?/gu;

const LEADING_BLANK_LINES = /^(?:[ \t]*\n)+/u;

const blockOf = (text: string): string =>
  text.replaceAll(LINE_BREAKS, "\n").replace(LEADING_BLANK_LINES, "").trimEnd();

export const quotedMarkdown = (text: string): string => {
  const block = blockOf(text);

  return block === ""
    ? ""
    : block
        .split("\n")
        .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
        .join("\n");
};

const FENCE = /^\s*(?:```|~~~)/u;

const paragraphsOf = (block: string): ReadonlyArray<string> => {
  const paragraphs: Array<string> = [];
  let lines: Array<string> = [];
  let fenced = false;

  for (const line of block.split("\n")) {
    if (FENCE.test(line)) {
      fenced = !fenced;
    }

    if (!fenced && line.trim() === "") {
      if (lines.length > 0) {
        paragraphs.push(lines.join("\n"));
        lines = [];
      }
    } else {
      lines.push(line);
    }
  }

  if (lines.length > 0) {
    paragraphs.push(lines.join("\n"));
  }

  return paragraphs;
};

const openingOf = (text: string, limit: number): string => {
  const paragraphs = paragraphsOf(blockOf(text));
  const kept: Array<string> = [];
  let used = 0;

  for (const paragraph of paragraphs) {
    if (kept.length > 0 && used + paragraph.length > limit) {
      break;
    }

    kept.push(paragraph);
    used += paragraph.length + 2;
  }

  const opening = kept.join("\n\n");

  if (opening.length <= limit) {
    return kept.length === paragraphs.length ? opening : `${opening}\n\n…`;
  }

  const cut = opening.slice(0, limit);
  const boundary = Math.max(cut.lastIndexOf(" "), cut.lastIndexOf("\n"));

  return `${boundary > 0 ? cut.slice(0, boundary) : cut} …`;
};

export const replyQuote = (text: string): string =>
  quotedMarkdown(openingOf(text, REPLY_QUOTE_CHARS));

export const quoteInsert = (quote: string): ComposerInsert => ({
  text: quote,
  attachments: [],
  files: [],
  placement: "append",
});

export const receivedDraft = (
  current: Draft,
  insert: ComposerInsert
): Draft => {
  const base: Draft =
    insert.placement === "append"
      ? current
      : { text: "", attachments: current.attachments };
  const { attachments } = joinedDraft(base, insert);
  const added = blockOf(insert.text);

  if (added === "") {
    return { text: base.text, attachments };
  }

  const held = base.text.trimEnd();

  return {
    text: held === "" ? `${added}\n\n` : `${held}\n\n${added}\n\n`,
    attachments,
  };
};

export class ComposerInbox extends Context.Service<
  ComposerInbox,
  {
    publish(scope: string, insert: ComposerInsert): Effect.Effect<void>;
    inserts(scope: string): Stream.Stream<ComposerInsert>;
  }
>()("cairn/web/domain/ComposerInbox") {
  static readonly layer = Layer.effect(
    ComposerInbox,
    Effect.gen(function* () {
      const boxes = yield* SynchronizedRef.make(
        HashMap.empty<string, Queue.Queue<ComposerInsert>>()
      );

      const boxOf = (scope: string) =>
        SynchronizedRef.modifyEffect(boxes, (held) =>
          Option.match(HashMap.get(held, scope), {
            onSome: (box) => Effect.succeed([box, held] as const),
            onNone: () =>
              Effect.map(
                Queue.unbounded<ComposerInsert>(),
                (box) => [box, HashMap.set(held, scope, box)] as const
              ),
          })
        );

      const publish = Effect.fn("ComposerInbox.publish")(function* (
        scope: string,
        insert: ComposerInsert
      ) {
        const box = yield* boxOf(scope);

        yield* Queue.offer(box, insert);
      });

      const inserts = (scope: string): Stream.Stream<ComposerInsert> =>
        Stream.unwrap(
          Effect.map(boxOf(scope), (box) =>
            Stream.fromEffectRepeat(Queue.take(box))
          )
        );

      return ComposerInbox.of({ publish, inserts });
    })
  );
}

export class PutInComposer extends Command.Service<PutInComposer>()(
  "cairn/web/PutInComposer",
  { args: { scope: Schema.String, insert: ComposerInsert } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const inbox = yield* ComposerInbox;

      return ({ insert, scope }) => inbox.publish(scope, insert);
    })
  );
}
