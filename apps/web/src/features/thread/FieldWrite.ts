import { Effect, Option, Predicate, Schema } from "effect";
import { Command, Renderer } from "effect/ui";

import { replacementEdit, TextSelection } from "./TextEditing.ts";
import type { TextEdit } from "./TextEditing.ts";

const insertedNatively = (field: HTMLTextAreaElement, edit: TextEdit) => {
  const document = field.ownerDocument;

  if (!Predicate.hasProperty(document, "execCommand")) {
    return false;
  }

  field.setSelectionRange(edit.from, edit.to);
  const command = edit.insert === "" ? "delete" : "insertText";

  // oxlint-disable-next-line typescript/no-deprecated
  return document.execCommand(command, false, edit.insert);
};

export interface FieldText {
  readonly text: string;
  readonly selection: TextSelection;
}

export const fieldTextOf = (
  current: string,
  before: string,
  after: string,
  selection: TextSelection
): Option.Option<FieldText> => {
  if (current === before || current === after) {
    return Option.some({ text: after, selection });
  }

  const edit = replacementEdit(before, after, selection);
  const head = before.slice(0, edit.from);
  const tail = before.slice(edit.to);
  const replaced = before.slice(edit.from, edit.to);
  const middle = current.slice(edit.from, current.length - tail.length);

  if (
    current.length < head.length + tail.length ||
    !current.startsWith(head) ||
    !current.endsWith(tail) ||
    !middle.startsWith(replaced)
  ) {
    return Option.none();
  }

  const typed = middle.slice(replaced.length);
  const edited = edit.from + edit.insert.length;
  const shifted = (position: number) =>
    position >= edited ? position + typed.length : position;

  return Option.some({
    text: `${head}${edit.insert}${typed}${tail}`,
    selection: {
      start: shifted(selection.start),
      end: shifted(selection.end),
    },
  });
};

export const writeInto = (
  field: HTMLTextAreaElement,
  before: string,
  after: string,
  selection: TextSelection
): boolean => {
  const target = fieldTextOf(field.value, before, after, selection);

  if (Option.isNone(target)) {
    return false;
  }

  const { text, selection: landed } = target.value;

  if (field.ownerDocument.activeElement !== field) {
    field.focus({ preventScroll: true });
  }

  const edit = replacementEdit(field.value, text, landed);
  const native =
    edit.from === edit.to && edit.insert === ""
      ? true
      : insertedNatively(field, edit);

  if (field.value !== text) {
    field.setRangeText(text, 0, field.value.length, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  field.setSelectionRange(landed.start, landed.end);

  return native && field.value === text;
};

export const WriteField = Command.make(
  "WriteField",
  {
    args: {
      ref: Renderer.Ref,
      before: Schema.String,
      after: Schema.String,
      selection: TextSelection,
    },
  },
  ({ ref, before, after, selection }) =>
    Effect.gen(function* () {
      const refs = yield* Renderer.Refs;
      const node = yield* refs.lookup(ref);

      return Option.match(node, {
        onNone: () => false,
        onSome: (field) =>
          field instanceof HTMLTextAreaElement
            ? writeInto(field, before, after, selection)
            : false,
      });
    })
);
