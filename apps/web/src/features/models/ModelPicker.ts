import { BRAIN_KEY } from "@cairn/domain/Ids";
import { ModelSpec, ThinkingLevel } from "@cairn/domain/Types";
import type { ProviderLine } from "@cairn/domain/views/SettingsView";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  FOCUS_RING_INSET,
  PRESS_FEEDBACK,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon, ProviderMark } from "../../kit/Icons.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import {
  parseModelSpec,
  thinkingLabel,
  withThinkingLevel,
} from "./ModelSpecDisplay.ts";

export const ModelPickerPlacement = Schema.Literals(["up", "down"]);

export const ModelPickerProps = Schema.Struct({
  selected: Schema.Option(Schema.String),
  fallbackLabel: Schema.String,
  triggerLabel: Schema.String,
  placement: ModelPickerPlacement,
  showThinking: Schema.Boolean,
  excludeBridge: Schema.Boolean,
  allowClear: Schema.Boolean,
  readOnlyNote: Schema.Option(Schema.String),
});

export type ModelPickerProps = typeof ModelPickerProps.Type;

export const ModelPickerModel = Schema.Struct({
  open: Schema.Boolean,
  providerFilter: Schema.String,
  query: Schema.String,
});

export type ModelPickerModel = typeof ModelPickerModel.Type;

export const ModelPickerMessage = UiSchema.TaggedEnum({
  Toggled: {},
  Closed: {},
  PickedProvider: { provider: Schema.String },
  UpdatedQuery: { text: Schema.String },
  PickedModel: { spec: Schema.Option(ModelSpec) },
  PickedThinking: { level: ThinkingLevel },
});

export type ModelPickerMessage = typeof ModelPickerMessage.Type;

export const ModelPickerEvents = UiSchema.TaggedEnum({
  Selected: { spec: Schema.Option(ModelSpec) },
});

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

const THINKING_CHOICES: ReadonlyArray<ThinkingLevel> = [
  "off",
  "low",
  "medium",
  "high",
];

const decodeModelSpec = Schema.decodeUnknownOption(ModelSpec);

interface CatalogProvider {
  readonly id: string;
  readonly label: string;
  readonly models: ReadonlyArray<ModelSpec>;
}

const catalogOf = (
  providers: ReadonlyArray<ProviderLine>,
  excludeBridge: boolean
): ReadonlyArray<CatalogProvider> => {
  const out: Array<CatalogProvider> = [];

  for (const line of providers) {
    if (line.account._tag !== "Connected") {
      continue;
    }

    const connected = line.account;

    if (excludeBridge && connected.provider === "claude-bridge") {
      continue;
    }

    const models =
      connected.enabledModels.length > 0
        ? connected.enabledModels
        : connected.availableModels;

    if (models.length === 0) {
      continue;
    }

    out.push({
      id: connected.provider,
      label: connected.label,
      models,
    });
  }

  return out;
};

export const ModelPickerNoDeps = ModelPickerDef.make({
  init: () => ({
    open: false,
    providerFilter: "all",
    query: "",
  }),
  update: {
    Toggled: ($) =>
      $.evolve({
        open: (open) => !open,
        query: "",
      }),
    Closed: ($) => $.evolve({ open: false, query: "" }),
    PickedProvider: ($, { provider }) => $.evolve({ providerFilter: provider }),
    UpdatedQuery: ($, { text }) => $.evolve({ query: text }),
    PickedModel: ($, { spec }) => {
      if (Option.isSome($.props.readOnlyNote)) {
        return $.evolve({ open: false, query: "" });
      }

      return $.evolve({ open: false, query: "" }).emit(
        ModelPickerEvents.Selected({ spec })
      );
    },
    PickedThinking: ($, { level }) => {
      if (
        Option.isSome($.props.readOnlyNote) ||
        Option.isNone($.props.selected)
      ) {
        return $.model;
      }

      const next = decodeModelSpec(
        withThinkingLevel($.props.selected.value, Option.some(level))
      );

      if (Option.isNone(next)) {
        return $.model;
      }

      return $.emit(ModelPickerEvents.Selected({ spec: next }));
    },
  },
  view: (h, model) => {
    const { props } = h;
    const rawSettings = AsyncResult.isSuccess(h.queries.settings)
      ? h.queries.settings.value.state
      : Option.none();
    const providers = Option.match(rawSettings, {
      onNone: (): ReadonlyArray<CatalogProvider> => [],
      onSome: (shown) => catalogOf(shown.providers, props.excludeBridge),
    });

    const parsedSelected = Option.map(props.selected, parseModelSpec);
    const currentThinking: ThinkingLevel = Option.match(parsedSelected, {
      onNone: () => "off",
      onSome: (parsed) => Option.getOrElse(parsed.thinking, () => "off"),
    });

    const trimmedQuery = model.query.trim().toLowerCase();
    const filteredModels = providers.flatMap((provider) =>
      provider.models
        .filter((spec) => {
          if (trimmedQuery !== "") {
            const parsed = parseModelSpec(spec);

            return `${provider.label} ${parsed.shortName} ${spec}`
              .toLowerCase()
              .includes(trimmedQuery);
          }

          return (
            model.providerFilter === "all" ||
            model.providerFilter === provider.id
          );
        })
        .map((spec) => ({ provider, spec, parsed: parseModelSpec(spec) }))
    );

    const readOnly = Option.isSome(props.readOnlyNote);

    const trigger = h.button
      .attrs({
        type: "button",
        "data-slot": "model-picker-trigger",
        "aria-label": props.triggerLabel,
        "aria-expanded": model.open ? "true" : "false",
        "aria-haspopup": "dialog",
      })
      .class(
        classNames(
          "inline-flex h-7 max-w-full min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-(--radius-small) px-2 text-ink-2 hover:bg-select-1 hover:text-ink-1",
          TYPE.small,
          WEIGHT_MEDIUM,
          FOCUS_RING,
          FEEDBACK_MOTION,
          PRESS_FEEDBACK,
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

    const popover = model.open && [
      h.div
        .key("model-picker-backdrop")
        .attr("aria-hidden", "true")
        .class("fixed inset-0 z-(--layer-popover)")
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
            "cairn-popover absolute z-[51] w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-(--radius-large) bg-surface-overlay text-ink-1 shadow-(--elevation-3)",
            props.placement === "up"
              ? "bottom-[calc(100%+8px)] left-0 origin-bottom-left"
              : "top-[calc(100%+6px)] right-0 origin-top-right"
          )
        )
        .children(
          Option.isSome(props.readOnlyNote) &&
            h.div
              .class(
                "border-b border-stroke-1 bg-select-1 px-3 py-2 text-ink-2",
                TYPE.micro
              )
              .children(props.readOnlyNote.value),
          h.div.class("grid min-h-48 grid-cols-[42px_minmax(0,1fr)]").children(
            h.div
              .attrs({
                role: "tablist",
                "aria-label": "Providers",
              })
              .class(
                "flex flex-col items-center gap-1 border-r border-stroke-1 bg-select-1 py-2"
              )
              .children(
                h.button
                  .attrs({
                    type: "button",
                    role: "tab",
                    "aria-selected":
                      model.providerFilter === "all" ? "true" : "false",
                    "aria-label": "All providers",
                    title: "All providers",
                  })
                  .class(
                    classNames(
                      "flex size-7 items-center justify-center rounded-[7px]",
                      FOCUS_RING_INSET,
                      FEEDBACK_MOTION,
                      model.providerFilter === "all"
                        ? "bg-select-3 text-ink-1"
                        : "text-ink-3 hover:bg-select-2 hover:text-ink-1"
                    )
                  )
                  .on(
                    "click",
                    ModelPickerMessage.PickedProvider({ provider: "all" })
                  )
                  .children(Icon(h, "Sparkles", "small")),
                providers.map((provider) =>
                  h.button
                    .key(provider.id)
                    .attrs({
                      type: "button",
                      role: "tab",
                      "aria-selected":
                        model.providerFilter === provider.id ? "true" : "false",
                      "aria-label": provider.label,
                      title: provider.label,
                    })
                    .class(
                      classNames(
                        "flex size-7 items-center justify-center rounded-[7px]",
                        FOCUS_RING_INSET,
                        FEEDBACK_MOTION,
                        model.providerFilter === provider.id
                          ? "bg-select-3 text-ink-1"
                          : "text-ink-3 hover:bg-select-2 hover:text-ink-1"
                      )
                    )
                    .on(
                      "click",
                      ModelPickerMessage.PickedProvider({
                        provider: provider.id,
                      })
                    )
                    .children(ProviderMark(h, provider.id, "small"))
                )
              ),
            h.div.class("flex min-w-0 flex-col").children(
              h.div
                .class(
                  "flex items-center gap-2 border-b border-stroke-1 px-3 py-2 text-ink-3"
                )
                .children(
                  Icon(h, "Search", "small"),
                  h.input
                    .attrs({
                      type: "text",
                      "aria-label": "Search models",
                      placeholder: "Search models across providers...",
                      autocomplete: "off",
                    })
                    .class(
                      "min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3",
                      TYPE.small
                    )
                    .value(model.query)
                    .on("input", ({ value }) =>
                      ModelPickerMessage.UpdatedQuery({ text: value })
                    )
                ),
              h.div
                .class("flex max-h-56 flex-col gap-0.5 overflow-y-auto p-1.5")
                .children(
                  props.allowClear &&
                    !readOnly &&
                    trimmedQuery === "" &&
                    h.button
                      .attrs({
                        type: "button",
                        "data-slot": "model-option",
                      })
                      .class(
                        classNames(
                          "flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-start",
                          TYPE.small,
                          FOCUS_RING_INSET,
                          FEEDBACK_MOTION,
                          Option.isNone(props.selected)
                            ? "bg-select-3 text-ink-1"
                            : "text-ink-2 hover:bg-select-1 hover:text-ink-1"
                        )
                      )
                      .on(
                        "click",
                        ModelPickerMessage.PickedModel({ spec: Option.none() })
                      )
                      .children(
                        Icon(h, "Sparkles", "small"),
                        h.span
                          .class("min-w-0 flex-1 truncate", WEIGHT_MEDIUM)
                          .children(props.fallbackLabel),
                        Option.isNone(props.selected) &&
                          Icon(h, "Check", "small")
                      ),
                  filteredModels.length === 0
                    ? h.p
                        .class("px-2 py-5 text-center text-ink-3", TYPE.small)
                        .children(
                          providers.length === 0
                            ? "No enabled models yet. Enable models in Settings."
                            : "No matching models."
                        )
                    : filteredModels.map(({ provider, spec, parsed }) => {
                        const isSelected = Option.exists(
                          parsedSelected,
                          (current) => current.baseSpec === parsed.baseSpec
                        );

                        return h.button
                          .key(spec)
                          .attrs({
                            type: "button",
                            "data-slot": "model-option",
                            "data-model": spec,
                            disabled: readOnly ? "" : undefined,
                          })
                          .class(
                            classNames(
                              "flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-start",
                              FOCUS_RING_INSET,
                              FEEDBACK_MOTION,
                              isSelected
                                ? "bg-select-3 text-ink-1"
                                : "text-ink-1 hover:bg-select-1",
                              readOnly && "cursor-default opacity-80"
                            )
                          )
                          .on(
                            "click",
                            ModelPickerMessage.PickedModel({
                              spec: Option.some(spec),
                            })
                          )
                          .children(
                            ProviderMark(h, spec, "small"),
                            h.span
                              .class("flex min-w-0 flex-1 flex-col")
                              .children(
                                h.span
                                  .class(
                                    "truncate text-ink-1",
                                    TYPE.small,
                                    WEIGHT_MEDIUM
                                  )
                                  .children(parsed.shortName),
                                h.span
                                  .class(
                                    "truncate font-(family-name:--font-code) text-ink-3",
                                    TYPE.micro
                                  )
                                  .children(
                                    `${provider.label} · ${parsed.modelId}`
                                  )
                              ),
                            isSelected && Icon(h, "Check", "small")
                          );
                      })
                )
            )
          ),
          props.showThinking &&
            !readOnly &&
            Option.isSome(props.selected) &&
            h.div
              .class(
                "flex items-center justify-between gap-2 border-t border-stroke-1 bg-select-1 px-3 py-2"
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

                      return h.button
                        .key(level)
                        .attrs({
                          type: "button",
                          "aria-pressed": pressed ? "true" : "false",
                        })
                        .class(
                          classNames(
                            "h-[22px] rounded-[5px] px-2",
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
