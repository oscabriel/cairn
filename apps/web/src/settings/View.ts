// The settings page (plan look track L7), over the settings Submodel, its Messages and update, in
// the Stone look, under L6's chat header, which already says "Settings", so the page draws no
// header of its own. Sections are titled groups of
// rows on one raised box with hairlines between rows; each row has its title, what it does, and
// its control (a select or a switch, `Controls.ts`) at its own width on the right, wrapping under
// the text only when the row has no room for both. Statuses are status chips (a provider ready, a
// credential missing); plan windows are grey bars, with the waiting tone only on a spent one. The
// model list is folded until opened, so the page reads as settings, not as a catalog
// (the user, 2026-11-01: too dense, and every select ran the row's full width). A setting whose
// feature has no surface is hidden while that is so, and its stored value kept (U-10, ADR 0050):
// Confirm thread deletion (no view deletes a thread), Auto-settle (no view draws the settled
// shelf) and Diff layout (the diff panel is off). The Keyboard section lists every key the shell
// answers (U-11), from the shell's own table.

import { BRIDGE_PROVIDER } from "@cairn/client-logic/Meters";
import { skillsPromptTokens } from "@cairn/client-logic/SkillsPrompt";
import type { ExecutorStatus } from "@cairn/protocol/Executor";
import type { ModelCatalog, ProviderStatus } from "@cairn/protocol/Models";
import type { ServerSettings } from "@cairn/protocol/Settings";
import type { SkillList } from "@cairn/protocol/Skills";
import type { PlanWindow, ProviderUsage } from "@cairn/protocol/Usage";
import { Array, Option } from "effect";
import type { Html } from "effect/ui/html";

import * as AsyncData from "../AsyncData.ts";
import { DIFF_PANEL_ENABLED } from "../diff/Panel.ts";
import { keyboardRowsOf } from "../shell/Keys.ts";
import { button, buttonDefaults } from "../ui/Button.ts";
import type { Child } from "../ui/Child.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { glyph } from "../ui/Glyph.ts";
import type { StatusMark } from "../ui/Glyph.ts";
import { kbd } from "../ui/Kbd.ts";
import { ChevronRight } from "../ui/Phosphor.ts";
import { statusChip } from "../ui/StatusChip.ts";
import type { Tone } from "../ui/Tone.ts";
import type {
  BooleanSettingKey,
  ChoiceSettingKey,
  ClientSettings,
} from "./ClientSettings.ts";
import { select, switchControl } from "./Controls.ts";
import type { SelectOption } from "./Controls.ts";
import { Message } from "./Message.ts";
import type { Model, OwnerModel, SettingsContext } from "./Model.ts";
import { formatDayTime, formatUsed } from "./Time.ts";
import { modelValue } from "./Update.ts";

type H = Html.H<Message>;

/**
 * What the page draws from: its own Model, with this device's settings and the plan windows from
 * the settings component, the root's context, and its notice or, after it, the component's.
 */
export interface ViewModel extends Model {
  readonly clientLoaded: boolean;
  readonly client: ClientSettings;
  readonly usage: OwnerModel["usage"];
  readonly context: SettingsContext;
}

/** The view's Model from the page's Model, the settings component's and the root's context. */
export const viewModelOf = (
  model: Model,
  owner: OwnerModel,
  context: SettingsContext
): ViewModel => ({
  ...model,
  clientLoaded: owner.clientLoaded,
  client: owner.client,
  usage: owner.usage,
  notice: Option.orElse(model.notice, () => owner.notice),
  context,
});

/** What the page places in its sections: the push toggle, and whether keys read as Apple's. */
export interface SettingsViewInputs<R = never> {
  readonly notifications: Child<Message, R>;
  readonly isMac: boolean;
}

/**
 * Whether each setting whose feature can lack a surface is drawn now (U-10, ADR 0050). No view
 * deletes a thread (only the scratch thread's Clear), so Confirm thread deletion has nothing to
 * ask; no view draws the settled shelf and the sweep is off, so Auto-settle moves nothing; Diff
 * layout lays out the diff panel, off while `DIFF_PANEL_ENABLED` is.
 */
const SURFACED: Readonly<
  Record<"confirm-delete" | "auto-settle" | "diff-layout", boolean>
> = {
  "confirm-delete": false,
  "auto-settle": false,
  "diff-layout": DIFF_PANEL_ENABLED,
};

const none = Option.none<string>();

// ---------------------------------------------------------------------------------------------
// Layout

/** The page: its own scroll, a readable column, the sections apart. */
const page = <R>(
  h: H,
  children: ReadonlyArray<Child<Message, R>>
): Child<Message, R> =>
  h.div.class("flex min-h-0 flex-1 flex-col").children(
    h.div
      .attr("data-settings-page-scroll", "")
      .class("flex-1 overflow-y-auto [scrollbar-gutter:stable_both-edges]")
      .children(
        h.div
          .class(
            "mx-auto flex w-full max-w-3xl flex-col gap-(--space-6) px-(--space-3) pt-(--space-6) pb-(--space-12) sm:px-(--space-6)"
          )
          .children(...children)
      )
  );

/** A titled section whose rows share one raised box, a hairline between rows. */
const section = <R = never>(
  h: H,
  config: {
    readonly id: string;
    readonly title: string;
    readonly headerAction: Option.Option<Child<Message>>;
  },
  rows: ReadonlyArray<Child<Message, R>>
): Child<Message, R> =>
  h.section
    .id(config.id)
    .attr("data-testid", `settings-section-${config.id}`)
    .class("flex flex-col gap-(--space-2)")
    .children(
      h.div
        .attr("data-settings-scroll-target", "")
        .class(
          "flex min-h-7 items-center justify-between gap-(--space-4) px-(--space-1)"
        )
        .children(
          h.h2
            .class(classNames("text-ink-2", TYPE.ui, WEIGHT_MEDIUM))
            .children(config.title),
          Option.getOrElse(config.headerAction, () => null)
        ),
      h.div
        .class(
          "overflow-hidden rounded-(--radius-large) border border-stroke-1 bg-surface-raised [&>*+*]:border-t [&>*+*]:border-stroke-1"
        )
        .children(...rows)
    );

/**
 * A row's line: the text and the control side by side, the control wrapping under the text when
 * the row is too narrow for both. The text gives up width first, down to 12rem.
 */
const ROW_LINE =
  "flex flex-wrap items-center justify-between gap-x-(--space-4) gap-y-(--space-2)";

const ROW_TEXT = "flex min-w-0 flex-[1_1_12rem] flex-col gap-(--space-0-5)";

/** The control at its own width, never wider than the row. */
const ROW_CONTROL =
  "flex min-w-0 max-w-full shrink-0 items-center justify-end gap-(--space-2)";

/** A row: its title, what it does and its status on the left, its control on the right. */
const settingsRow = (
  h: H,
  config: {
    readonly id: string;
    readonly title: string;
    readonly description: Option.Option<string>;
    readonly status: Option.Option<Child>;
    readonly control: Option.Option<Child<Message>>;
  },
  children: ReadonlyArray<Child<Message>> = []
): Child<Message> =>
  h.div
    .attr("data-slot", "settings-row")
    .attr("data-settings-row", config.id)
    .class("px-(--space-4) py-(--space-3)")
    .children(
      h.div.class(ROW_LINE).children(
        h.div.class(ROW_TEXT).children(
          h.h3
            .class(classNames("text-ink-1", TYPE.ui, WEIGHT_MEDIUM))
            .children(config.title),
          Option.match(config.description, {
            onNone: () => null,
            onSome: (description) =>
              h.p
                .class(classNames("text-ink-2", TYPE.small))
                .children(description),
          }),
          Option.match(config.status, {
            onNone: () => null,
            onSome: (status) =>
              h.div
                .attr("data-testid", `settings-status-${config.id}`)
                .class(classNames("text-ink-3", TYPE.small))
                .children(status),
          })
        ),
        Option.match(config.control, {
          onNone: () => null,
          onSome: (control) => h.div.class(ROW_CONTROL).children(control),
        })
      ),
      ...children
    );

const row = (
  h: H,
  id: string,
  title: string,
  description: Option.Option<string>,
  control: Option.Option<Child<Message>>,
  status: Option.Option<Child> = Option.none()
): Child<Message> =>
  settingsRow(h, { id, title, description, status, control });

// ---------------------------------------------------------------------------------------------
// Controls

const choice = (
  h: H,
  id: string,
  label: string,
  value: string,
  options: ReadonlyArray<SelectOption>,
  onChange: (value: string) => Message,
  isDisabled = false
): Child<Message> =>
  select(h, { id, label, value, options, isDisabled, onChange });

const toggle = (
  h: H,
  id: string,
  label: string,
  isChecked: boolean,
  onToggle: (isChecked: boolean) => Message
): Child<Message> =>
  switchControl(h, {
    id,
    label,
    showLabel: false,
    isChecked,
    isDisabled: false,
    onToggle,
  });

const clientChoice = (
  h: H,
  client: ClientSettings,
  key: ChoiceSettingKey,
  label: string,
  options: ReadonlyArray<SelectOption>
): Child<Message> =>
  choice(h, `settings-${key}`, label, String(client[key]), options, (value) =>
    Message.SelectedClientSetting({ key, value })
  );

const clientToggle = (
  h: H,
  client: ClientSettings,
  key: BooleanSettingKey,
  label: string
): Child<Message> =>
  toggle(h, `settings-${key}`, label, client[key], (isChecked) =>
    Message.ToggledClientSetting({ key, isChecked })
  );

const sizes = (from: number, to: number): ReadonlyArray<SelectOption> =>
  Array.range(from, to).map((size) => ({
    value: String(size),
    label: `${size}px`,
  }));

/** What a section says while its answer is missing. */
const loading = (h: H, id: string): ReadonlyArray<Child<Message>> => [
  row(
    h,
    `${id}-loading`,
    "Loading",
    Option.some("Asking the brain."),
    Option.none()
  ),
];

/** What a section says while its answer is missing, or why it failed. */
const pending = <A>(
  h: H,
  id: string,
  data: AsyncData.AsyncData<A, string>,
  onData: (value: A) => ReadonlyArray<Child<Message>>
): ReadonlyArray<Child<Message>> =>
  AsyncData.matchData(data, {
    onIdle: () => loading(h, id),
    onLoading: () => loading(h, id),
    onFailure: (message) => [
      row(
        h,
        `${id}-failed`,
        "Not available",
        Option.some(message),
        Option.none()
      ),
    ],
    onData,
  });

// ---------------------------------------------------------------------------------------------
// Sections

const AUTO_SETTLE_DAYS = [0, 1, 3, 7, 14, 30] as const;

const autoSettleLabel = (days: number): string => {
  if (days === 0) {
    return "Never";
  }

  return days === 1 ? "After 1 day" : `After ${days} days`;
};

const autoSettleOptions = (current: number): ReadonlyArray<SelectOption> =>
  Array.dedupe([...AUTO_SETTLE_DAYS, current])
    .toSorted((left, right) => left - right)
    .map((days) => ({ value: String(days), label: autoSettleLabel(days) }));

const generalSection = (model: ViewModel, h: H): Child<Message> => {
  const { client } = model;

  const autoSettleRows = SURFACED["auto-settle"]
    ? pending(h, "auto-settle", model.server, (settings: ServerSettings) => [
        row(
          h,
          "auto-settle",
          "Auto-settle",
          Option.some(
            "Quiet threads move to the settled shelf on every device."
          ),
          Option.some(
            choice(
              h,
              "settings-auto-settle",
              "Auto-settle",
              String(settings.autoSettleDays),
              autoSettleOptions(settings.autoSettleDays),
              (value) => Message.SelectedAutoSettleDays({ value })
            )
          )
        ),
      ])
    : [];

  return section(
    h,
    { id: "general", title: "General", headerAction: Option.none() },
    [
      row(
        h,
        "send-shortcut",
        "Send shortcut",
        Option.some("What Enter does in the composer."),
        Option.some(
          clientChoice(h, client, "sendShortcut", "Send shortcut", [
            { value: "enter", label: "Enter sends" },
            {
              value: "mod-enter-multiline",
              label: "Mod+Enter sends, Enter adds a line",
            },
            { value: "mod-enter", label: "Mod+Enter sends" },
          ])
        )
      ),
      row(
        h,
        "follow-up",
        "Follow-up behaviour",
        Option.some("What a message sent during a run does."),
        Option.some(
          clientChoice(h, client, "followUpBehavior", "Follow-up behaviour", [
            { value: "queue", label: "Queue after the run" },
            { value: "steer", label: "Steer the run" },
          ])
        )
      ),
      row(
        h,
        "timestamp-format",
        "Timestamp format",
        none,
        Option.some(
          clientChoice(h, client, "timestampFormat", "Timestamp format", [
            { value: "locale", label: "System default" },
            { value: "12-hour", label: "12-hour" },
            { value: "24-hour", label: "24-hour" },
          ])
        )
      ),
      SURFACED["confirm-delete"]
        ? row(
            h,
            "confirm-delete",
            "Confirm thread deletion",
            Option.some("Ask before a thread is deleted."),
            Option.some(
              clientToggle(
                h,
                client,
                "confirmThreadDelete",
                "Confirm thread deletion"
              )
            )
          )
        : null,
      row(
        h,
        "composer-collapse",
        "Collapse the composer on scroll",
        Option.some("Fold the composer while the transcript scrolls up."),
        Option.some(
          clientToggle(
            h,
            client,
            "composerCollapseOnScroll",
            "Collapse the composer on scroll"
          )
        )
      ),
      ...autoSettleRows,
    ]
  );
};

const appearanceSection = (model: ViewModel, h: H): Child<Message> => {
  const { client } = model;

  return section(
    h,
    { id: "appearance", title: "Appearance", headerAction: Option.none() },
    [
      row(
        h,
        "theme",
        "Theme",
        none,
        Option.some(
          clientChoice(h, client, "theme", "Theme", [
            { value: "system", label: "System" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ])
        )
      ),
      row(
        h,
        "font-size-interface",
        "Interface font size",
        none,
        Option.some(
          clientChoice(
            h,
            client,
            "fontSizeInterface",
            "Interface font size",
            sizes(12, 20)
          )
        )
      ),
      row(
        h,
        "font-size-prompt",
        "Composer font size",
        none,
        Option.some(
          clientChoice(
            h,
            client,
            "fontSizePrompt",
            "Composer font size",
            sizes(12, 20)
          )
        )
      ),
      row(
        h,
        "font-size-code",
        "Code font size",
        none,
        Option.some(
          clientChoice(
            h,
            client,
            "fontSizeCode",
            "Code font size",
            sizes(10, 18)
          )
        )
      ),
      row(
        h,
        "chat-width",
        "Chat width",
        none,
        Option.some(
          clientChoice(h, client, "chatWidth", "Chat width", [
            { value: "comfortable", label: "Comfortable" },
            { value: "wide", label: "Wide" },
            { value: "full", label: "Full" },
          ])
        )
      ),
      SURFACED["diff-layout"]
        ? row(
            h,
            "diff-layout",
            "Diff layout",
            none,
            Option.some(
              clientChoice(h, client, "diffLayout", "Diff layout", [
                { value: "stacked", label: "Stacked" },
                { value: "split", label: "Side by side" },
              ])
            )
          )
        : null,
    ]
  );
};

/** Every key the shell answers, each with what it does and its chords (U-11). */
const keyboardSection = (isMac: boolean, h: H): Child<Message> =>
  section(
    h,
    { id: "keyboard", title: "Keyboard", headerAction: Option.none() },
    keyboardRowsOf(isMac).map((each) =>
      row(
        h,
        `key-${each.id}`,
        each.title,
        Option.some(each.description),
        Option.some(
          h.div
            .class("flex flex-wrap items-center gap-(--space-1)")
            .children(...each.keys.map((key) => kbd(h, key)))
        )
      )
    )
  );

const notificationsSection = <R>(
  inputs: SettingsViewInputs<R>,
  h: H
): Child<Message, R> =>
  section(
    h,
    {
      id: "notifications",
      title: "Notifications",
      headerAction: Option.none(),
    },
    [
      h.div
        .class("px-(--space-4) py-(--space-3)")
        .children(inputs.notifications),
    ]
  );

const STATE_LABEL: Readonly<Record<ProviderStatus["state"], string>> = {
  ready: "Ready",
  missing: "No credential",
  refused: "Refused",
  unknown: "Unknown",
};

const STATE_TONE: Readonly<Record<ProviderStatus["state"], Tone>> = {
  ready: "done",
  missing: "waiting",
  refused: "failed",
  unknown: "neutral",
};

const STATE_MARK: Readonly<Record<ProviderStatus["state"], StatusMark>> = {
  ready: "done",
  missing: "needs",
  refused: "failed",
  unknown: "idle",
};

const CREDENTIAL_LABEL: Readonly<Record<ProviderStatus["credential"], string>> =
  {
    "api-key": "API key",
    subscription: "Subscription",
    none: "No credential",
  };

const providerRow = (h: H, provider: ProviderStatus): Child<Message> =>
  row(
    h,
    `provider-${provider.provider}`,
    provider.name,
    Option.orElse(provider.detail, () =>
      Option.some(CREDENTIAL_LABEL[provider.credential])
    ),
    Option.some(
      statusChip(
        h,
        {
          tone: STATE_TONE[provider.state],
          mark: STATE_MARK[provider.state],
          word: STATE_LABEL[provider.state],
        },
        { "data-testid": `provider-state-${provider.provider}` }
      )
    )
  );

const windowLine = (
  h: H,
  window: PlanWindow,
  client: ClientSettings
): Child<Message> =>
  h.li
    .attr("data-testid", `plan-window-${window.id}`)
    .class("flex flex-col gap-(--space-1) py-(--space-1-5)")
    .children(
      h.div
        .class(
          classNames(
            "flex items-center justify-between gap-(--space-3)",
            TYPE.small
          )
        )
        .children(
          h.span.class("text-ink-1").children(window.label),
          h.span
            .class(
              window.exhausted ? "text-tone-waiting" : "text-ink-2 tabular-nums"
            )
            .children(
              window.exhausted ? "Limited" : `${formatUsed(window.used)} used`,
              ...Option.match(window.resetsAt, {
                onNone: () => [],
                onSome: (at) => [
                  `, resets ${formatDayTime(at, client.timestampFormat)}`,
                ],
              })
            )
        ),
      h.div
        .class("h-1 overflow-hidden rounded-(--radius-round) bg-select-2")
        .children(
          h.div
            .class(
              window.exhausted ? "h-full bg-tone-waiting" : "h-full bg-ink-2"
            )
            .style({
              width: `${Math.round(Option.getOrElse(window.used, () => 0) * 100)}%`,
            })
        )
    );

const planWindows = (h: H, model: ViewModel): Child<Message> => {
  const usage: Option.Option<ProviderUsage> = Option.flatMap(
    model.usage,
    (snapshot) =>
      Array.findFirst(
        snapshot.providers,
        (provider) => provider.provider === BRIDGE_PROVIDER
      )
  );

  return Option.match(usage, {
    onNone: () =>
      row(
        h,
        "plan-windows",
        "Claude plan windows",
        Option.some(
          "No plan windows reported yet. They appear once Claude is set up and probed."
        ),
        Option.none()
      ),
    onSome: (provider) =>
      settingsRow(
        h,
        {
          id: "plan-windows",
          title: "Claude plan windows",
          description: Option.some(
            "How much of each Claude subscription window is spent."
          ),
          status: Option.map(
            provider.checkedAt,
            (at) => `Checked ${formatDayTime(at, model.client.timestampFormat)}`
          ),
          control: Option.none(),
        },
        [
          h.ul
            .class("pt-(--space-1)")
            .children(
              ...provider.windows.map((window) =>
                windowLine(h, window, model.client)
              )
            ),
        ]
      ),
  });
};

const GENERATION_CAPS = Array.range(1, 16).map((cap) => ({
  value: String(cap),
  label: cap === 1 ? "1 at a time" : `${cap} at a time`,
}));

const bridgeRows = (
  h: H,
  settings: ServerSettings
): ReadonlyArray<Child<Message>> => [
  row(
    h,
    "bridge-enabled",
    "Claude through the subscription",
    Option.some(
      "Offers Claude models through Claude Code. Off, no new Claude turn starts; threads already on Claude keep their history."
    ),
    Option.some(
      toggle(
        h,
        "settings-bridge-enabled",
        "Claude through the subscription",
        settings.bridgeEnabled,
        (isChecked) => Message.ToggledBridge({ isChecked })
      )
    )
  ),
  row(
    h,
    "bridge-cap",
    "Claude generations at once",
    Option.some("More wait for a Claude slot."),
    Option.some(
      choice(
        h,
        "settings-bridge-cap",
        "Claude generations at once",
        String(settings.bridgeGenerationCap),
        GENERATION_CAPS,
        (value) => Message.SelectedGenerationCap({ value }),
        !settings.bridgeEnabled
      )
    )
  ),
];

const titleModelRow = (
  h: H,
  settings: ServerSettings,
  catalog: ModelCatalog
): Child<Message> =>
  row(
    h,
    "title-model",
    "Title model",
    Option.some("The model that names new threads and their branches."),
    Option.some(
      choice(
        h,
        "settings-title-model",
        "Title model",
        Option.match(settings.titleModel, {
          onNone: () => "",
          onSome: modelValue,
        }),
        [
          { value: "", label: "First line of the message" },
          ...catalog.models
            .filter((listing) => listing.available)
            .map((listing) => ({
              value: modelValue(listing),
              label: listing.name,
            })),
        ],
        (value) => Message.SelectedTitleModel({ value })
      )
    )
  );

/**
 * Every model pi's configuration lists, folded under one row until opened: the model picker is
 * where a model is chosen, so this list is for looking something up.
 */
const modelList = (h: H, catalog: ModelCatalog): Child<Message> =>
  h.details
    .attr("data-slot", "settings-row")
    .attr("data-settings-row", "models")
    .class("group/models")
    .children(
      h.summary
        .class(
          classNames(
            "flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-(--space-4) gap-y-(--space-2) px-(--space-4) py-(--space-3) hover:bg-select-1 [&::-webkit-details-marker]:hidden",
            HIT_HEIGHT,
            FOCUS_RING_INSET,
            FEEDBACK_MOTION
          )
        )
        .children(
          h.div
            .class(ROW_TEXT)
            .children(
              h.h3
                .class(classNames("text-ink-1", TYPE.ui, WEIGHT_MEDIUM))
                .children("All models"),
              h.p
                .class(classNames("text-ink-2", TYPE.small))
                .children(
                  `${catalog.models.length} ${catalog.models.length === 1 ? "model" : "models"} from pi's configuration. New threads start on ${catalog.defaults.model.provider}/${catalog.defaults.model.modelId}.`
                )
            ),
          h.span
            .class(
              classNames(
                "flex shrink-0 items-center gap-(--space-1) text-ink-2",
                TYPE.small
              )
            )
            .children(
              h.span.class("group-open/models:hidden").children("Show"),
              h.span.class("hidden group-open/models:inline").children("Hide"),
              h.span
                .class(
                  "flex transition-transform duration-(--duration-feedback) group-open/models:rotate-90"
                )
                .children(glyph(h, ChevronRight, "chevron-right", "regular"))
            )
        ),
      h.ul
        .attr("data-testid", "settings-model-list")
        .class(
          "flex flex-col border-t border-stroke-1 px-(--space-4) py-(--space-2)"
        )
        .children(
          ...catalog.models.map((listing) =>
            h.li
              .key(modelValue(listing))
              .class(
                classNames(
                  "flex items-center justify-between gap-(--space-3) py-(--space-1)",
                  TYPE.small,
                  listing.available ? "" : "opacity-60"
                )
              )
              .children(
                h.span
                  .class("min-w-0 truncate text-ink-1")
                  .children(listing.name),
                h.span
                  .class(
                    "min-w-0 truncate font-(family-name:--font-code) text-ink-3"
                  )
                  .children(
                    listing.available
                      ? modelValue(listing)
                      : `${modelValue(listing)} (no credential)`
                  )
              )
          )
        )
    );

/** The providers, with Claude's plan windows and the subscription bridge's switches. */
const providersSection = (model: ViewModel, h: H): Child<Message> =>
  section(
    h,
    { id: "providers", title: "Providers", headerAction: Option.none() },
    [
      ...pending(h, "providers", model.providers, (providers) =>
        providers.map((provider) => providerRow(h, provider))
      ),
      planWindows(h, model),
      ...pending(h, "bridge", model.server, (settings) =>
        bridgeRows(h, settings)
      ),
    ]
  );

/** The model that names threads, and every model pi lists. */
const modelsSection = (model: ViewModel, h: H): Child<Message> =>
  section(h, { id: "models", title: "Models", headerAction: Option.none() }, [
    ...pending(h, "catalog", model.catalog, (catalog) => [
      ...Option.match(AsyncData.getData(model.server), {
        onNone: () => [],
        onSome: (settings) => [titleModelRow(h, settings, catalog)],
      }),
      modelList(h, catalog),
    ]),
  ]);

const skillsSummary = (list: SkillList): string => {
  const total = list.skills.length;
  const invocable = list.skills.filter((skill) => skill.modelInvocable).length;
  const tokens = skillsPromptTokens(list.skills);

  return total === 0
    ? "No skills found."
    : `${total} ${total === 1 ? "skill" : "skills"}, ${invocable} in the model's prompt (about ${tokens.toLocaleString()} tokens).`;
};

const skillsSection = (model: ViewModel, h: H): Child<Message> => {
  const reload = button(
    h,
    {
      ...buttonDefaults<Message>(),
      size: "small",
      onClick: Option.some(Message.ClickedReloadSkills()),
      isDisabled:
        !model.context.hasClient ||
        Option.isNone(model.skillsProject) ||
        AsyncData.isPending(model.skills),
    },
    ["Reload"]
  );

  const projectPicker =
    model.context.projects.length > 1
      ? [
          row(
            h,
            "skills-project",
            "Project",
            Option.some(
              "Skills come from pi's configuration and the project's .agents/skills."
            ),
            Option.some(
              choice(
                h,
                "settings-skills-project",
                "Project",
                Option.match(model.skillsProject, {
                  onNone: () => "",
                  onSome: String,
                }),
                model.context.projects.map((project) => ({
                  value: project.id,
                  label: project.title,
                })),
                (value) => Message.SelectedSkillsProject({ value })
              )
            )
          ),
        ]
      : [];

  return section(
    h,
    { id: "skills", title: "Skills", headerAction: Option.some(reload) },
    [
      ...projectPicker,
      ...Option.match(model.skillsProject, {
        onNone: () => [
          row(
            h,
            "skills-none",
            "No project",
            Option.some("Add a project to see its skills."),
            Option.none()
          ),
        ],
        onSome: () =>
          pending(h, "skills", model.skills, (list) => [
            row(
              h,
              "skills-count",
              "Skills",
              Option.some(skillsSummary(list)),
              Option.none()
            ),
          ]),
      }),
    ]
  );
};

const EXECUTOR_STATUS: Readonly<
  Record<
    ExecutorStatus["state"],
    { tone: Tone; mark: StatusMark; word: string }
  >
> = {
  connected: { tone: "done", mark: "done", word: "Connected" },
  "needs-sign-in": { tone: "waiting", mark: "needs", word: "Needs sign-in" },
  unreachable: { tone: "failed", mark: "failed", word: "Unreachable" },
  disabled: { tone: "neutral", mark: "idle", word: "Off" },
};

/**
 * Executor's state as a chip, and Sign in only while the grant is refused: a sign-in while
 * connected would make a new grant that lapses with the browser session that approved it
 * (ops/executor/NOTES.md), so the page does not offer one then.
 */
const executorSection = (model: ViewModel, h: H): Child<Message> =>
  section(
    h,
    { id: "executor", title: "Executor", headerAction: Option.none() },
    [
      ...pending(h, "executor", model.executor, (status) => [
        row(
          h,
          "executor-status",
          "Executor",
          Option.orElse(status.detail, () =>
            Option.some("Tools from Executor are offered to every thread.")
          ),
          Option.some(
            h.div.class("flex items-center gap-(--space-2)").children(
              statusChip(h, EXECUTOR_STATUS[status.state], {
                "data-testid": "executor-state",
              }),
              status.state === "needs-sign-in"
                ? button(
                    h,
                    {
                      ...buttonDefaults<Message>(),
                      variant: "primary",
                      size: "small",
                      onClick: Option.some(Message.ClickedSignIn()),
                      isDisabled: !model.context.hasClient,
                    },
                    ["Sign in"]
                  )
                : null
            )
          ),
          Option.map(
            status.checkedAt,
            (at) => `Checked ${formatDayTime(at, model.client.timestampFormat)}`
          )
        ),
      ]),
    ]
  );

const noticeView = (model: ViewModel, h: H): Child<Message> =>
  Option.match(model.notice, {
    onNone: () => null,
    onSome: (notice) =>
      h.div
        .attr("data-testid", "settings-notice")
        .attr("role", "status")
        .class(
          classNames(
            "flex items-center justify-between gap-(--space-3) rounded-(--radius-medium) border border-stroke-2 bg-tone-waiting-wash px-(--space-4) py-(--space-2) text-ink-1",
            TYPE.ui
          )
        )
        .children(
          h.span.children(notice),
          button(
            h,
            {
              ...buttonDefaults<Message>(),
              variant: "ghost",
              size: "small",
              onClick: Option.some(Message.DismissedNotice()),
            },
            ["Dismiss"]
          )
        ),
  });

/** The settings page's view. */
export const view = <R>(
  h: H,
  model: ViewModel,
  inputs: SettingsViewInputs<R>
) =>
  h.div
    .attr("data-testid", "settings-page")
    .class("flex min-h-0 min-w-0 flex-1 flex-col bg-surface-ground")
    .children(
      page<R>(h, [
        h.h1.class(classNames("sr-only", WEIGHT_STRONG)).children("Settings"),
        noticeView(model, h),
        generalSection(model, h),
        appearanceSection(model, h),
        keyboardSection(inputs.isMac, h),
        notificationsSection(inputs, h),
        providersSection(model, h),
        modelsSection(model, h),
        skillsSection(model, h),
        executorSection(model, h),
      ])
    );
