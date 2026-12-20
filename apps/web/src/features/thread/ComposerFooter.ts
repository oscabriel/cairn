import type { PermissionMode } from "@cairn/domain/Types";
import {
  Context,
  Effect,
  Function,
  Option,
  Queue,
  Schema,
  Stream,
} from "effect";
import type { Html } from "effect/ui/html";
import { Menu as KitMenu } from "effect/ui/kit";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon, ProviderMark } from "../../kit/Icons.ts";
import {
  MENU_POPUP_CLASS,
  MENU_POSITIONER_CLASS,
  menuItemClass,
} from "../../kit/Menu.ts";
import { modeDescription, modeWord } from "../Describe.ts";
import { folderTail, placeText } from "../machines/MachinePlace.ts";
import type { MachinePlace } from "../machines/MachinePlace.ts";
import { parseModelSpec, thinkingLabel } from "../models/ModelSpecDisplay.ts";

export const FooterControl = Schema.Literals(["model", "mode", "workspace"]);

export type FooterControl = typeof FooterControl.Type;

export const PICKERS_ROW_WIDTH = 380;

export const FOLLOW_UPS_WIDTH = 170;

export const STASH_WIDTH = 50;

export interface FooterFacts {
  readonly width: Option.Option<number>;
  readonly showsFollowUps: boolean;
  readonly showsStash: boolean;
  readonly onHand: boolean;
}

export interface FooterLayout {
  readonly folded: ReadonlyArray<FooterControl>;
  readonly narrow: boolean;
}

const FOLDED: ReadonlyArray<FooterControl> = ["model", "mode", "workspace"];

const FOLDED_ON_A_HAND: ReadonlyArray<FooterControl> = ["mode"];

const narrowerThan = (width: Option.Option<number>, limit: number) =>
  Option.exists(width, (measured) => measured < limit);

export const footerLayoutOf = (facts: FooterFacts): FooterLayout => {
  const pickersNeed =
    PICKERS_ROW_WIDTH +
    (facts.showsFollowUps ? FOLLOW_UPS_WIDTH : 0) +
    (facts.showsStash ? STASH_WIDTH : 0);

  const narrow = narrowerThan(facts.width, pickersNeed);
  const folds = facts.onHand ? FOLDED_ON_A_HAND : FOLDED;

  return { folded: narrow ? folds : [], narrow };
};

export const isFolded = (layout: FooterLayout, control: FooterControl) =>
  layout.folded.includes(control);

export interface CollapseFacts {
  readonly setting: boolean;
  readonly expanded: boolean;
  readonly holding: boolean;
}

export const isCollapsed = (facts: CollapseFacts): boolean =>
  facts.setting && !facts.expanded && !facts.holding;

export interface DraftPreview {
  readonly firstLine: Option.Option<string>;
  readonly moreLines: number;
}

export const draftPreviewOf = (draft: string): DraftPreview => {
  const lines = draft
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

  return {
    firstLine: Option.fromUndefinedOr(lines[0]),
    moreLines: Math.max(0, lines.length - 1),
  };
};

const moreLinesText = (count: number) =>
  count === 1 ? "+1 line" : `+${String(count)} lines`;

const attachmentCountText = (count: number) =>
  count === 1 ? "1 file" : `${String(count)} files`;

export interface CollapsedPreviewInput {
  readonly draft: string;
  readonly placeholder: string;
  readonly attachments: number;
}

export const collapsedPreview = <Msg>(
  h: Html.H<Msg>,
  input: CollapsedPreviewInput
) => {
  const preview = draftPreviewOf(input.draft);

  return h.div
    .attrs({ "data-slot": "composer-preview", "aria-hidden": "true" })
    .class("flex min-h-8 min-w-0 flex-1 items-center gap-2 px-2.5", TYPE.body)
    .children(
      input.attachments > 0 &&
        h.span
          .attr("data-slot", "composer-preview-files")
          .class(
            "inline-flex shrink-0 items-center gap-1 text-ink-2",
            TYPE.small
          )
          .children(
            Icon(h, "Paperclip", "small"),
            attachmentCountText(input.attachments)
          ),
      Option.match(preview.firstLine, {
        onNone: () =>
          h.span
            .class("min-w-0 flex-1 truncate text-ink-3")
            .children(input.placeholder),
        onSome: (line) =>
          h.span
            .attr("data-slot", "composer-preview-line")
            .class("min-w-0 flex-1 truncate text-ink-1")
            .children(line),
      }),
      preview.moreLines > 0 &&
        h.span
          .attr("data-slot", "composer-preview-more")
          .class("shrink-0 text-ink-3", TYPE.small)
          .children(moreLinesText(preview.moreLines))
    );
};

export const modeItemContent = <Msg>(
  h: Html.H<Msg>,
  mode: PermissionMode,
  current: PermissionMode
) => [
  h.span
    .class("flex min-w-0 flex-1 flex-col gap-0.5")
    .children(
      h.span.class("text-ink-1", WEIGHT_MEDIUM).children(modeWord(mode)),
      h.span
        .attr("data-slot", "mode-description")
        .class("text-ink-3", TYPE.small)
        .children(modeDescription(mode))
    ),
  mode === current && Icon(h, "Check", "small"),
];

export interface ComposerLook {
  readonly state: "true" | "false";
  readonly form: string;
  readonly tray: string;
  readonly collapsed: boolean;
  readonly message: string;
  readonly footer: string;
  readonly controls: string;
}

const EXPANDED_LOOK: ComposerLook = {
  state: "false",
  form: "flex-col",
  tray: "contents",
  collapsed: false,
  message:
    "field-sizing-content max-h-[40dvh] min-h-12 w-full resize-none overflow-y-auto bg-transparent px-2.5 pt-1.5 pb-1 text-ink-1 outline-none placeholder:text-ink-3",
  footer: "flex items-center justify-between gap-2 px-1 pt-0.5",
  controls: "flex min-w-0 flex-1 items-center gap-1",
};

const COLLAPSED_LOOK: ComposerLook = {
  state: "true",
  form: "flex-row flex-wrap items-center",
  tray: "hidden",
  collapsed: true,
  message:
    "absolute inset-0 size-full cursor-text resize-none overflow-hidden rounded-(--radius-large) bg-transparent text-transparent opacity-0 outline-none",
  footer: "relative z-(--layer-raised) flex shrink-0 items-center gap-2",
  controls: "hidden",
};

export const composerLookOf = (collapsed: boolean): ComposerLook =>
  collapsed ? COLLAPSED_LOOK : EXPANDED_LOOK;

export const workspaceLabel = <Msg>(
  h: Html.H<Msg>,
  layout: FooterLayout,
  label: string
) =>
  !isFolded(layout, "workspace") &&
  h.span
    .attr("data-slot", "workspace-label")
    .class(
      "inline-flex min-w-0 flex-1 items-center gap-1 overflow-hidden px-1.5 font-(family-name:--font-code) text-ink-3",
      TYPE.micro
    )
    .children(
      Icon(h, "GitBranch", "small"),
      h.span.class("truncate").children(label)
    );

export const handPill = <Msg>(
  h: Html.H<Msg>,
  layout: FooterLayout,
  place: MachinePlace
) =>
  h.span
    .attrs({ "data-slot": "hand-pill", title: placeText(place) })
    .class(
      "inline-flex min-w-0 flex-1 items-center gap-1 overflow-hidden px-1.5 text-ink-2",
      TYPE.small
    )
    .children(
      Icon(h, "Desktop", "small"),
      h.span.class("sr-only").children("Runs on"),
      h.span
        .class("min-w-0 truncate", layout.narrow ? "" : "shrink-0 max-w-[50%]")
        .children(place.title),
      !layout.narrow &&
        Option.isSome(place.folder) &&
        h.span
          .class(
            "min-w-0 truncate font-(family-name:--font-code) text-ink-3",
            TYPE.micro
          )
          .children(folderTail(place.folder.value))
    );

export const footerControlsClass = (look: ComposerLook, layout: FooterLayout) =>
  classNames(
    look.controls,
    isFolded(layout, "model") && "[&_[data-slot=model-picker-trigger]]:hidden"
  );

export const MORE_MODEL_ITEM = "more:model";

export const MORE_STASH_ITEM = "more:stash";

export const STASH_ITEM_LABEL = "Stash this prompt";

const MORE_GROUP_LABEL_CLASS = classNames(
  "px-(--space-2) pt-(--space-2) pb-(--space-1) text-ink-3",
  TYPE.micro,
  WEIGHT_MEDIUM
);

export interface ModeChoice {
  readonly mode: PermissionMode;
  readonly pickable: boolean;
}

export interface MoreMenuInput<Msg> {
  readonly scope: string;
  readonly layout: FooterLayout;
  readonly model: Option.Option<string>;
  readonly modelFallback: string;
  readonly mode: PermissionMode;
  readonly modeChoices: ReadonlyArray<ModeChoice>;
  readonly workspaceLabel: string;
  readonly open: boolean;
  readonly byKey: boolean;
  readonly onOpenChange: (open: boolean) => Msg;
  readonly canStash: boolean;
  readonly onPickModel: Msg;
  readonly onPickMode: (mode: string) => Msg;
  readonly onStash: Msg;
}

const pickedOf = <Msg>(input: MoreMenuInput<Msg>, value: string): Msg => {
  if (value === MORE_MODEL_ITEM) {
    return input.onPickModel;
  }

  return value === MORE_STASH_ITEM ? input.onStash : input.onPickMode(value);
};

export const modelWordsOf = (
  model: Option.Option<string>,
  fallback: string
): string =>
  Option.match(model, {
    onNone: () => fallback,
    onSome: (spec) => {
      const parsed = parseModelSpec(spec);

      return Option.match(
        Option.filter(parsed.thinking, (level) => level !== "off"),
        {
          onNone: () => parsed.shortName,
          onSome: (level) => `${parsed.shortName} · ${thinkingLabel(level)}`,
        }
      );
    },
  });

const moreItemsOf = <Msg>(input: MoreMenuInput<Msg>) => [
  ...(isFolded(input.layout, "model")
    ? [
        {
          value: MORE_MODEL_ITEM,
          label: modelWordsOf(input.model, input.modelFallback),
          disabled: false,
        },
      ]
    : []),
  ...(isFolded(input.layout, "mode")
    ? input.modeChoices.map((choice) => ({
        value: choice.mode,
        label: modeWord(choice.mode),
        disabled: !choice.pickable,
      }))
    : []),
  {
    value: MORE_STASH_ITEM,
    label: STASH_ITEM_LABEL,
    disabled: !input.canStash,
  },
];

export const moreMenu = <Msg>(h: Html.H<Msg>, input: MoreMenuInput<Msg>) =>
  input.layout.folded.length > 0 &&
  KitMenu(h, {
    key: `more:${input.scope}`,
    props: {
      open: input.open,
      items: moreItemsOf(input),
      side: "top",
      align: "start",
      ...(input.byKey ? { openMethod: "keyboard" as const } : {}),
    },
    onEmit: {
      RequestedOpen: () => input.onOpenChange(true),
      RequestedClose: () => input.onOpenChange(false),
      Picked: ({ value }) => pickedOf(input, value),
      Highlighted: Function.constUndefined,
      RequestedQuery: Function.constUndefined,
      Settled: Function.constUndefined,
    },
    view: (menu) =>
      h.div.class("contents").children(
        menu
          .trigger({
            element: h.button.attrs({
              type: "button",
              "data-slot": "composer-more",
              "aria-label": "More composer controls",
              title: isFolded(input.layout, "model")
                ? "Model, permission mode, checkout and stash"
                : "Permission mode and stash",
            }),
          })
          .class(
            classNames(
              "relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-2 hover:bg-select-1 hover:text-ink-1 data-popup-open:bg-select-2 data-popup-open:text-ink-1",
              FOCUS_RING,
              FEEDBACK_MOTION,
              HIT_TARGET
            )
          )
          .children(Icon(h, "Ellipsis", "regular")),
        menu
          .positioner(h.div)
          .class(MENU_POSITIONER_CLASS)
          .children(
            menu
              .popup(h.div)
              .attrs({
                "data-slot": "composer-more-menu",
                "aria-label": "More composer controls",
              })
              .class(MENU_POPUP_CLASS, "w-[min(20rem,calc(100vw-2rem))]")
              .children(
                isFolded(input.layout, "model") &&
                  menu
                    .group({ element: h.div, group: "model" })
                    .class("flex flex-col")
                    .children(
                      menu
                        .groupLabel({ element: h.div, group: "model" })
                        .class(MORE_GROUP_LABEL_CLASS)
                        .children("Model"),
                      menu
                        .item({ element: h.div, value: MORE_MODEL_ITEM })
                        .attr("data-slot", "more-model")
                        .class(menuItemClass(false))
                        .children(
                          Option.match(input.model, {
                            onNone: () => Icon(h, "Sparkles", "small"),
                            onSome: (spec) => ProviderMark(h, spec, "small"),
                          }),
                          h.span
                            .class("min-w-0 flex-1 truncate")
                            .children(
                              modelWordsOf(input.model, input.modelFallback)
                            ),
                          Icon(h, "ChevronRight", "small")
                        )
                    ),
                isFolded(input.layout, "mode") &&
                  menu
                    .group({ element: h.div, group: "mode" })
                    .class("flex flex-col")
                    .children(
                      menu
                        .groupLabel({ element: h.div, group: "mode" })
                        .class(MORE_GROUP_LABEL_CLASS)
                        .children("Permission mode"),
                      input.modeChoices.map((choice) =>
                        menu
                          .item({ element: h.div, value: choice.mode })
                          .attr(
                            "aria-current",
                            choice.mode === input.mode ? "true" : undefined
                          )
                          .class(menuItemClass(false), "items-start")
                          .children(modeItemContent(h, choice.mode, input.mode))
                      )
                    ),
                menu
                  .item({ element: h.div, value: MORE_STASH_ITEM })
                  .attr("data-slot", "more-stash")
                  .class(
                    menuItemClass(false),
                    "mt-(--space-1) border-t border-stroke-1"
                  )
                  .children(
                    Icon(h, "MessageSquareDashed", "small"),
                    h.span
                      .class("min-w-0 flex-1 truncate")
                      .children(STASH_ITEM_LABEL)
                  ),
                isFolded(input.layout, "workspace") &&
                  h.div
                    .attr("data-slot", "more-workspace")
                    .class(
                      "mt-(--space-1) flex min-w-0 items-center gap-1 border-t border-stroke-1 px-(--space-2) pt-(--space-2) pb-(--space-1) font-(family-name:--font-code) text-ink-3",
                      TYPE.micro
                    )
                    .children(
                      Icon(h, "GitBranch", "small"),
                      h.span.class("truncate").children(input.workspaceLabel)
                    )
              )
          )
      ),
  });

const composerSelector = (scope: string) =>
  `[data-composer-scope="${CSS.escape(scope)}"]`;

export const observeComposerWidth = (scope: string): Stream.Stream<number> =>
  Stream.callback<number>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new ResizeObserver((entries) => {
          for (const entry of entries) {
            Queue.offerUnsafe(queue, Math.round(entry.contentRect.width));
          }
        });
        const frames = { pending: 0 };
        const attach = () => {
          const node = document.querySelector(composerSelector(scope));

          if (node === null) {
            frames.pending = requestAnimationFrame(attach);
            return;
          }

          observer.observe(node);
        };

        attach();

        return { observer, frames };
      }),
      ({ frames, observer }) =>
        Effect.sync(() => {
          cancelAnimationFrame(frames.pending);
          observer.disconnect();
        })
    )
  ).pipe(Stream.changes);

export const ComposerWidths = Context.Reference<
  (scope: string) => Stream.Stream<number>
>("cairn/web/features/thread/ComposerWidths", {
  defaultValue: () => observeComposerWidth,
});

export const LeaveCause = Schema.Literals(["press", "focus"]);

export type LeaveCause = typeof LeaveCause.Type;

const MODEL_PICKER_OPEN = '[data-slot="model-picker-popover"]';

const leftBy = (event: Event, scope: string): boolean => {
  const form = document.querySelector(composerSelector(scope));

  return (
    form !== null &&
    !event.composedPath().includes(form) &&
    form.querySelector(MODEL_PICKER_OPEN) === null
  );
};

export const observeComposerLeaves = (
  scope: string
): Stream.Stream<LeaveCause> =>
  Stream.callback<LeaveCause>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const listen = (
          name: "pointerdown" | "click" | "focusin",
          cause: LeaveCause,
          counts: (event: Event) => boolean
        ) => {
          document.addEventListener(
            name,
            (event) => {
              if (counts(event) && leftBy(event, scope)) {
                Queue.offerUnsafe(queue, cause);
              }
            },
            { capture: true, signal: controller.signal }
          );
        };

        listen(
          "pointerdown",
          "press",
          (event) =>
            !(event instanceof PointerEvent) || event.pointerType !== "touch"
        );
        listen("click", "press", Function.constTrue);
        listen("focusin", "focus", Function.constTrue);

        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          controller.abort();
        })
    )
  );

export const ComposerLeaves = Context.Reference<
  (scope: string) => Stream.Stream<LeaveCause>
>("cairn/web/features/thread/ComposerLeaves", {
  defaultValue: () => observeComposerLeaves,
});

export const COMPOSER_COLLAPSED_ATTRIBUTE = "data-composer-collapsed";

export const watchCollapseSetting = (
  root: HTMLElement
): Stream.Stream<boolean> =>
  Stream.callback<boolean>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const read = () => {
          Queue.offerUnsafe(
            queue,
            root.getAttribute(COMPOSER_COLLAPSED_ATTRIBUTE) === "true"
          );
        };
        const watch = new MutationObserver(read);

        watch.observe(root, {
          attributes: true,
          attributeFilter: [COMPOSER_COLLAPSED_ATTRIBUTE],
        });
        read();

        return watch;
      }),
      (watch) =>
        Effect.sync(() => {
          watch.disconnect();
        })
    )
  ).pipe(Stream.changes);

export const ComposerCollapseSetting = Context.Reference<
  Stream.Stream<boolean>
>("cairn/web/features/thread/ComposerCollapseSetting", {
  defaultValue: () => watchCollapseSetting(document.documentElement),
});
