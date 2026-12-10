import { BRAIN_KEY } from "@cairn/domain/Ids";
import { ModelSpec, ThinkingLevel } from "@cairn/domain/Types";
import type { BrainSettings } from "@cairn/domain/views/SettingsView";
import { Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { IconButton, buttonDefaults } from "../../kit/Button.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  HIT_TARGET,
  PRESS_FEEDBACK,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon, ProviderMark } from "../../kit/Icons.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import {
  RecallThinking,
  RememberThinking,
} from "../../queries/ClientCommands.ts";
import { commandFailureText } from "../Describe.ts";
import { modelCatalogOf } from "./ModelResolution.ts";
import type { CatalogProvider } from "./ModelResolution.ts";
import { rankModelSearch } from "./ModelSearch.ts";
import {
  parseModelSpec,
  thinkingLabel,
  withThinkingLevel,
} from "./ModelSpecDisplay.ts";
import type { ParsedModelSpec } from "./ModelSpecDisplay.ts";

export const ModelPickerPlacement = Schema.Literals(["up", "down"]);

export const PickerPart = Schema.Literals(["models", "thinking"]);

export type PickerPart = typeof PickerPart.Type;

export const OpenRequest = Schema.Struct({
  count: Schema.Finite,
  part: PickerPart,
});

export type OpenRequest = typeof OpenRequest.Type;

export const NO_OPEN_REQUEST: OpenRequest = { count: 0, part: "models" };

export const ModelPickerProps = Schema.Struct({
  selected: Schema.Option(Schema.String),
  fallbackLabel: Schema.String,
  triggerLabel: Schema.String,
  placement: ModelPickerPlacement,
  showThinking: Schema.Boolean,
  excludeBridge: Schema.Boolean,
  allowClear: Schema.Boolean,
  openRequest: OpenRequest,
});

export type ModelPickerProps = typeof ModelPickerProps.Type;

export const ModelPickerModel = Schema.Struct({
  open: Schema.Boolean,
  tab: Schema.Option(Schema.String),
  query: Schema.String,
  highlighted: Schema.Finite,
  problem: Schema.Option(Schema.String),
});

export type ModelPickerModel = typeof ModelPickerModel.Type;

export const ModelPickerMessage = UiSchema.TaggedEnum({
  Toggled: {},
  RequestedOpen: { part: PickerPart },
  Closed: {},
  PressedEscape: {},
  PickedTab: { tab: Schema.String },
  MovedTab: { step: Schema.Finite },
  UpdatedQuery: { text: Schema.String },
  MovedHighlight: { step: Schema.Finite },
  PickedHighlighted: {},
  PickedModel: { spec: Schema.Option(ModelSpec) },
  RecalledThinking: { spec: ModelSpec, level: Schema.Option(ThinkingLevel) },
  PickedThinking: { level: ThinkingLevel },
  ToggledFavorite: { model: ModelSpec, favorite: Schema.Boolean },
  SavedFavorite: {},
  FailedFavorite: { reason: Schema.String },
});

export type ModelPickerMessage = typeof ModelPickerMessage.Type;

export const ModelPickerEvents = UiSchema.TaggedEnum({
  Selected: { spec: Schema.Option(ModelSpec) },
});

export const FAVORITES_TAB = "favorites";

const ModelPickerDef = Html.component({
  name: "ModelPicker",
  props: ModelPickerProps,
  model: ModelPickerModel,
  message: ModelPickerMessage,
  events: ModelPickerEvents,
  queries: {
    settings: {
      query: CairnUi.SettingsView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
});

const SearchField = Html.ref("ModelPicker.search", "input");

const Trigger = Html.ref("ModelPicker.trigger", "button");

const HighlightedOption = Html.ref("ModelPicker.highlighted", "button");

const ThinkingChoice = Html.ref("ModelPicker.thinking", "button");

const THINKING_CHOICES: ReadonlyArray<ThinkingLevel> = [
  "off",
  "low",
  "medium",
  "high",
];

const thinkingFocusOf = (current: ThinkingLevel): ThinkingLevel =>
  THINKING_CHOICES.includes(current) ? current : "off";

const decodeModelSpec = Schema.decodeUnknownOption(ModelSpec);

interface PickerRow {
  readonly spec: ModelSpec;
  readonly provider: CatalogProvider;
  readonly parsed: ParsedModelSpec;
  readonly favorite: boolean;
}

interface PickerView {
  readonly catalog: ReadonlyArray<CatalogProvider>;
  readonly favorites: ReadonlyArray<PickerRow>;
  readonly tab: Option.Option<string>;
  readonly searching: boolean;
  readonly rows: ReadonlyArray<PickerRow>;
  readonly options: ReadonlyArray<Option.Option<ModelSpec>>;
}

const settingsOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<BrainSettings> },
    unknown
  >
): Option.Option<BrainSettings> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

const rowsOf = (
  provider: CatalogProvider,
  starred: ReadonlySet<string>
): ReadonlyArray<PickerRow> =>
  provider.models.map((spec) => ({
    spec,
    provider,
    parsed: parseModelSpec(spec),
    favorite: starred.has(spec),
  }));

const favoritesFirst = (
  rows: ReadonlyArray<PickerRow>
): ReadonlyArray<PickerRow> => [
  ...rows.filter((row) => row.favorite),
  ...rows.filter((row) => !row.favorite),
];

const pickerViewOf = (
  props: ModelPickerProps,
  model: ModelPickerModel,
  settings: Option.Option<BrainSettings>
): PickerView => {
  const catalog = Option.match(settings, {
    onNone: (): ReadonlyArray<CatalogProvider> => [],
    onSome: (shown) => modelCatalogOf(shown, props.excludeBridge),
  });
  const starred = new Set<string>(
    Option.match(settings, {
      onNone: () => [],
      onSome: (shown) => shown.settings.favoriteModels,
    })
  );
  const everyRow = catalog.flatMap((provider) => rowsOf(provider, starred));
  const favorites = everyRow.filter((row) => row.favorite);
  const isTab = (tab: string) =>
    tab === FAVORITES_TAB
      ? favorites.length > 0
      : catalog.some((provider) => provider.id === tab);
  const selectedProvider = Option.map(
    props.selected,
    (spec) => parseModelSpec(spec).providerId
  );
  const tab = Option.firstSomeOf([
    Option.filter(model.tab, isTab),
    favorites.length > 0 ? Option.some(FAVORITES_TAB) : Option.none(),
    Option.filter(selectedProvider, isTab),
    Option.fromNullishOr(catalog[0]?.id),
  ]);
  const query = model.query.trim();
  const searching = query !== "";
  const rows = searching
    ? rankModelSearch(everyRow, query, (row) => ({
        providerId: row.provider.id,
        providerLabel: row.provider.label,
        shortName: row.parsed.shortName,
        modelId: row.parsed.modelId,
        isFavorite: row.favorite,
      }))
    : Option.match(tab, {
        onNone: (): ReadonlyArray<PickerRow> => [],
        onSome: (shown) =>
          shown === FAVORITES_TAB
            ? favorites
            : favoritesFirst(
                everyRow.filter((row) => row.provider.id === shown)
              ),
      });
  const clearable = props.allowClear && !searching;

  return {
    catalog,
    favorites,
    tab,
    searching,
    rows,
    options: [
      ...(clearable ? [Option.none<ModelSpec>()] : []),
      ...rows.map((row) => Option.some(row.spec)),
    ],
  };
};

const tabsOf = (view: PickerView): ReadonlyArray<string> => [
  ...(view.favorites.length > 0 ? [FAVORITES_TAB] : []),
  ...view.catalog.map((provider) => provider.id),
];

const wrapped = (index: number, count: number): number =>
  count === 0 ? -1 : ((index % count) + count) % count;

const emptyTextOf = (view: PickerView): string => {
  if (view.catalog.length === 0) {
    return "No models yet. Connect a provider in Settings.";
  }

  return view.searching ? "No matching models." : "No models here.";
};

const listLabelOf = (view: PickerView): string => {
  if (view.searching) {
    return "Matching models";
  }

  return Option.match(view.tab, {
    onNone: () => "Models",
    onSome: (tab) =>
      tab === FAVORITES_TAB
        ? "Favorite models"
        : `${view.catalog.find((provider) => provider.id === tab)?.label ?? tab} models`,
  });
};

const CLOSED = {
  open: false,
  query: "",
  highlighted: -1,
  problem: Option.none<string>(),
};

const providerStep = (key: string): ModelPickerMessage | undefined => {
  switch (key) {
    case "ArrowDown": {
      return ModelPickerMessage.MovedTab({ step: 1 });
    }
    case "ArrowUp": {
      return ModelPickerMessage.MovedTab({ step: -1 });
    }
    default: {
      return undefined;
    }
  }
};

const pickerKey = (key: {
  readonly key: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly composing: boolean;
}): ModelPickerMessage | undefined => {
  if (key.composing) {
    return undefined;
  }

  if (key.ctrl !== key.meta && key.shift) {
    return providerStep(key.key);
  }

  if (key.ctrl || key.meta) {
    return undefined;
  }

  switch (key.key) {
    case "ArrowDown": {
      return ModelPickerMessage.MovedHighlight({ step: 1 });
    }
    case "ArrowUp": {
      return ModelPickerMessage.MovedHighlight({ step: -1 });
    }
    case "Enter": {
      return ModelPickerMessage.PickedHighlighted();
    }
    case "Escape": {
      return ModelPickerMessage.PressedEscape();
    }
    default: {
      return undefined;
    }
  }
};

const railKey = (key: {
  readonly key: string;
  readonly composing: boolean;
}): ModelPickerMessage | undefined => {
  if (key.composing) {
    return undefined;
  }

  switch (key.key) {
    case "ArrowDown": {
      return ModelPickerMessage.MovedTab({ step: 1 });
    }
    case "ArrowUp": {
      return ModelPickerMessage.MovedTab({ step: -1 });
    }
    case "Escape": {
      return ModelPickerMessage.PressedEscape();
    }
    default: {
      return undefined;
    }
  }
};

const handlePickedModel = ModelPickerDef.update(
  "PickedModel",
  ($, { spec }) => {
    const closed = $.evolve(CLOSED);

    if (Option.isNone(spec) || !$.props.showThinking) {
      return closed.emit(ModelPickerEvents.Selected({ spec }));
    }

    const picked = spec.value;

    return closed.run(
      RecallThinking.make({ baseSpec: parseModelSpec(picked).baseSpec }).pipe(
        Command.map((level) =>
          ModelPickerMessage.RecalledThinking({ spec: picked, level })
        )
      )
    );
  }
);

const handlePickedHighlighted = ModelPickerDef.update(
  "PickedHighlighted",
  ($) => {
    const view = pickerViewOf($.props, $.model, settingsOf($.queries.settings));
    const index =
      $.model.highlighted === -1 && view.searching ? 0 : $.model.highlighted;
    const option = view.options[index];

    return option === undefined
      ? $.model
      : handlePickedModel($, ModelPickerMessage.PickedModel({ spec: option }));
  }
);

const handleRequestedOpen = ModelPickerDef.update(
  "RequestedOpen",
  ($, { part }) => {
    const opened = $.model.open
      ? $
      : $.evolve({ ...CLOSED, open: true, tab: Option.none() });
    const thinking =
      part === "thinking" &&
      $.props.showThinking &&
      Option.isSome($.props.selected);

    return opened.run(
      thinking
        ? HtmlCommand.focus(ThinkingChoice, () => Component.noop)
        : HtmlCommand.focus(SearchField, () => Component.noop)
    );
  }
);

export const ModelPickerNoDeps = ModelPickerDef.make({
  init: () => ({ ...CLOSED, tab: Option.none() }),
  update: {
    Toggled: ($) =>
      $.model.open
        ? $.evolve(CLOSED)
        : $.evolve({ ...CLOSED, open: true, tab: Option.none() }).run(
            HtmlCommand.focus(SearchField, () => Component.noop)
          ),
    RequestedOpen: handleRequestedOpen,
    Closed: ($) => $.evolve(CLOSED),
    PressedEscape: ($) =>
      $.evolve(CLOSED).run(HtmlCommand.focus(Trigger, () => Component.noop)),
    PickedTab: ($, { tab }) =>
      $.evolve({ tab: Option.some(tab), highlighted: -1 }),
    MovedTab: ($, { step }) => {
      const view = pickerViewOf(
        $.props,
        $.model,
        settingsOf($.queries.settings)
      );
      const tabs = tabsOf(view);
      const current = Option.match(view.tab, {
        onNone: () => -1,
        onSome: (tab) => tabs.indexOf(tab),
      });
      const next = tabs[wrapped(current + step, tabs.length)];

      return next === undefined
        ? $.model
        : $.evolve({ tab: Option.some(next), query: "", highlighted: -1 });
    },
    UpdatedQuery: ($, { text }) => $.evolve({ query: text, highlighted: -1 }),
    MovedHighlight: ($, { step }) => {
      const view = pickerViewOf(
        $.props,
        $.model,
        settingsOf($.queries.settings)
      );
      const count = view.options.length;

      if (count === 0) {
        return $.model;
      }

      const fromNone = step > 0 ? -1 : count;
      const start = $.model.highlighted === -1 ? fromNone : $.model.highlighted;

      return $.evolve({ highlighted: wrapped(start + step, count) }).run(
        HtmlCommand.scrollIntoView(HighlightedOption, () => Component.noop, {
          block: "nearest",
        })
      );
    },
    PickedHighlighted: handlePickedHighlighted,
    PickedModel: handlePickedModel,
    RecalledThinking: ($, { spec, level }) =>
      $.emit(
        ModelPickerEvents.Selected({
          spec: Option.isSome(level)
            ? Option.orElse(
                decodeModelSpec(withThinkingLevel(spec, level)),
                () => Option.some(spec)
              )
            : Option.some(spec),
        })
      ),
    PickedThinking: ($, { level }) => {
      if (Option.isNone($.props.selected)) {
        return $.model;
      }

      const next = decodeModelSpec(
        withThinkingLevel($.props.selected.value, Option.some(level))
      );

      if (Option.isNone(next)) {
        return $.model;
      }

      return $.emit(ModelPickerEvents.Selected({ spec: next })).run(
        RememberThinking.make({
          baseSpec: parseModelSpec(next.value).baseSpec,
          level,
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: () => Component.noop,
          })
        )
      );
    },
    ToggledFavorite: ($, { model, favorite }) =>
      $.evolve({
        tab: pickerViewOf($.props, $.model, settingsOf($.queries.settings)).tab,
        problem: Option.none(),
      }).run(
        CairnUi.SetFavoriteModel.make({ input: { model, favorite } }).pipe(
          Command.match({
            onSuccess: () => ModelPickerMessage.SavedFavorite(),
            onFailure: (failure) =>
              ModelPickerMessage.FailedFavorite({
                reason: commandFailureText(failure),
              }),
          })
        )
      ),
    SavedFavorite: ($) => $.model,
    FailedFavorite: ($, { reason }) =>
      $.evolve({ problem: Option.some(reason) }),
  },
  subscriptions: ({ props }) => [
    props.openRequest.count > 0 &&
      Subscription.make("open-request", props.openRequest.count, () =>
        Stream.make(
          ModelPickerMessage.RequestedOpen({ part: props.openRequest.part })
        )
      ),
  ],
  view: (h, model) => {
    const { props } = h;
    const settings = settingsOf(h.queries.settings);
    const view = pickerViewOf(props, model, settings);
    const parsedSelected = Option.map(props.selected, parseModelSpec);
    const currentThinking: ThinkingLevel = Option.match(parsedSelected, {
      onNone: () => "off",
      onSome: (parsed) => Option.getOrElse(parsed.thinking, () => "off"),
    });
    const thinkingFocus = thinkingFocusOf(currentThinking);
    const clearOffset = view.options.length - view.rows.length;

    const trigger = h.button
      .ref(Trigger)
      .attrs({
        type: "button",
        "data-slot": "model-picker-trigger",
        "data-state": Option.isSome(parsedSelected) ? "chosen" : "unset",
        "aria-label": props.triggerLabel,
        "aria-expanded": model.open ? "true" : "false",
        "aria-haspopup": "dialog",
      })
      .class(
        classNames(
          "inline-flex h-7 max-w-full min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-(--radius-small) px-2 hover:bg-select-1 hover:text-ink-1",
          TYPE.small,
          WEIGHT_MEDIUM,
          FOCUS_RING,
          FEEDBACK_MOTION,
          PRESS_FEEDBACK,
          HIT_HEIGHT,
          Option.isSome(parsedSelected)
            ? "text-ink-2"
            : "border border-dashed border-stroke-2 text-ink-3",
          model.open && "bg-select-2 text-ink-1"
        )
      )
      .on("click", ModelPickerMessage.Toggled())
      .children(
        Option.match(parsedSelected, {
          onNone: () => [
            Icon(h, "Sparkles", "small"),
            h.span.class("truncate").children(props.fallbackLabel),
          ],
          onSome: (parsed) => [
            ProviderMark(h, parsed.spec, "small"),
            h.span.class("truncate text-ink-1").children(parsed.shortName),
            Option.isSome(parsed.thinking) &&
              parsed.thinking.value !== "off" &&
              h.span
                .class("shrink-0 text-ink-2")
                .children(`· ${thinkingLabel(parsed.thinking.value)}`),
          ],
        }),
        Icon(h, "ChevronDown", "small")
      );

    const railTab = (
      tab: string,
      label: string,
      glyph: View.Input<ModelPickerMessage>
    ) => {
      const active = Option.exists(view.tab, (shown) => shown === tab);

      return h.button
        .key(tab)
        .attrs({
          type: "button",
          role: "tab",
          "aria-selected": active ? "true" : "false",
          "aria-label": label,
          title: label,
          tabindex: active ? "0" : "-1",
        })
        .class(
          classNames(
            "flex size-8 shrink-0 items-center justify-center rounded-[7px]",
            FOCUS_RING_INSET,
            FEEDBACK_MOTION,
            HIT_TARGET,
            active
              ? "bg-select-3 text-ink-1"
              : "text-ink-3 hover:bg-select-2 hover:text-ink-1"
          )
        )
        .on("click", ModelPickerMessage.PickedTab({ tab }))
        .children(glyph);
    };

    const clearRow = (index: number) => {
      const highlighted = model.highlighted === index;
      const button = h.button
        .attrs({
          type: "button",
          "data-model": "",
          "aria-current": Option.isNone(props.selected) ? "true" : undefined,
        })
        .class(
          classNames(
            "flex min-w-0 flex-1 items-center gap-2 rounded-[7px] px-2 py-1.5 text-start",
            TYPE.small,
            FOCUS_RING_INSET,
            HIT_HEIGHT
          )
        )
        .on("click", ModelPickerMessage.PickedModel({ spec: Option.none() }))
        .children(
          Icon(h, "Sparkles", "small"),
          h.span
            .class("min-w-0 flex-1 truncate", WEIGHT_MEDIUM)
            .children(props.fallbackLabel),
          Option.isNone(props.selected) && Icon(h, "Check", "small")
        );

      return h.div
        .key("model-clear")
        .attrs({
          "data-slot": "model-option",
          "data-highlighted": highlighted ? "true" : undefined,
        })
        .class(
          classNames(
            "flex items-center rounded-[7px]",
            FEEDBACK_MOTION,
            highlighted || Option.isNone(props.selected)
              ? "bg-select-2 text-ink-1"
              : "text-ink-2 hover:bg-select-1 hover:text-ink-1"
          )
        )
        .children(highlighted ? button.ref(HighlightedOption) : button);
    };

    const modelRow = (row: PickerRow, index: number) => {
      const highlighted = model.highlighted === index;
      const isSelected = Option.exists(
        parsedSelected,
        (current) => current.baseSpec === row.parsed.baseSpec
      );
      const pick = h.button
        .attrs({
          type: "button",
          "data-model": row.spec,
          "aria-current": isSelected ? "true" : undefined,
        })
        .class(
          classNames(
            "flex min-w-0 flex-1 items-center gap-2 rounded-[7px] px-2 py-1.5 text-start",
            FOCUS_RING_INSET,
            HIT_HEIGHT
          )
        )
        .on(
          "click",
          ModelPickerMessage.PickedModel({ spec: Option.some(row.spec) })
        )
        .children(
          ProviderMark(h, row.spec, "small"),
          h.span
            .class("flex min-w-0 flex-1 flex-col")
            .children(
              h.span
                .class("truncate text-ink-1", TYPE.small, WEIGHT_MEDIUM)
                .children(row.parsed.shortName),
              h.span
                .class(
                  "truncate font-(family-name:--font-code) text-ink-3",
                  TYPE.micro
                )
                .children(`${row.provider.label} · ${row.parsed.modelId}`)
            ),
          isSelected && Icon(h, "Check", "small")
        );

      return h.div
        .key(row.spec)
        .attrs({
          "data-slot": "model-option",
          "data-highlighted": highlighted ? "true" : undefined,
          "data-favorite": row.favorite ? "true" : "false",
        })
        .class(
          classNames(
            "flex items-center gap-0.5 rounded-[7px] pe-0.5",
            FEEDBACK_MOTION,
            highlighted && "bg-select-2",
            !highlighted && isSelected && "bg-select-3",
            !highlighted && !isSelected && "hover:bg-select-1"
          )
        )
        .children(
          highlighted ? pick.ref(HighlightedOption) : pick,
          h.button
            .attrs({
              type: "button",
              "data-star": row.spec,
              "aria-pressed": row.favorite ? "true" : "false",
              "aria-label": row.favorite
                ? `Remove ${row.parsed.shortName} from favorites`
                : `Add ${row.parsed.shortName} to favorites`,
              title: row.favorite
                ? "Remove from favorites"
                : "Add to favorites",
            })
            .class(
              classNames(
                "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] hover:bg-select-2",
                FOCUS_RING_INSET,
                FEEDBACK_MOTION,
                HIT_TARGET,
                row.favorite
                  ? "text-tone-waiting"
                  : "text-ink-3 hover:text-ink-1"
              )
            )
            .on(
              "click",
              ModelPickerMessage.ToggledFavorite({
                model: row.spec,
                favorite: !row.favorite,
              })
            )
            .children(Icon(h, row.favorite ? "StarFilled" : "Star", "small"))
        );
    };

    const emptyText = emptyTextOf(view);
    const listId = `${props.triggerLabel.replaceAll(/\s+/gu, "-").toLowerCase()}-models`;

    const popover = model.open && [
      h.div
        .key("model-picker-backdrop")
        .attr("aria-hidden", "true")
        .class("fixed inset-0 z-(--layer-popover) max-sm:bg-scrim")
        .on("click", ModelPickerMessage.Closed()),
      h.div
        .key("model-picker-dialog")
        .attrs({
          role: "dialog",
          "aria-label": props.triggerLabel,
          "data-slot": "model-picker-popover",
        })
        .class(
          classNames(
            "cairn-popover z-[51] flex flex-col overflow-hidden bg-surface-overlay text-ink-1 shadow-(--elevation-3)",
            "max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[80dvh] max-sm:rounded-t-(--radius-large) max-sm:pb-[env(safe-area-inset-bottom)]",
            "sm:absolute sm:w-[min(26rem,calc(100vw-4rem))] sm:rounded-(--radius-large)",
            props.placement === "up"
              ? "sm:bottom-[calc(100%+8px)] sm:left-0 sm:origin-bottom-left"
              : "sm:top-[calc(100%+6px)] sm:right-0 sm:origin-top-right"
          )
        )
        .on("keydown", pickerKey, { preventDefault: true })
        .children(
          h.div
            .class(
              "flex min-h-12 shrink-0 items-center gap-2 border-b border-stroke-1 ps-4 pe-2 sm:hidden"
            )
            .children(
              h.span
                .class("min-w-0 flex-1 truncate", TYPE.ui, WEIGHT_MEDIUM)
                .children(props.triggerLabel),
              IconButton(
                h,
                {
                  ...buttonDefaults<ModelPickerMessage>(),
                  variant: "ghost",
                  size: "small",
                  onPress: Option.some(ModelPickerMessage.Closed()),
                },
                "Close",
                Icon(h, "X", "small")
              )
            ),
          h.div
            .class(
              classNames(
                "grid min-h-0 flex-1",
                view.searching
                  ? "grid-cols-1"
                  : "grid-cols-[46px_minmax(0,1fr)] max-sm:grid-cols-[52px_minmax(0,1fr)]"
              )
            )
            .children(
              h.div
                .attrs({
                  role: "tablist",
                  "aria-label": "Model groups",
                  "aria-orientation": "vertical",
                })
                .class(
                  view.searching
                    ? "hidden"
                    : "flex flex-col items-center gap-1 overflow-y-auto border-r border-stroke-1 bg-select-1 py-2"
                )
                .on("keydown", railKey, { preventDefault: true })
                .children(
                  !view.searching &&
                    view.favorites.length > 0 &&
                    railTab(
                      FAVORITES_TAB,
                      "Favorites",
                      Icon(h, "StarFilled", "small")
                    ),
                  !view.searching &&
                    view.catalog.map((provider) =>
                      railTab(
                        provider.id,
                        provider.label,
                        ProviderMark(h, provider.id, "small")
                      )
                    )
                ),
              h.div.class("flex min-h-0 min-w-0 flex-col").children(
                h.div
                  .class(
                    "flex items-center gap-2 border-b border-stroke-1 px-3 py-2 text-ink-3"
                  )
                  .children(
                    Icon(h, "Search", "small"),
                    h.input
                      .ref(SearchField)
                      .attrs({
                        type: "text",
                        "aria-label": "Search models",
                        "aria-controls": listId,
                        placeholder: "Search models across providers...",
                        autocomplete: "off",
                        enterkeyhint: "go",
                      })
                      .class(
                        "min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3",
                        TYPE.small,
                        TOUCH_INPUT_TEXT
                      )
                      .value(model.query)
                      .on("input", ({ value }) =>
                        ModelPickerMessage.UpdatedQuery({ text: value })
                      )
                  ),
                h.div
                  .attrs({
                    id: listId,
                    role: "group",
                    "aria-label": listLabelOf(view),
                  })
                  .class(
                    "flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5 sm:max-h-72"
                  )
                  .children(
                    clearOffset > 0 && clearRow(0),
                    view.rows.length === 0
                      ? h.p
                          .class("px-2 py-5 text-center text-ink-3", TYPE.small)
                          .children(emptyText)
                      : view.rows.map((row, index) =>
                          modelRow(row, index + clearOffset)
                        )
                  )
              )
            ),
          Option.isSome(model.problem) &&
            h.p
              .attr("role", "alert")
              .class(
                "border-t border-stroke-1 px-3 py-2 text-tone-failed",
                TYPE.small
              )
              .children(model.problem.value),
          props.showThinking &&
            Option.isSome(props.selected) &&
            h.div
              .class(
                "flex shrink-0 items-center justify-between gap-2 border-t border-stroke-1 bg-select-1 px-3 py-2"
              )
              .children(
                h.span
                  .class("text-ink-3", TYPE.micro, WEIGHT_MEDIUM)
                  .children("Thinking"),
                h.div
                  .attrs({ role: "group", "aria-label": "Thinking level" })
                  .class(
                    "inline-flex gap-0.5 rounded-[7px] bg-surface-sunken p-0.5"
                  )
                  .children(
                    THINKING_CHOICES.map((level) => {
                      const pressed = currentThinking === level;
                      const choice = h.button.key(level);

                      return (
                        level === thinkingFocus
                          ? choice.ref(ThinkingChoice)
                          : choice
                      )
                        .attrs({
                          type: "button",
                          "aria-pressed": pressed ? "true" : "false",
                        })
                        .class(
                          classNames(
                            "h-[22px] rounded-[5px] px-2 max-sm:h-8 max-sm:px-3",
                            TYPE.micro,
                            WEIGHT_MEDIUM,
                            FOCUS_RING_INSET,
                            FEEDBACK_MOTION,
                            pressed
                              ? "bg-select-3 text-ink-1 shadow-xs"
                              : "text-ink-3 hover:text-ink-1"
                          )
                        )
                        .on(
                          "click",
                          ModelPickerMessage.PickedThinking({ level })
                        )
                        .children(thinkingLabel(level));
                    })
                  )
              )
        ),
    ];

    return h.div
      .attrs({ "data-slot": "model-picker" })
      .class("relative inline-flex max-w-full min-w-0")
      .children(trigger, popover);
  },
});
