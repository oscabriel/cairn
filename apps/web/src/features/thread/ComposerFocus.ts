import { Duration, Effect, Option, Predicate, Queue, Stream } from "effect";

import { ComposerCollapseSetting } from "./ComposerFooter.ts";
import { pastedFile, pastesAsFile } from "./LongPaste.ts";

export const COARSE_POINTER = "(pointer: coarse)";

export const OPENING_FIELD_POLL = Duration.millis(50);

export const OPENING_FIELD_POLLS = 40;

const EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
].join(", ");

export const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest(EDITABLE_SELECTOR) !== null;

export const takesOpeningFocus = (
  active: Element | null,
  coarsePointer: boolean
): boolean => !coarsePointer && !isEditableTarget(active);

const fieldOf = (selector: string): Option.Option<HTMLTextAreaElement> =>
  Option.fromNullishOr(
    globalThis.document.querySelector<HTMLTextAreaElement>(selector)
  );

const drawnField = Effect.fnUntraced(function* (selector: string) {
  for (let poll = 0; poll < OPENING_FIELD_POLLS; poll += 1) {
    const field = fieldOf(selector);

    if (Option.isSome(field)) {
      return field;
    }

    yield* Effect.sleep(OPENING_FIELD_POLL);
  }

  return fieldOf(selector);
});

const isDrawn = (selector: string): boolean =>
  globalThis.document.querySelector(selector) !== null;

export const focusOpenedComposer = Effect.fnUntraced(function* (
  selector: string,
  heldBy: string
) {
  const field = yield* drawnField(selector);

  if (
    Option.isNone(field) ||
    isDrawn(heldBy) ||
    !takesOpeningFocus(
      globalThis.document.activeElement,
      globalThis.matchMedia(COARSE_POINTER).matches
    )
  ) {
    return false;
  }

  field.value.focus({ preventScroll: true });

  return true;
});

const restsCollapsed = Effect.gen(function* () {
  const setting = yield* ComposerCollapseSetting;

  return Option.getOrElse(yield* Stream.runHead(setting), () => false);
});

export const openingFocus = (
  selector: string,
  heldBy: string
): Stream.Stream<never> =>
  Stream.fromEffect(
    Effect.gen(function* () {
      if (yield* restsCollapsed) {
        return false;
      }

      return yield* focusOpenedComposer(selector, heldBy);
    })
  ).pipe(Stream.drain);

export interface StrayPaste {
  readonly text: string;
  readonly file: Option.Option<File>;
}

export const strayPasteOf = (
  event: ClipboardEvent,
  blocked: (target: EventTarget | null) => boolean,
  selector: string
): Option.Option<StrayPaste> => {
  const data = event.clipboardData;

  if (
    event.defaultPrevented ||
    data === null ||
    data.files.length > 0 ||
    isEditableTarget(event.target) ||
    isEditableTarget(globalThis.document.activeElement) ||
    blocked(event.target)
  ) {
    return Option.none();
  }

  const text = data.getData("text/plain");

  if (text === "") {
    return Option.none();
  }

  return Option.map(fieldOf(selector), (field) => ({
    text,
    file: pastesAsFile({
      text,
      draftLength: field.value.length,
      attachmentCount: 0,
      inFlight: false,
    })
      ? Option.some(pastedFile(text, []))
      : Option.none(),
  }));
};

export const strayPastes = <Msg>(
  selector: string,
  blocked: (target: EventTarget | null) => boolean,
  toMessage: (paste: StrayPaste) => Msg
): Stream.Stream<Msg> =>
  Stream.callback<Msg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();

        globalThis.document.addEventListener(
          "paste",
          (event) => {
            Option.match(strayPasteOf(event, blocked, selector), {
              onNone: () => {},
              onSome: (paste) => {
                event.preventDefault();
                Queue.offerUnsafe(queue, toMessage(paste));
              },
            });
          },
          { signal: controller.signal }
        );

        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          controller.abort();
        })
    )
  );

export const pasteAtEnd = (selector: string, text: string): boolean =>
  Option.match(fieldOf(selector), {
    onNone: () => false,
    onSome: (field) => {
      const end = field.value.length;
      const document = field.ownerDocument;

      field.focus({ preventScroll: true });
      field.setSelectionRange(end, end);

      if (
        Predicate.hasProperty(document, "execCommand") &&
        // oxlint-disable-next-line typescript/no-deprecated
        document.execCommand("insertText", false, text)
      ) {
        return true;
      }

      field.setRangeText(text, end, end, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));

      return true;
    },
  });
