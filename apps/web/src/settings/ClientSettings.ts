import { Effect, Match, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";

export const CLIENT_SETTINGS_STORAGE_KEY = "cairn:client-settings:v1";

export const Theme = Schema.Literals(["system", "light", "dark"]);

export type Theme = typeof Theme.Type;

export const SendShortcut = Schema.Literals([
  "enter",
  "mod-enter-multiline",
  "mod-enter",
]);

export const FollowUpBehavior = Schema.Literals(["queue", "steer"]);

export const TimestampFormat = Schema.Literals([
  "locale",
  "12-hour",
  "24-hour",
]);

export const ChatWidth = Schema.Literals(["comfortable", "wide", "full"]);

export const DiffLayout = Schema.Literals(["stacked", "split"]);

const sizeBetween = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

export const InterfaceFontSize = sizeBetween(12, 20);

export const PromptFontSize = sizeBetween(12, 20);

export const CodeFontSize = sizeBetween(10, 18);

export const ClientSettings = Schema.Struct({
  sendShortcut: SendShortcut.pipe(
    Schema.withDecodingDefault(Effect.succeed("enter" as const))
  ),
  followUpBehavior: FollowUpBehavior.pipe(
    Schema.withDecodingDefault(Effect.succeed("queue" as const))
  ),
  timestampFormat: TimestampFormat.pipe(
    Schema.withDecodingDefault(Effect.succeed("locale" as const))
  ),
  confirmThreadDelete: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true))
  ),
  composerCollapseOnScroll: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true))
  ),
  theme: Theme.pipe(
    Schema.withDecodingDefault(Effect.succeed("system" as const))
  ),
  fontSizeInterface: InterfaceFontSize.pipe(
    Schema.withDecodingDefault(Effect.succeed(16))
  ),
  fontSizePrompt: PromptFontSize.pipe(
    Schema.withDecodingDefault(Effect.succeed(14))
  ),
  fontSizeCode: CodeFontSize.pipe(
    Schema.withDecodingDefault(Effect.succeed(13))
  ),
  chatWidth: ChatWidth.pipe(
    Schema.withDecodingDefault(Effect.succeed("comfortable" as const))
  ),
  diffLayout: DiffLayout.pipe(
    Schema.withDecodingDefault(Effect.succeed("stacked" as const))
  ),
});

export type ClientSettings = typeof ClientSettings.Type;

const ClientSettingsJson = Schema.fromJsonString(ClientSettings);

const decodeClientSettingsJson = Schema.decodeOption(ClientSettingsJson);

const encodeClientSettingsJson = Schema.encodeEffect(ClientSettingsJson);

const decodeEmpty = Schema.decodeSync(ClientSettings);

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = decodeEmpty({});

export const parseClientSettings = (json: string): ClientSettings =>
  Option.getOrElse(
    decodeClientSettingsJson(json),
    () => DEFAULT_CLIENT_SETTINGS
  );

export const loadClientSettingsFrom = (
  store: KeyValueStore.KeyValueStore
): Effect.Effect<ClientSettings> =>
  store.get(CLIENT_SETTINGS_STORAGE_KEY).pipe(
    Effect.map((saved) =>
      Option.match(Option.fromUndefinedOr(saved), {
        onNone: () => DEFAULT_CLIENT_SETTINGS,
        onSome: parseClientSettings,
      })
    ),
    Effect.orElseSucceed(() => DEFAULT_CLIENT_SETTINGS)
  );

export const loadClientSettings: Effect.Effect<
  ClientSettings,
  never,
  KeyValueStore.KeyValueStore
> = Effect.flatMap(KeyValueStore.KeyValueStore, loadClientSettingsFrom);

export const saveClientSettingsTo = (
  store: KeyValueStore.KeyValueStore,
  settings: ClientSettings
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const json = yield* encodeClientSettingsJson(settings);

    yield* store.set(CLIENT_SETTINGS_STORAGE_KEY, json);

    return true;
  }).pipe(Effect.orElseSucceed(() => false));

export const saveClientSettings = (
  settings: ClientSettings
): Effect.Effect<boolean, never, KeyValueStore.KeyValueStore> =>
  Effect.flatMap(KeyValueStore.KeyValueStore, (store) =>
    saveClientSettingsTo(store, settings)
  );

export const BooleanSettingKey = Schema.Literals([
  "confirmThreadDelete",
  "composerCollapseOnScroll",
]);

export type BooleanSettingKey = typeof BooleanSettingKey.Type;

export const ChoiceSettingKey = Schema.Literals([
  "sendShortcut",
  "followUpBehavior",
  "timestampFormat",
  "theme",
  "fontSizeInterface",
  "fontSizePrompt",
  "fontSizeCode",
  "chatWidth",
  "diffLayout",
]);

export type ChoiceSettingKey = typeof ChoiceSettingKey.Type;

const decodeSendShortcut = Schema.decodeUnknownOption(SendShortcut);

const decodeFollowUp = Schema.decodeUnknownOption(FollowUpBehavior);

const decodeTimestampFormat = Schema.decodeUnknownOption(TimestampFormat);

const decodeTheme = Schema.decodeUnknownOption(Theme);

const decodeChatWidth = Schema.decodeUnknownOption(ChatWidth);

const decodeDiffLayout = Schema.decodeUnknownOption(DiffLayout);

const sizeFromText = <S extends Schema.Codec<number, number>>(size: S) =>
  Schema.decodeUnknownOption(
    Schema.FiniteFromString.pipe(Schema.decodeTo(size))
  );

const decodeInterfaceSize = sizeFromText(InterfaceFontSize);

const decodePromptSize = sizeFromText(PromptFontSize);

const decodeCodeSize = sizeFromText(CodeFontSize);

export const chooseSetting = (
  settings: ClientSettings,
  key: ChoiceSettingKey,
  value: string
): Option.Option<ClientSettings> => {
  const set = <K extends ChoiceSettingKey>(
    field: K,
    decoded: Option.Option<ClientSettings[K]>
  ): Option.Option<ClientSettings> =>
    Option.map(decoded, (next): ClientSettings => ({
      ...settings,
      [field]: next,
    }));

  return Match.value(key).pipe(
    Match.when("sendShortcut", (field) =>
      set(field, decodeSendShortcut(value))
    ),
    Match.when("followUpBehavior", (field) =>
      set(field, decodeFollowUp(value))
    ),
    Match.when("timestampFormat", (field) =>
      set(field, decodeTimestampFormat(value))
    ),
    Match.when("theme", (field) => set(field, decodeTheme(value))),
    Match.when("fontSizeInterface", (field) =>
      set(field, decodeInterfaceSize(value))
    ),
    Match.when("fontSizePrompt", (field) =>
      set(field, decodePromptSize(value))
    ),
    Match.when("fontSizeCode", (field) => set(field, decodeCodeSize(value))),
    Match.when("chatWidth", (field) => set(field, decodeChatWidth(value))),
    Match.when("diffLayout", (field) => set(field, decodeDiffLayout(value))),
    Match.exhaustive
  );
};

export const toggleSetting = (
  settings: ClientSettings,
  key: BooleanSettingKey,
  isChecked: boolean
): ClientSettings => ({ ...settings, [key]: isChecked });

export const isDark = (theme: Theme, prefersDark: boolean): boolean =>
  theme === "dark" || (theme === "system" && prefersDark);

export const applyClientSettings = (
  settings: ClientSettings
): Effect.Effect<void> =>
  Effect.sync(() => {
    const root = document.documentElement;

    const prefersDark = window.matchMedia(
      "(prefers-color-scheme: dark)"
    ).matches;

    root.classList.toggle("dark", isDark(settings.theme, prefersDark));
    root.style.fontSize = `${settings.fontSizeInterface}px`;
    root.style.setProperty(
      "--font-size-prompt",
      `${settings.fontSizePrompt}px`
    );
    root.style.setProperty("--font-size-code", `${settings.fontSizeCode}px`);
    root.style.setProperty("--diffs-font-size", `${settings.fontSizeCode}px`);
    root.dataset.chatWidth = settings.chatWidth;
  });
