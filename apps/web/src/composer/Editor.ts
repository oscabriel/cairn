import {
  composerSubmissionIntentForKey,
  isImeCompositionKey,
  SendShortcut,
} from "@cairn/client-logic/ComposerLogic";
import type { ComposerKeyEvent } from "@cairn/client-logic/ComposerLogic";
import { isPasteAsTextShortcut } from "@cairn/client-logic/TextPaste";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { Command, Component, Mount } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Message } from "./Message.ts";
import type { MenuKey } from "./Message.ts";

export const EDITOR_TEST_ID = "composer-editor";

export const EDITOR_REF = Html.ref("ComposerEditor", "textarea");

const EDITOR_SELECTOR = `[data-testid="${EDITOR_TEST_ID}"]`;

export const EDITOR_PLACEHOLDER =
  "Ask for changes, send follow-ups, or attach images";

export interface EditorFlags {
  readonly menuOpen: boolean;
  readonly isDraft: boolean;
  readonly isRunning: boolean;
  readonly isMac: boolean;
  readonly softKeyboardOpen: boolean;
  readonly sendShortcut: SendShortcut;
}

const MENU_KEYS: ReadonlyArray<MenuKey> = [
  "ArrowUp",
  "ArrowDown",
  "Enter",
  "Tab",
  "Escape",
];

const isMenuKey = Schema.is(Schema.Literals(MENU_KEYS));

const isSendShortcut = Schema.is(SendShortcut);

const readFlags = (element: HTMLElement): EditorFlags => {
  const { dataset } = element;
  const shortcut = dataset.sendShortcut ?? "enter";

  return {
    menuOpen: dataset.menuOpen === "true",
    isDraft: dataset.draft === "true",
    isRunning: dataset.running === "true",
    isMac: dataset.mac === "true",
    softKeyboardOpen: dataset.softKeyboard === "true",
    sendShortcut: isSendShortcut(shortcut) ? shortcut : "enter",
  };
};

const keyEvent = (event: KeyboardEvent): ComposerKeyEvent => ({
  key: event.key,
  shiftKey: event.shiftKey,
  altKey: event.altKey,
  ctrlKey: event.ctrlKey,
  metaKey: event.metaKey,
  isComposing: event.isComposing || event.key === "Process",
  // oxlint-disable-next-line typescript/no-deprecated
  keyCode: event.keyCode,
  repeat: event.repeat,
});

const hasModifier = (event: KeyboardEvent) =>
  event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;

const keydownMessage = (
  element: HTMLTextAreaElement,
  event: KeyboardEvent
): Option.Option<readonly [EditorMessage, boolean]> => {
  const key = keyEvent(event);

  if (isImeCompositionKey(key)) {
    return Option.none();
  }

  const flags = readFlags(element);

  if (flags.menuOpen && !hasModifier(event) && isMenuKey(event.key)) {
    return Option.some([Message.PressedMenuKey({ key: event.key }), true]);
  }

  const intent = composerSubmissionIntentForKey(key, {
    isMac: flags.isMac,
    isSoftwareKeyboardOpen: flags.softKeyboardOpen,
    isDraftThread: flags.isDraft,
    isRunning: flags.isRunning,
    sendShortcut: flags.sendShortcut,
    prompt: element.value,
  });

  if (Option.isSome(intent)) {
    return Option.some([
      Message.PressedSubmitKey({ intent: intent.value }),
      true,
    ]);
  }

  const collapsed = element.selectionStart === element.selectionEnd;

  if (event.key === "ArrowUp" && !hasModifier(event) && collapsed) {
    const onFirstLine = !element.value
      .slice(0, element.selectionStart)
      .includes("\n");

    return onFirstLine
      ? Option.some([
          Message.PressedHistoryKey({ direction: "backward" }),
          false,
        ])
      : Option.none();
  }

  if (event.key === "ArrowDown" && !hasModifier(event) && collapsed) {
    const onLastLine = !element.value
      .slice(element.selectionEnd)
      .includes("\n");

    return onLastLine
      ? Option.some([
          Message.PressedHistoryKey({ direction: "forward" }),
          false,
        ])
      : Option.none();
  }

  return Option.none();
};

export type EditorMessage =
  | typeof Message.cases.ChangedSelection.Type
  | typeof Message.cases.PressedSubmitKey.Type
  | typeof Message.cases.PressedMenuKey.Type
  | typeof Message.cases.PressedHistoryKey.Type
  | typeof Message.cases.FocusedEditor.Type
  | typeof Message.cases.BlurredEditor.Type;

const PASTE_AS_TEXT_WINDOW_MS = 1000;

export const editorInput = (
  element: HTMLElement
): Stream.Stream<EditorMessage> =>
  Stream.callback<EditorMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listeners: Array<readonly [string, (event: Event) => void]> = [];

        let last = { start: -1, end: -1 };

        let pressing = false;
        let blurWaiting = false;
        let blurTimeout: ReturnType<typeof setTimeout> | undefined;

        const endPress = () => {
          pressing = false;

          if (!blurWaiting) {
            return;
          }

          blurWaiting = false;
          blurTimeout = setTimeout(() => {
            if (document.activeElement !== element) {
              Queue.offerUnsafe(queue, Message.BlurredEditor());
            }
          }, 0);
        };

        const pressListeners: ReadonlyArray<
          readonly [string, (event: Event) => void]
        > = [
          [
            "pointerdown",
            () => {
              pressing = true;
            },
          ],
          ["pointerup", endPress],
          ["pointercancel", endPress],
        ];

        if (element instanceof HTMLTextAreaElement) {
          const reportSelection = () => {
            const current = {
              start: element.selectionStart,
              end: element.selectionEnd,
            };

            if (current.start !== last.start || current.end !== last.end) {
              last = current;
              Queue.offerUnsafe(queue, Message.ChangedSelection(current));
            }
          };

          const onKeyDown = (event: Event) => {
            if (!(event instanceof KeyboardEvent)) {
              return;
            }

            if (isPasteAsTextShortcut(event, readFlags(element).isMac)) {
              element.dataset.pasteAsTextUntil = String(
                event.timeStamp + PASTE_AS_TEXT_WINDOW_MS
              );

              return;
            }

            const decided = keydownMessage(element, event);

            if (Option.isSome(decided)) {
              const [message, prevent] = decided.value;

              if (prevent) {
                event.preventDefault();
              }

              Queue.offerUnsafe(queue, message);
            }
          };

          listeners.push(
            ["input", reportSelection],
            ["select", reportSelection],
            ["keyup", reportSelection],
            ["pointerup", reportSelection],
            ["keydown", onKeyDown],
            [
              "focus",
              () => {
                blurWaiting = false;
                Queue.offerUnsafe(queue, Message.FocusedEditor());
              },
            ],
            [
              "blur",
              () => {
                if (pressing) {
                  blurWaiting = true;

                  return;
                }

                Queue.offerUnsafe(queue, Message.BlurredEditor());
              },
            ]
          );

          for (const [type, listener] of listeners) {
            element.addEventListener(type, listener);
          }

          for (const [type, listener] of pressListeners) {
            window.addEventListener(type, listener, { capture: true });
          }
        }

        return { listeners, pressListeners, blurTimeout: () => blurTimeout };
      }),
      ({ blurTimeout: pendingBlur, listeners, pressListeners }) =>
        Effect.sync(() => {
          clearTimeout(pendingBlur());

          for (const [type, listener] of listeners) {
            element.removeEventListener(type, listener);
          }

          for (const [type, listener] of pressListeners) {
            window.removeEventListener(type, listener, { capture: true });
          }
        })
    ).pipe(Effect.flatMap(() => Effect.never))
  );

export const ComposerInput = Mount.makeStream(
  "ComposerInput",
  {},
  (element: HTMLElement) => editorInput(element)
);

const liveEditor = Effect.sync(() =>
  Option.fromNullishOr(
    document.querySelector<HTMLTextAreaElement>(EDITOR_SELECTOR)
  )
);

export const SetEditorValue = Command.make(
  "cairn/composer/SetEditorValue",
  { args: { value: Schema.String, cursor: Schema.Int } },
  ({ cursor, value }) =>
    Effect.map(liveEditor, (editor) => {
      Option.map(editor, (element) => {
        if (element.value !== value) {
          element.value = value;
        }

        element.focus();
        element.setSelectionRange(cursor, cursor);
      });

      return Component.noop;
    })
);

export const focusEditor = () =>
  HtmlCommand.focus(EDITOR_REF, () => Component.noop);

const COARSE_LINE_PAD = "pointer-coarse:py-[calc((var(--hit-target)-1lh)/2)]";

const EDITOR_CLASS = `-m-1 block max-h-52 w-[calc(100%+--spacing(2))] resize-none overflow-y-auto p-1 whitespace-pre-wrap wrap-break-word bg-transparent leading-relaxed text-ink-1 focus:outline-none [field-sizing:content] pointer-coarse:my-0 ${COARSE_LINE_PAD}`;

export interface EditorInputs {
  readonly text: string;
  readonly placeholder: boolean;
  readonly flags: EditorFlags;
  readonly menuListId: Option.Option<string>;
  readonly activeOptionId: Option.Option<string>;
}

export const editorView = (
  inputs: EditorInputs,
  h: Html.H<Message>,
  autofocus = false
) =>
  h.div
    .class(
      "relative flow-root font-(family-name:--font-composer,var(--font-sans)) text-(length:--font-size-prompt,var(--text-sm)) max-sm:pointer-coarse:text-(length:--font-size-prompt-touch)"
    )
    .children(
      h.textarea
        .ref(EDITOR_REF)
        .attrs({
          "aria-label": "Message",
          "data-testid": EDITOR_TEST_ID,
          "data-menu-open": String(inputs.flags.menuOpen),
          "data-draft": String(inputs.flags.isDraft),
          "data-running": String(inputs.flags.isRunning),
          "data-mac": String(inputs.flags.isMac),
          "data-soft-keyboard": String(inputs.flags.softKeyboardOpen),
          "data-send-shortcut": inputs.flags.sendShortcut,
          "aria-autocomplete": "list",
          "aria-expanded": inputs.flags.menuOpen ? "true" : "false",
          "aria-controls": Option.getOrUndefined(inputs.menuListId),
          "aria-activedescendant": Option.getOrUndefined(inputs.activeOptionId),
          rows: "1",
          autofocus: autofocus ? "" : undefined,
        })
        .class(EDITOR_CLASS)
        .value(inputs.text)
        .on("input", ({ value }) => Message.ChangedDraft({ value }))
        .onMount(ComposerInput()),
      inputs.text === "" && inputs.placeholder
        ? h.div
            .attr("aria-hidden", "true")
            .class(
              `pointer-events-none absolute inset-0 truncate leading-relaxed text-ink-3 ${COARSE_LINE_PAD}`
            )
            .children(EDITOR_PLACEHOLDER)
        : null
    );
