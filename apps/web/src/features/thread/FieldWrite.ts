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

const writeInto = (
  field: HTMLTextAreaElement,
  before: string,
  after: string,
  selection: TextSelection
): boolean => {
  if (field.value !== before && field.value !== after) {
    return false;
  }

  if (field.ownerDocument.activeElement !== field) {
    field.focus({ preventScroll: true });
  }

  const edit = replacementEdit(field.value, after, selection);
  const native =
    edit.from === edit.to && edit.insert === ""
      ? true
      : insertedNatively(field, edit);

  if (field.value !== after) {
    field.setRangeText(after, 0, field.value.length, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  field.setSelectionRange(selection.start, selection.end);

  return native && field.value === after;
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
