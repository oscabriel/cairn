import { ThreadId } from "@cairn/domain/Ids";
import {
  Context,
  Duration,
  Effect,
  Option,
  Queue,
  Schema,
  Stream,
} from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import {
  PutInComposer,
  quotedMarkdown,
  quoteInsert,
  threadComposerScope,
} from "../../domain/ComposerInbox.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { Icon } from "../../kit/Icons.ts";
import { CopyText } from "../../queries/ClientCommands.ts";

export const SelectionSpot = Schema.Struct({
  text: Schema.String,
  top: Schema.Finite,
  bottom: Schema.Finite,
  left: Schema.Finite,
  right: Schema.Finite,
  areaTop: Schema.Finite,
  areaBottom: Schema.Finite,
  viewportWidth: Schema.Finite,
  touch: Schema.Boolean,
});

export type SelectionSpot = typeof SelectionSpot.Type;

export const SelectionToolbarMessage = UiSchema.TaggedEnum({
  Selected: { spot: Schema.Option(SelectionSpot) },
  Pressed: {},
  Released: { spot: Schema.Option(SelectionSpot) },
  Moved: {},
  Settled: { spot: Schema.Option(SelectionSpot) },
  PressedEscape: {},
  ClickedQuote: {},
  ClickedCopy: {},
  Copied: {},
  FailedCopy: {},
  Ignored: {},
});

export type SelectionToolbarMessage = typeof SelectionToolbarMessage.Type;

const TOOLBAR_SLOT = "selection-toolbar";

const REPLY_ROW = '[data-role="assistant"]';

const OFF_LIMITS = [
  "button",
  "input",
  "textarea",
  "select",
  "[contenteditable]",
  "form",
  '[data-slot="composer"]',
  '[data-slot="side-panel"]',
  '[data-slot="thread-panel"]',
  '[data-slot="approval-card"]',
  '[data-slot="descendant-request"]',
  `[data-slot="${TOOLBAR_SLOT}"]`,
  ".chat-markdown-codeblock-header",
  ".chat-markdown-table-actions",
].join(", ");

const elementOf = (node: Node | null): Option.Option<Element> =>
  node instanceof Element
    ? Option.some(node)
    : Option.fromNullishOr(node?.parentElement);

const replyRowOf = (node: Node | null): Option.Option<Element> =>
  Option.flatMap(elementOf(node), (element) =>
    element.closest(OFF_LIMITS) === null
      ? Option.fromNullishOr(element.closest(REPLY_ROW))
      : Option.none()
  );

const TYPING_FIELD = "input, textarea, select, [contenteditable]";

const isTyping = (): boolean =>
  Option.exists(
    Option.fromNullishOr(globalThis.document.activeElement),
    (focused) => focused.matches(TYPING_FIELD)
  );

interface ReplySelection {
  readonly row: Element;
  readonly text: string;
  readonly range: Range;
}

const replySelectionOf = (
  selection: Selection | null
): Option.Option<ReplySelection> => {
  if (
    selection === null ||
    selection.rangeCount === 0 ||
    selection.isCollapsed ||
    isTyping()
  ) {
    return Option.none();
  }

  const start = replyRowOf(selection.anchorNode);
  const end = replyRowOf(selection.focusNode);
  const text = selection.toString();

  return Option.isSome(start) &&
    Option.isSome(end) &&
    start.value === end.value &&
    text.trim() !== ""
    ? Option.some({ row: start.value, text, range: selection.getRangeAt(0) })
    : Option.none();
};

export const replySelectionText = (
  selection: Selection | null
): Option.Option<string> =>
  Option.map(replySelectionOf(selection), (found) => found.text);

const SCROLLING = new Set(["auto", "scroll"]);

const scrollerOf = (element: Element): Option.Option<Element> => {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    if (SCROLLING.has(globalThis.getComputedStyle(at).overflowY)) {
      return Option.some(at);
    }
  }

  return Option.none();
};

const COARSE_POINTER = "(pointer: coarse)";

const spotOf = ({ range, row, text }: ReplySelection) => {
  const rect = range.getBoundingClientRect();
  const height = globalThis.innerHeight;
  const area = Option.match(scrollerOf(row), {
    onNone: () => ({ top: 0, bottom: height }),
    onSome: (scroller) => {
      const bounds = scroller.getBoundingClientRect();

      return {
        top: Math.max(bounds.top, 0),
        bottom: Math.min(bounds.bottom, height),
      };
    },
  });

  return rect.bottom <= area.top || rect.top >= area.bottom
    ? Option.none()
    : Option.some<SelectionSpot>({
        text,
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        areaTop: area.top,
        areaBottom: area.bottom,
        viewportWidth: globalThis.innerWidth,
        touch: globalThis.matchMedia(COARSE_POINTER).matches,
      });
};

const readSpot = (): Option.Option<SelectionSpot> =>
  Option.flatMap(replySelectionOf(globalThis.getSelection()), spotOf);

const isOnToolbar = (event: Event): boolean =>
  event.target instanceof Element &&
  event.target.closest(`[data-slot="${TOOLBAR_SLOT}"]`) !== null;

export const SELECTION_SETTLE = Duration.millis(180);

export const MOVE_SETTLE = Duration.millis(150);

const presses: Stream.Stream<SelectionToolbarMessage> =
  Stream.callback<SelectionToolbarMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const options = { capture: true, signal: controller.signal };
        const listen = (
          name: "pointerdown" | "pointerup" | "pointercancel",
          message: () => SelectionToolbarMessage
        ) => {
          globalThis.document.addEventListener(
            name,
            (event) => {
              if (event.isPrimary && !isOnToolbar(event)) {
                Queue.offerUnsafe(queue, message());
              }
            },
            options
          );
        };

        listen("pointerdown", () => SelectionToolbarMessage.Pressed());
        listen("pointerup", () =>
          SelectionToolbarMessage.Released({ spot: readSpot() })
        );
        listen("pointercancel", () =>
          SelectionToolbarMessage.Released({ spot: readSpot() })
        );

        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          controller.abort();
        })
    )
  );

export const observeReplySelections: Stream.Stream<SelectionToolbarMessage> =
  Stream.suspend(() =>
    Stream.merge(
      Stream.fromEventListener(globalThis.document, "selectionchange").pipe(
        Stream.debounce(SELECTION_SETTLE),
        Stream.map(() => SelectionToolbarMessage.Selected({ spot: readSpot() }))
      ),
      presses
    )
  );

const moves = (): Stream.Stream<unknown> =>
  Stream.merge(
    Stream.fromEventListener(globalThis.document, "scroll", { capture: true }),
    Stream.fromEventListener(globalThis, "resize")
  );

export const observeSelectionMoves: Stream.Stream<SelectionToolbarMessage> =
  Stream.suspend(() =>
    Stream.merge(
      moves().pipe(Stream.map(() => SelectionToolbarMessage.Moved())),
      moves().pipe(
        Stream.debounce(MOVE_SETTLE),
        Stream.map(() => SelectionToolbarMessage.Settled({ spot: readSpot() }))
      )
    )
  );

const FINE_POINTER = "(any-pointer: fine)";

export const offersSelectionToolbar = (
  matches: (query: string) => boolean
): boolean => matches(FINE_POINTER);

const offeredHere = (): boolean =>
  "document" in globalThis &&
  offersSelectionToolbar((query) => globalThis.matchMedia(query).matches);

export const ReplySelections = Context.Reference<
  Stream.Stream<SelectionToolbarMessage>
>("cairn/web/features/thread/ReplySelections", {
  defaultValue: () => (offeredHere() ? observeReplySelections : Stream.never),
});

export const SelectionMoves = Context.Reference<
  Stream.Stream<SelectionToolbarMessage>
>("cairn/web/features/thread/SelectionMoves", {
  defaultValue: () =>
    "document" in globalThis ? observeSelectionMoves : Stream.never,
});

export const TOOLBAR_HEIGHT = 40;

export const TOUCH_TOOLBAR_HEIGHT = 52;

export const TOOLBAR_HALF_WIDTH = 92;

const POINTER_GAP = 8;

export const TOUCH_GAP = 36;

const EDGE = 8;

export interface ToolbarPlace {
  readonly top: number;
  readonly left: number;
}

export const toolbarPlace = (spot: SelectionSpot): ToolbarPlace => {
  const lowest = EDGE + TOOLBAR_HALF_WIDTH;
  const highest = Math.max(
    lowest,
    spot.viewportWidth - EDGE - TOOLBAR_HALF_WIDTH
  );
  const left = Math.min(
    Math.max((spot.left + spot.right) / 2, lowest),
    highest
  );
  const gap = spot.touch ? TOUCH_GAP : POINTER_GAP;
  const height = spot.touch ? TOUCH_TOOLBAR_HEIGHT : TOOLBAR_HEIGHT;
  const above = Math.max(spot.top, spot.areaTop) - gap - height;
  const below = Math.min(spot.bottom, spot.areaBottom) + gap;
  const fits = [
    { top: above, fits: above >= spot.areaTop + EDGE },
    {
      top: below,
      fits: below + height <= spot.areaBottom - EDGE,
    },
  ];
  const ordered = spot.touch ? fits.toReversed() : fits;

  return {
    left,
    top: ordered.find((side) => side.fits)?.top ?? spot.areaTop + EDGE,
  };
};

export const SelectionToolbarProps = Schema.Struct({
  threadId: ThreadId,
  quotable: Schema.Boolean,
});

export const SelectionToolbarModel = Schema.Struct({
  shown: Schema.Option(SelectionSpot),
  pressing: Schema.Boolean,
  selecting: Schema.Boolean,
  dismissed: Schema.Boolean,
  copied: Schema.Boolean,
});

export type SelectionToolbarModel = typeof SelectionToolbarModel.Type;

export const ClearSelection = Command.make("ClearSelection", { args: {} }, () =>
  Effect.sync(() => {
    globalThis.getSelection()?.removeAllRanges();

    return SelectionToolbarMessage.Ignored();
  })
);

const SelectionToolbarDef = Html.component({
  name: "SelectionToolbar",
  props: SelectionToolbarProps,
  model: SelectionToolbarModel,
  message: SelectionToolbarMessage,
});

const replySelections = Subscription.make(
  "reply-selection",
  Stream.unwrap(
    Effect.gen(function* () {
      const selections = yield* ReplySelections;

      return selections;
    })
  )
);

const selectionMoves = Subscription.make(
  "reply-selection-moves",
  Stream.unwrap(
    Effect.gen(function* () {
      const moved = yield* SelectionMoves;

      return moved;
    })
  )
);

const escapeKey = HtmlSubscription.onDocument("keydown", (key) =>
  key.key === "Escape" && !key.composing
    ? SelectionToolbarMessage.PressedEscape()
    : undefined
);

const showing = (
  model: SelectionToolbarModel,
  spot: Option.Option<SelectionSpot>
): SelectionToolbarModel => ({
  ...model,
  shown: spot,
  selecting: Option.isSome(spot),
  dismissed: false,
  copied: false,
});

const actionButton = <C extends View.Children<SelectionToolbarMessage>>(
  h: Html.H<SelectionToolbarMessage>,
  label: string,
  onPress: SelectionToolbarMessage,
  content: C
) =>
  Button(
    h,
    {
      ...buttonDefaults<SelectionToolbarMessage>(),
      variant: "ghost",
      size: "small",
      label: Option.some(label),
      onPress: Option.some(onPress),
    },
    content
  );

export const SelectionToolbarNoDeps = SelectionToolbarDef.make({
  init: () => ({
    shown: Option.none(),
    pressing: false,
    selecting: false,
    dismissed: false,
    copied: false,
  }),
  update: {
    Selected: ($, { spot }) =>
      $.model.pressing ? $.model : $.set(showing($.model, spot)),
    Pressed: ($) => $.evolve({ shown: Option.none(), pressing: true }),
    Released: ($, { spot }) =>
      $.set({ ...showing($.model, spot), pressing: false }),
    Moved: ($) =>
      Option.isSome($.model.shown)
        ? $.evolve({ shown: Option.none() })
        : $.model,
    Settled: ($, { spot }) =>
      $.model.selecting && !$.model.dismissed && !$.model.pressing
        ? $.evolve({ shown: spot })
        : $.model,
    PressedEscape: ($) => $.evolve({ shown: Option.none(), dismissed: true }),
    ClickedQuote: ($) =>
      Option.match($.model.shown, {
        onNone: () => $.model,
        onSome: (spot) =>
          $.evolve({ shown: Option.none(), selecting: false }).run(
            PutInComposer.make({
              scope: threadComposerScope($.props.threadId),
              insert: quoteInsert(quotedMarkdown(spot.text)),
            }),
            ClearSelection.make({})
          ),
      }),
    ClickedCopy: ($) =>
      Option.match($.model.shown, {
        onNone: () => $.model,
        onSome: (spot) =>
          $.run(
            CopyText.make({ text: spot.text }).pipe(
              Command.match({
                onSuccess: () => SelectionToolbarMessage.Copied(),
                onFailure: () => SelectionToolbarMessage.FailedCopy(),
              })
            )
          ),
      }),
    Copied: ($) => $.evolve({ copied: true }),
    FailedCopy: ($) => $.evolve({ shown: Option.none(), copied: false }),
    Ignored: ($) => $.model,
  },
  subscriptions: ($) => [
    replySelections,
    $.model.selecting && !$.model.dismissed && selectionMoves,
    Option.isSome($.model.shown) && escapeKey,
  ],
  view: (h, model) =>
    h.div.class("contents").children(
      Option.match(model.shown, {
        onNone: () => null,
        onSome: (spot) => {
          const place = toolbarPlace(spot);

          return h.div
            .attrs({
              "data-slot": TOOLBAR_SLOT,
              role: "toolbar",
              "aria-label": "Selection actions",
            })
            .class(
              "fixed z-(--layer-popover) flex -translate-x-1/2 items-center gap-0.5 rounded-(--radius-medium) bg-surface-overlay p-(--space-1) text-ink-1 shadow-(--elevation-3)"
            )
            .style({
              top: `${String(place.top)}px`,
              left: `${String(place.left)}px`,
            })
            .on("mousedown", SelectionToolbarMessage.Ignored(), {
              preventDefault: true,
            })
            .children(
              h.props.quotable &&
                actionButton(
                  h,
                  "Quote in composer",
                  SelectionToolbarMessage.ClickedQuote(),
                  [Icon(h, "CornerUpLeft", "small"), "Quote"]
                ),
              actionButton(
                h,
                model.copied ? "Copied" : "Copy selection",
                SelectionToolbarMessage.ClickedCopy(),
                [
                  Icon(h, model.copied ? "Check" : "Copy", "small"),
                  model.copied ? "Copied" : "Copy",
                ]
              )
            );
        },
      })
    ),
});
