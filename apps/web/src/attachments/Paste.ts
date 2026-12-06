import { shouldHandleAttachmentPaste } from "@cairn/client-logic/AttachmentFiles";
import { TURN_TEXT_MAX_CHARS } from "@cairn/client-logic/ComposerSubmission";
import {
  pastedTextDisposition,
  wouldTextPasteExceedLimit,
} from "@cairn/client-logic/TextPaste";
import { Array, Effect, Option, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

import { streamFromEventFilterMapPreventDefault } from "../dom/Events.ts";
import { Message } from "./Message.ts";

const EDITOR_SELECTOR = '[data-testid="composer-editor"]';

const COMPOSER_FORM_SELECTOR = "[data-chat-composer-form]";

const EDITABLE =
  'input,textarea,select,[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"]';

const PASTED_TEXT_NAME = "pasted-text.txt";

type PasteMessage =
  | ReturnType<typeof Message.PastedFiles>
  | ReturnType<typeof Message.PastedText>;

const clipboardFiles = (event: ClipboardEvent): ReadonlyArray<File> =>
  Array.fromIterable(event.clipboardData?.files ?? []);

const plainTextOf = (event: ClipboardEvent): string =>
  event.clipboardData?.getData("text/plain") ?? "";

const claimedFiles = (
  event: ClipboardEvent
): Option.Option<ReadonlyArray<File>> => {
  const files = clipboardFiles(event);

  return shouldHandleAttachmentPaste({ files, plainText: plainTextOf(event) })
    ? Option.some(files)
    : Option.none();
};

const foldedText = (
  event: ClipboardEvent,
  editor: HTMLTextAreaElement
): Option.Option<File> => {
  const text = plainTextOf(event);
  const bypassUntil = Number(editor.dataset.pasteAsTextUntil ?? Number.NaN);

  const disposition = pastedTextDisposition({
    text,
    canAttach: true,
    bypassAutoAttachment:
      Number.isFinite(bypassUntil) && event.timeStamp <= bypassUntil,
    wouldExceedInputLimit: wouldTextPasteExceedLimit(
      editor.value.length,
      { start: editor.selectionStart, end: editor.selectionEnd },
      text.length,
      TURN_TEXT_MAX_CHARS
    ),
  });

  return disposition === "attachment"
    ? Option.some(new File([text], PASTED_TEXT_NAME, { type: "text/plain" }))
    : Option.none();
};

const composerPaste = (
  form: Element,
  event: ClipboardEvent
): Option.Option<PasteMessage> => {
  if (event.defaultPrevented) {
    return Option.none();
  }

  const files = claimedFiles(event);

  if (Option.isSome(files)) {
    return Option.some(
      Message.PastedFiles({ files: files.value, pastedAt: event.timeStamp })
    );
  }

  const editor = form.querySelector(EDITOR_SELECTOR);

  const intoEditor =
    editor instanceof HTMLTextAreaElement &&
    event.target instanceof Node &&
    editor.contains(event.target);

  return intoEditor
    ? Option.map(foldedText(event, editor), (file) =>
        Message.PastedText({ file, pastedAt: event.timeStamp })
      )
    : Option.none();
};

export const AttachmentPaste = Mount.makeStream(
  "AttachmentPaste",
  {},
  (element: HTMLElement) =>
    Stream.callback<PasteMessage>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onPaste = (event: Event) => {
            if (!(event instanceof ClipboardEvent)) {
              return;
            }

            Option.map(composerPaste(element, event), (message) => {
              event.preventDefault();
              event.stopPropagation();
              Queue.offerUnsafe(queue, message);
            });
          };

          element.addEventListener("paste", onPaste);

          return onPaste;
        }),
        (onPaste) =>
          Effect.sync(() => {
            element.removeEventListener("paste", onPaste);
          })
      )
    )
);

const isInside = (event: Event, selector: string): boolean =>
  event
    .composedPath()
    .some(
      (target) => target instanceof Element && target.closest(selector) !== null
    );

export const documentPastes: Stream.Stream<PasteMessage> = Stream.suspend(() =>
  streamFromEventFilterMapPreventDefault({
    target: document,
    type: "paste",
    filterMapEvent: (event) => {
      if (
        event.defaultPrevented ||
        isInside(event, COMPOSER_FORM_SELECTOR) ||
        isInside(event, EDITABLE) ||
        document.querySelector(EDITOR_SELECTOR) === null
      ) {
        return Option.none();
      }

      return Option.map(claimedFiles(event), (files) =>
        Message.PastedFiles({ files, pastedAt: event.timeStamp })
      );
    },
  })
);
