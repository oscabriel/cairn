import { ThinkingLevel } from "@cairn/domain/Types";
import { Context, Effect, Layer, Option, PubSub, Schema, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";

import { ClientStorage } from "./ClientStorage.ts";

export const CLIENT_SETTINGS_KEY = "cairn:client-settings:v1";

export const Theme = Schema.Literals(["dark", "light"]);

export type Theme = typeof Theme.Type;

export const SendShortcut = Schema.Literals([
  "enter",
  "mod-enter-multiline",
  "mod-enter",
]);

export type SendShortcut = typeof SendShortcut.Type;

export const FollowUpBehaviour = Schema.Literals(["queue", "steer"]);

export type FollowUpBehaviour = typeof FollowUpBehaviour.Type;

export const TimestampFormat = Schema.Literals(["relative", "clock"]);

export type TimestampFormat = typeof TimestampFormat.Type;

export const ChatWidth = Schema.Literals(["comfortable", "wide"]);

export type ChatWidth = typeof ChatWidth.Type;

export const Sounds = Schema.Literals(["off", "on"]);

export type Sounds = typeof Sounds.Type;

export const DiffLayout = Schema.Literals(["unified", "split"]);

export type DiffLayout = typeof DiffLayout.Type;

export const ToolVisibility = Schema.Literals([
  "showAll",
  "hideSuccessful",
  "hideAll",
  "zen",
]);

export type ToolVisibility = typeof ToolVisibility.Type;

export const MIN_FONT_SCALE = 0.85;

export const MAX_FONT_SCALE = 1.3;

export const FontScale = Schema.Finite.check(
  Schema.isBetween({ minimum: MIN_FONT_SCALE, maximum: MAX_FONT_SCALE })
);

export const FONT_SCALE_PROPERTY = "--font-scale";

export const MIN_PANEL_WIDTH = 288;

export const MAX_PANEL_WIDTH = 4096;

export const DEFAULT_PANEL_WIDTH = 480;

export const PanelWidth = Schema.Finite.check(
  Schema.isBetween({ minimum: MIN_PANEL_WIDTH, maximum: MAX_PANEL_WIDTH })
);

export const PANEL_WIDTH_PROPERTY = "--side-panel-width";

export const MIN_SIDEBAR_WIDTH = 208;

export const MAX_SIDEBAR_WIDTH = 4096;

export const DEFAULT_SIDEBAR_WIDTH = 256;

export const SidebarWidth = Schema.Finite.check(
  Schema.isBetween({ minimum: MIN_SIDEBAR_WIDTH, maximum: MAX_SIDEBAR_WIDTH })
);

export const SIDEBAR_WIDTH_PROPERTY = "--sidebar-width";

export const MIN_TERMINAL_FONT_SIZE = 8;

export const MAX_TERMINAL_FONT_SIZE = 28;

export const DEFAULT_TERMINAL_FONT_SIZE = 13;

export const TerminalFontSize = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_TERMINAL_FONT_SIZE,
    maximum: MAX_TERMINAL_FONT_SIZE,
  })
);

export const TerminalFontFamily = Schema.String.check(Schema.isMaxLength(200));

export const MAX_REMEMBERED_THINKING = 64;

export const ThinkingByModel = Schema.Record(Schema.String, ThinkingLevel);

export type ThinkingByModel = typeof ThinkingByModel.Type;

export const withRememberedThinking = (
  remembered: ThinkingByModel,
  baseSpec: string,
  level: ThinkingLevel
): ThinkingByModel => {
  const kept = Object.entries(remembered).filter(([spec]) => spec !== baseSpec);

  return Object.fromEntries(
    [...kept, [baseSpec, level] as const].slice(-MAX_REMEMBERED_THINKING)
  );
};

export const BoundChord = Schema.Struct({
  mod: Schema.Boolean,
  alt: Schema.Boolean,
  shift: Schema.Boolean,
  code: Schema.String,
});

export type BoundChord = typeof BoundChord.Type;

export const KeyBinding = Schema.Union([
  Schema.Literal("unassigned"),
  BoundChord,
]);

export type KeyBinding = typeof KeyBinding.Type;

export const KeyOverrides = Schema.Record(Schema.String, KeyBinding);

export type KeyOverrides = typeof KeyOverrides.Type;

export const KEY_BINDINGS_ATTRIBUTE = "data-key-bindings";

const KeyOverridesJson = Schema.fromJsonString(KeyOverrides);

const encodeKeyOverrides = Schema.encodeSync(KeyOverridesJson);

export const decodeKeyOverrides = Schema.decodeOption(KeyOverridesJson);

export const Settings = Schema.Struct({
  theme: Theme,
  sendShortcut: SendShortcut,
  followUp: FollowUpBehaviour,
  timestampFormat: TimestampFormat,
  chatWidth: ChatWidth,
  sounds: Sounds,
  diffLayout: DiffLayout,
  toolVisibility: ToolVisibility,
  composerCollapsed: Schema.Boolean,
  fontScale: FontScale,
  panelWidth: PanelWidth,
  sidebarWidth: SidebarWidth,
  sidebarHidden: Schema.Boolean,
  thinkingByModel: ThinkingByModel,
  keyBindings: KeyOverrides,
  terminalFontFamily: TerminalFontFamily,
  terminalFontSize: TerminalFontSize,
  advancedSettingsOpen: Schema.Boolean,
});

export type Settings = typeof Settings.Type;

export const DEFAULT_SETTINGS: Settings = {
  theme: "dark",
  sendShortcut: "enter",
  followUp: "queue",
  timestampFormat: "relative",
  chatWidth: "comfortable",
  sounds: "off",
  diffLayout: "unified",
  toolVisibility: "showAll",
  composerCollapsed: false,
  fontScale: 1,
  panelWidth: DEFAULT_PANEL_WIDTH,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  sidebarHidden: false,
  thinkingByModel: {},
  keyBindings: {},
  terminalFontFamily: "",
  terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
  advancedSettingsOpen: false,
};

export const StoredSettings = Schema.Struct({
  theme: Schema.optionalKey(Theme),
  sendShortcut: Schema.optionalKey(SendShortcut),
  followUp: Schema.optionalKey(FollowUpBehaviour),
  timestampFormat: Schema.optionalKey(TimestampFormat),
  chatWidth: Schema.optionalKey(ChatWidth),
  sounds: Schema.optionalKey(Sounds),
  diffLayout: Schema.optionalKey(DiffLayout),
  toolVisibility: Schema.optionalKey(ToolVisibility),
  composerCollapsed: Schema.optionalKey(Schema.Boolean),
  fontScale: Schema.optionalKey(FontScale),
  panelWidth: Schema.optionalKey(PanelWidth),
  sidebarWidth: Schema.optionalKey(SidebarWidth),
  sidebarHidden: Schema.optionalKey(Schema.Boolean),
  thinkingByModel: Schema.optionalKey(ThinkingByModel),
  keyBindings: Schema.optionalKey(KeyOverrides),
  terminalFontFamily: Schema.optionalKey(TerminalFontFamily),
  terminalFontSize: Schema.optionalKey(TerminalFontSize),
  advancedSettingsOpen: Schema.optionalKey(Schema.Boolean),
});

export type SettingsPatch = Partial<Settings>;

export class SettingsWriteFailed extends Schema.TaggedError<SettingsWriteFailed>()(
  "SettingsWriteFailed",
  { reason: Schema.Literals(["storage", "encoding"]) }
) {}

export const settingsOf = (stored: typeof StoredSettings.Type): Settings => ({
  ...DEFAULT_SETTINGS,
  ...stored,
});

export const withPatch = (
  settings: Settings,
  patch: SettingsPatch
): Settings => ({
  ...settings,
  ...patch,
});

export const DARK_CLASS = "dark";

export const applyClientSettings = (
  root: HTMLElement,
  settings: Settings
): void => {
  root.classList.toggle(DARK_CLASS, settings.theme === "dark");
  root.dataset.theme = settings.theme;
  root.dataset.chatWidth = settings.chatWidth;
  root.dataset.sendShortcut = settings.sendShortcut;
  root.dataset.timestampFormat = settings.timestampFormat;
  root.dataset.diffLayout = settings.diffLayout;
  root.dataset.composerCollapsed = settings.composerCollapsed
    ? "true"
    : "false";
  if (Object.keys(settings.keyBindings).length === 0) {
    root.removeAttribute(KEY_BINDINGS_ATTRIBUTE);
  } else {
    root.setAttribute(
      KEY_BINDINGS_ATTRIBUTE,
      encodeKeyOverrides(settings.keyBindings)
    );
  }
  root.style.setProperty(FONT_SCALE_PROPERTY, String(settings.fontScale));
  root.style.fontSize = `${String(settings.fontScale * 100)}%`;
  root.style.setProperty(
    PANEL_WIDTH_PROPERTY,
    `${String(settings.panelWidth)}px`
  );
  root.style.setProperty(
    SIDEBAR_WIDTH_PROPERTY,
    `${String(settings.sidebarWidth)}px`
  );
};

export class ClientSettings extends Context.Service<
  ClientSettings,
  {
    readonly get: Effect.Effect<Settings>;
    update(patch: SettingsPatch): Effect.Effect<Settings, SettingsWriteFailed>;
    readonly changes: Stream.Stream<Settings>;
  }
>()("cairn/web/domain/ClientSettings") {
  static readonly layerNoDeps = Layer.effect(
    ClientSettings,
    Effect.gen(function* () {
      const store = KeyValueStore.toSchemaStore(
        yield* KeyValueStore.KeyValueStore,
        StoredSettings
      );
      const saved = yield* PubSub.unbounded<Settings>();

      yield* Effect.addFinalizer(() => PubSub.shutdown(saved));

      const read = store.get(CLIENT_SETTINGS_KEY).pipe(
        Effect.map(
          Option.match({ onNone: () => DEFAULT_SETTINGS, onSome: settingsOf })
        ),
        Effect.catchTags({
          KeyValueStoreError: () => Effect.succeed(DEFAULT_SETTINGS),
          SchemaError: () =>
            Effect.logWarning(
              "ClientSettings: the saved client settings did not decode; using the defaults"
            ).pipe(Effect.as(DEFAULT_SETTINGS)),
        })
      );

      const update = Effect.fn("ClientSettings.update")(function* (
        patch: SettingsPatch
      ) {
        const next = withPatch(yield* read, patch);

        yield* store.set(CLIENT_SETTINGS_KEY, next).pipe(
          Effect.catchTags({
            KeyValueStoreError: () =>
              Effect.fail(new SettingsWriteFailed({ reason: "storage" })),
            SchemaError: () =>
              Effect.fail(new SettingsWriteFailed({ reason: "encoding" })),
          })
        );
        yield* PubSub.publish(saved, next);

        return next;
      });

      return ClientSettings.of({
        get: read,
        update,
        changes: Stream.fromPubSub(saved),
      });
    })
  );

  static readonly layer = ClientSettings.layerNoDeps.pipe(
    Layer.provide(ClientStorage)
  );

  static readonly layerTest = ClientSettings.layerNoDeps.pipe(
    Layer.provide(KeyValueStore.layerMemory)
  );
}
