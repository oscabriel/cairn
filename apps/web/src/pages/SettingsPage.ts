import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import { Settings as SettingsAggregate } from "@cairn/domain/aggregates/Settings";
import type { SettingsState } from "@cairn/domain/aggregates/Settings";
import {
  AccountId,
  BRAIN_KEY,
  BrainId,
  DeviceId,
  ThreadId,
} from "@cairn/domain/Ids";
import {
  isEndpointProvider,
  isValidModelSpec,
  ModelSpec,
  Origin,
  Title,
  ToolName,
} from "@cairn/domain/Types";
import type {
  BrainSettings,
  DeviceLine,
  PeerLine,
  ProviderLine,
} from "@cairn/domain/views/SettingsView";
import { ExecutorLinkRequest } from "@cairn/domain/wire/Executor";
import { PeerLinkRequest } from "@cairn/domain/wire/Peers";
import { Match, Option, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import { formatPairingUri } from "../domain/BrainCatalog.ts";
import type {
  ChatWidth,
  DiffLayout,
  FollowUpBehaviour,
  SendShortcut,
  Sounds,
  Theme,
  TimestampFormat,
  ToolVisibility,
  KeyOverrides,
} from "../domain/ClientSettings.ts";
import {
  BoundChord,
  MAX_FONT_SCALE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_FONT_SCALE,
  MIN_TERMINAL_FONT_SIZE,
  Settings,
  StoredSettings,
} from "../domain/ClientSettings.ts";
import {
  callFailureText,
  commandFailureText,
  NO_SETTINGS_CHANGE,
  timeText,
} from "../features/Describe.ts";
import {
  confirmRow,
  TOUCH_CONTROLS,
} from "../features/machines/MachineParts.ts";
import { MachinesSectionNoDeps } from "../features/machines/MachinesSection.ts";
import {
  ModelPickerNoDeps,
  NO_OPEN_REQUEST,
} from "../features/models/ModelPicker.ts";
import { parseModelSpec } from "../features/models/ModelSpecDisplay.ts";
import { ProviderConnectFormNoDeps } from "../features/providers/ProviderConnectForm.ts";
import {
  isBareEscape,
  recordedChord,
  recordedOverrides,
  withBinding,
  withoutBinding,
} from "../features/shell/KeyBindings.ts";
import {
  boundThreadKeys,
  isApplePlatform,
  keyList,
  threadKeyRowOf,
  ThreadKeyName,
} from "../features/shell/ThreadKeys.ts";
import type { ThreadKeyId } from "../features/shell/ThreadKeys.ts";
import { StatusBadge } from "../kit/Badge.ts";
import type { Status } from "../kit/Badge.ts";
import { Button, buttonDefaults } from "../kit/Button.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  PRESS_FEEDBACK,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
} from "../kit/Classes.ts";
import { fieldDefaults, TextField } from "../kit/Field.ts";
import type { FieldKind } from "../kit/Field.ts";
import { Icon, ProviderMark } from "../kit/Icons.ts";
import type { IconName } from "../kit/Icons.ts";
import { Sheet } from "../kit/Sheet.ts";
import {
  ExecutorStatusQuery,
  IssuePairingCode,
  LinkExecutor,
  LinkPeer,
  RefreshProvider,
  SubscribePush,
} from "../queries/BrainCommands.ts";
import { CairnUi } from "../queries/CairnUi.ts";
import { CopyText, SaveClientSettings } from "../queries/ClientCommands.ts";

export const SettingsField = Schema.Literals([
  "name",
  "titleModel",
  "judgeModel",
  "bridgeSlotCap",
  "allowedOrigins",
  "executorUrl",
  "executorToken",
  "executorClient",
  "deviceLabel",
  "renameLabel",
  "peerUrl",
  "peerCode",
  "terminalFont",
]);

export type SettingsField = typeof SettingsField.Type;

export const IssuedPairing = Schema.Struct({
  code: Schema.String,
  uri: Schema.String,
});

export const SettingsPageMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: SettingsField, text: Schema.String },
  PickedBrainModel: {
    field: Schema.Literals(["titleModel", "judgeModel"]),
    spec: Schema.Option(ModelSpec),
  },
  OpenedConnect: {},
  ClosedConnect: {},
  ConnectedProvider: { problem: Schema.Option(Schema.String) },
  ToggledFavorite: { model: ModelSpec, favorite: Schema.Boolean },
  UpdatedModelId: { accountId: AccountId, text: Schema.String },
  ClickedAddModel: { accountId: AccountId },
  ClickedRefreshModels: { accountId: AccountId },
  RefreshedModels: {
    models: Schema.Int,
    problem: Schema.Option(Schema.String),
  },
  ClickedDisconnect: { accountId: AccountId },
  ClickedLinkExecutor: {},
  ClickedUnlinkExecutor: {},
  ClickedRemoveAlwaysAllowed: { tool: ToolName },
  ClickedPairDevice: {},
  IssuedCode: { pairing: IssuedPairing },
  ClickedCopy: { text: Schema.String },
  ClickedRenameDevice: { deviceId: DeviceId, label: Schema.String },
  ClickedSaveDevice: {},
  CancelledRename: {},
  AskedRevoke: { deviceId: DeviceId },
  ConfirmedRevoke: {},
  CancelledRevoke: {},
  ClickedPush: {},
  ClickedLinkPeer: {},
  AskedUnlinkPeer: { brainId: BrainId },
  CancelledUnlinkPeer: {},
  ConfirmedUnlinkPeer: {},
  ToggledAdvanced: { open: Schema.Boolean },
  OpenedThread: { threadId: ThreadId },
  ClickedSaveBrain: {},
  ClickedClient: { patch: StoredSettings },
  ClickedRecordKey: { id: ThreadKeyName },
  CancelledKeyRecording: {},
  RecordedKey: { id: ThreadKeyName, chord: BoundChord },
  RefusedKey: { reason: Schema.String },
  ClickedUnassignKey: { id: ThreadKeyName },
  ClickedResetKey: { id: ThreadKeyName },
  ClickedResetAllKeys: {},
  Done: { notice: Schema.String },
  Failed: { reason: Schema.String },
});

export type SettingsPageMessage = typeof SettingsPageMessage.Type;

export const SettingsPageEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
});

export const SettingsPageProps = Schema.Struct({
  brainId: BrainId,
  brainUrl: Schema.String,
  brainName: Schema.String,
  clientSettings: Settings,
});

export type SettingsPageProps = typeof SettingsPageProps.Type;

export const SettingsPageModel = Schema.Struct({
  fields: Schema.Record(Schema.String, Schema.String),
  connectOpen: Schema.Boolean,
  pairing: Schema.Option(IssuedPairing),
  renaming: Schema.Option(DeviceId),
  revoking: Schema.Option(DeviceId),
  unlinking: Schema.Option(BrainId),
  notice: Schema.Option(Schema.String),
  error: Schema.Option(Schema.String),
  recordingKey: Schema.Option(ThreadKeyName),
  keyProblem: Schema.Option(Schema.String),
});

export type SettingsPageModel = typeof SettingsPageModel.Type;

const SettingsPageDef = Html.component({
  name: "SettingsPage",
  props: SettingsPageProps,
  model: SettingsPageModel,
  message: SettingsPageMessage,
  events: SettingsPageEvents,
  queries: {
    settings: {
      query: CairnUi.SettingsView,
      args: () => ({ key: BRAIN_KEY }),
    },
    executor: {
      query: ExecutorStatusQuery,
      args: ({ props }) => ({ brainId: props.brainId }),
    },
  },
});

const fieldOf = (model: SettingsPageModel, field: SettingsField): string =>
  model.fields[field] ?? "";

const done = (notice: string) => ({
  onSuccess: () => SettingsPageMessage.Done({ notice }),
  onFailure: (failure: Parameters<typeof commandFailureText>[0]) =>
    SettingsPageMessage.Failed({ reason: commandFailureText(failure) }),
});

const called = (notice: string) => ({
  onSuccess: () => SettingsPageMessage.Done({ notice }),
  onFailure: (failure: Parameters<typeof callFailureText>[0]) =>
    SettingsPageMessage.Failed({ reason: callFailureText(failure) }),
});

export const EMPTY_BRAIN_SETTINGS: BrainSettings = {
  settings: SettingsAggregate.definition.initial,
  providers: [],
  devices: [],
  peers: [],
};

export const settingsOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<BrainSettings> },
    unknown
  >
): Option.Option<BrainSettings> =>
  AsyncResult.isSuccess(result)
    ? Option.some(
        Option.getOrElse(result.value.state, () => EMPTY_BRAIN_SETTINGS)
      )
    : Option.none();

const providerOf = (
  settings: Option.Option<BrainSettings>,
  accountId: AccountId
): Option.Option<ConnectedProvider> =>
  Option.flatMap(settings, (shown) =>
    Option.flatMap(
      Option.fromNullishOr(
        shown.providers.find((line) => line.accountId === accountId)
      ),
      (line) =>
        line.account._tag === "Connected"
          ? Option.some(line.account)
          : Option.none()
    )
  );

const handleToggleFavorite = SettingsPageDef.update(
  "ToggledFavorite",
  ($, { model, favorite }) =>
    $.run(
      CairnUi.SetFavoriteModel.make({ input: { model, favorite } }).pipe(
        Command.match(
          done(favorite ? "Added to favorites." : "Removed from favorites.")
        )
      )
    )
);

const modelIdField = (accountId: AccountId): string => `modelId:${accountId}`;

export const shownModelsOf = (
  account: ConnectedProvider
): ReadonlyArray<ModelSpec> => [
  ...new Set([...account.availableModels, ...account.enabledModels]),
];

const handleAddModel = SettingsPageDef.update(
  "ClickedAddModel",
  ($, { accountId }) => {
    const provider = providerOf(settingsOf($.queries.settings), accountId);
    const id = ($.model.fields[modelIdField(accountId)] ?? "").trim();

    if (Option.isNone(provider) || id === "") {
      return $.evolve({ error: Option.some("Enter a model id.") });
    }

    const model = `${provider.value.provider}/${id}`;

    if (!isValidModelSpec(model)) {
      return $.evolve({
        error: Option.some("That does not look like a model id."),
      });
    }

    if (shownModelsOf(provider.value).includes(model)) {
      return $.evolve({ error: Option.some("That model is already listed.") });
    }

    return $.evolve({
      fields: (fields) => ({ ...fields, [modelIdField(accountId)]: "" }),
    }).run(
      CairnUi.SetEnabledModels.make({
        input: {
          accountId,
          models: [...provider.value.enabledModels, model],
        },
      }).pipe(Command.match(done("Model added.")))
    );
  }
);

const handleRefreshModels = SettingsPageDef.update(
  "ClickedRefreshModels",
  ($, { accountId }) =>
    $.run(
      RefreshProvider.make({
        brainId: $.props.brainId,
        request: { accountId },
      }).pipe(
        Command.match({
          onSuccess: (refreshed) =>
            SettingsPageMessage.RefreshedModels({
              models: refreshed.models.length,
              problem: refreshed.message,
            }),
          onFailure: (failure) =>
            SettingsPageMessage.Failed({ reason: callFailureText(failure) }),
        })
      )
    )
);

const handleLinkExecutor = SettingsPageDef.update(
  "ClickedLinkExecutor",
  ($) => {
    const request = Schema.decodeOption(ExecutorLinkRequest)({
      baseUrl: fieldOf($.model, "executorUrl").trim(),
      accessToken: fieldOf($.model, "executorToken").trim(),
      clientId: fieldOf($.model, "executorClient").trim(),
    });

    if (
      Option.isNone(request) ||
      request.value.baseUrl === "" ||
      request.value.clientId === ""
    ) {
      return $.evolve({
        error: Option.some(
          "Fill in Executor's address, its access token and the client id."
        ),
      });
    }

    return $.evolve({ error: Option.none() }).run(
      LinkExecutor.make({
        brainId: $.props.brainId,
        request: request.value,
      }).pipe(Command.match(called("Executor linked.")))
    );
  }
);

const handlePair = SettingsPageDef.update("ClickedPairDevice", ($) =>
  $.evolve({ error: Option.none(), pairing: Option.none() }).run(
    IssuePairingCode.make({
      brainId: $.props.brainId,
      label: fieldOf($.model, "deviceLabel"),
    }).pipe(
      Command.match({
        onSuccess: (issued) =>
          SettingsPageMessage.IssuedCode({
            pairing: {
              code: issued.code,
              uri: formatPairingUri({
                url: $.props.brainUrl,
                code: issued.code,
                brainId: Option.some($.props.brainId),
                name: Option.some($.props.brainName),
              }),
            },
          }),
        onFailure: (failure) =>
          SettingsPageMessage.Failed({ reason: callFailureText(failure) }),
      })
    )
  )
);

const isTitle = Schema.is(Title);

const handleSaveDevice = SettingsPageDef.update("ClickedSaveDevice", ($) => {
  const label = fieldOf($.model, "renameLabel").trim();

  if (Option.isNone($.model.renaming) || !isTitle(label)) {
    return $.evolve({ error: Option.some("Name the device.") });
  }

  return $.evolve({ renaming: Option.none(), error: Option.none() }).run(
    CairnUi.RenameDevice.make({
      input: { deviceId: $.model.renaming.value, label },
    }).pipe(Command.match(done("Device renamed.")))
  );
});

const handleRevoke = SettingsPageDef.update("ConfirmedRevoke", ($) =>
  Option.match($.model.revoking, {
    onNone: () => $.model,
    onSome: (deviceId) =>
      $.evolve({ revoking: Option.none() }).run(
        CairnUi.RevokeDevice.make({ input: { deviceId } }).pipe(
          Command.match(done("Device revoked."))
        )
      ),
  })
);

const handleLinkPeer = SettingsPageDef.update("ClickedLinkPeer", ($) => {
  const code = fieldOf($.model, "peerCode").trim();
  const request = Schema.decodeOption(PeerLinkRequest)({
    baseUrl: fieldOf($.model, "peerUrl").trim(),
    ...(code === "" ? {} : { pairingCode: code }),
  });

  if (Option.isNone(request)) {
    return $.evolve({
      error: Option.some(
        "Enter the peer brain's address, such as https://peer.example."
      ),
    });
  }

  return $.evolve({ error: Option.none() }).run(
    LinkPeer.make({ brainId: $.props.brainId, request: request.value }).pipe(
      Command.match(called("Peer brain linked."))
    )
  );
});

const handleUnlinkPeer = SettingsPageDef.update("ConfirmedUnlinkPeer", ($) =>
  Option.match($.model.unlinking, {
    onNone: () => $.model,
    onSome: (brainId) =>
      $.evolve({ unlinking: Option.none() }).run(
        CairnUi.UnlinkPeerBrain.make({ input: { brainId } }).pipe(
          Command.match(done("Peer brain unlinked."))
        )
      ),
  })
);

const clearable = (
  text: string,
  current: Option.Option<string>
): Option.Option<Option.Option<string>> => {
  const trimmed = text.trim();

  if (trimmed === Option.getOrElse(current, () => "")) {
    return Option.none();
  }

  return Option.some(trimmed === "" ? Option.none() : Option.some(trimmed));
};

const isOrigin = Schema.is(Origin);

const originsOf = (text: string): ReadonlyArray<string> =>
  text
    .split(/[\s,]+/u)
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");

const textOr = (
  model: SettingsPageModel,
  field: SettingsField,
  fallback: string
): string => model.fields[field] ?? fallback;

const handleSaveBrain = SettingsPageDef.update("ClickedSaveBrain", ($) => {
  const settings = settingsOf($.queries.settings);

  if (Option.isNone(settings)) {
    return $.model;
  }

  const current: SettingsState = settings.value.settings;
  const slotText = textOr(
    $.model,
    "bridgeSlotCap",
    String(current.bridgeSlotCap)
  );
  const slotCap = Number(slotText.trim());

  if (!Number.isInteger(slotCap) || slotCap < 1) {
    return $.evolve({
      error: Option.some("Bridge slots must be a whole number of at least 1."),
    });
  }

  const origins = originsOf(
    textOr($.model, "allowedOrigins", current.allowedOrigins.join("\n"))
  );

  if (!origins.every(isOrigin)) {
    return $.evolve({
      error: Option.some(
        "Each allowed origin is a scheme and host, such as https://app.example."
      ),
    });
  }

  const field = (name: SettingsField, value: Option.Option<string>) =>
    clearable(
      textOr(
        $.model,
        name,
        Option.getOrElse(value, () => "")
      ),
      value
    );

  return $.evolve({ error: Option.none(), fields: {} })
    .run(
      CairnUi.UpdateSettings.make({
        input: {
          ...NO_SETTINGS_CHANGE,
          name: field("name", current.name),
          titleModel: field("titleModel", current.titleModel),
          judgeModel: field("judgeModel", current.judgeModel),
          bridgeSlotCap:
            slotCap === current.bridgeSlotCap
              ? Option.none()
              : Option.some(slotCap),
        },
      }).pipe(Command.match(done("Brain settings saved.")))
    )
    .run(
      CairnUi.SetAllowedOrigins.make({ input: { origins } }).pipe(
        Command.match(done("Brain settings saved."))
      )
    );
});

const handleClient = SettingsPageDef.update("ClickedClient", ($, { patch }) =>
  $.run(
    SaveClientSettings.make({ patch }).pipe(
      Command.match({
        onSuccess: () => Component.noop,
        onFailure: () =>
          SettingsPageMessage.Failed({
            reason: "This browser could not save its settings.",
          }),
      })
    )
  )
);

const handleToggledAdvanced = SettingsPageDef.update(
  "ToggledAdvanced",
  ($, { open }) =>
    open === $.props.clientSettings.advancedSettingsOpen
      ? $.model
      : $.run(
          SaveClientSettings.make({
            patch: { advancedSettingsOpen: open },
          }).pipe(
            Command.match({
              onSuccess: () => Component.noop,
              onFailure: () => Component.noop,
            })
          )
        )
);

const saveKeys = (keyBindings: KeyOverrides) =>
  SaveClientSettings.make({ patch: { keyBindings } }).pipe(
    Command.match({
      onSuccess: () => Component.noop,
      onFailure: () =>
        SettingsPageMessage.Failed({
          reason: "This browser could not save its shortcuts.",
        }),
    })
  );

const handleRecordedKey = SettingsPageDef.update(
  "RecordedKey",
  ($, { id, chord }) =>
    $.evolve({ recordingKey: Option.none(), keyProblem: Option.none() }).run(
      saveKeys(
        Option.match(threadKeyRowOf(id), {
          onNone: () => $.props.clientSettings.keyBindings,
          onSome: (row) =>
            recordedOverrides($.props.clientSettings.keyBindings, row, chord),
        })
      )
    )
);

const recorderMessage = (
  id: ThreadKeyId,
  press: Html.KeyPayload
): Option.Option<SettingsPageMessage> => {
  if (press.composing || press.repeat) {
    return Option.none();
  }

  if (isBareEscape(press)) {
    return Option.some(SettingsPageMessage.CancelledKeyRecording());
  }

  return Option.map(
    recordedChord(
      Option.match(threadKeyRowOf(id), {
        onNone: () => "single" as const,
        onSome: (row) => row.shape,
      }),
      press
    ),
    Result.match({
      onSuccess: (chord) => SettingsPageMessage.RecordedKey({ id, chord }),
      onFailure: (reason) => SettingsPageMessage.RefusedKey({ reason }),
    })
  );
};

const keyRecorder = (id: ThreadKeyId) =>
  HtmlSubscription.onDocument(
    "keydown",
    (press) => Option.getOrUndefined(recorderMessage(id, press)),
    { preventDefault: true, capture: true }
  );

const sectionClass =
  "flex flex-col gap-(--space-4) border-t border-stroke-1 pt-7 first-of-type:border-t-0 first-of-type:pt-0";

const lineClass =
  "flex flex-wrap items-center gap-(--space-2) border-t border-stroke-1 py-3 first:border-t-0";

type H = Html.H<SettingsPageMessage>;

const sectionHeader = (h: H, title: string, subtitle: string) =>
  h.div
    .class("flex flex-col gap-0.5")
    .children(
      h.h2
        .class("tracking-[-0.015em] text-ink-1", TYPE.title, WEIGHT_STRONG)
        .children(title),
      h.p.class("text-ink-3", TYPE.small).children(subtitle)
    );

const press = (
  h: H,
  label: string,
  message: SettingsPageMessage,
  options: {
    readonly variant?: "primary" | "secondary" | "ghost" | "danger";
    readonly busy?: boolean;
    readonly name?: string;
  } = {}
) =>
  Button(
    h,
    {
      ...buttonDefaults<SettingsPageMessage>(),
      size: "small",
      variant: options.variant ?? "secondary",
      isBusy: options.busy ?? false,
      label: Option.fromNullishOr(options.name),
      onPress: Option.some(message),
    },
    [label]
  );

const field = (
  h: H,
  model: SettingsPageModel,
  name: SettingsField,
  label: string,
  options: {
    readonly fallback?: string;
    readonly kind?: FieldKind;
    readonly placeholder?: string;
    readonly hint?: string;
  } = {}
) =>
  TextField(h, {
    ...fieldDefaults(
      `settings-${name}`,
      label,
      textOr(model, name, options.fallback ?? ""),
      (text) => SettingsPageMessage.UpdatedField({ field: name, text })
    ),
    kind: options.kind ?? "text",
    placeholder: Option.fromNullishOr(options.placeholder),
    hint: Option.fromNullishOr(options.hint),
  });

const HEALTH_STATUS: Readonly<Record<string, Status>> = {
  ok: { tone: "done", mark: "done", word: "Healthy" },
  limited: { tone: "waiting", mark: "warning", word: "Limited" },
  failing: { tone: "failed", mark: "failed", word: "Failing" },
  connected: { tone: "done", mark: "done", word: "Connected" },
  unknown: { tone: "neutral", mark: "todo", word: "Unchecked" },
  unreachable: { tone: "failed", mark: "failed", word: "Unreachable" },
  unauthorized: { tone: "waiting", mark: "warning", word: "Unauthorized" },
  "needs-sign-in": { tone: "waiting", mark: "warning", word: "Needs sign-in" },
  disabled: { tone: "neutral", mark: "idle", word: "Disabled" },
};

const healthOf = (health: string): Status =>
  HEALTH_STATUS[health] ?? { tone: "neutral", mark: "info", word: health };

const providerModelRow = (h: H, model: ModelSpec, favorite: boolean) => {
  const parsed = parseModelSpec(model);

  return h.div
    .key(model)
    .attrs({
      "data-slot": "provider-model",
      "data-favorite": favorite ? "true" : "false",
    })
    .class(
      "flex items-center justify-between gap-3 border-t border-stroke-1/60 py-2 first:border-t-0"
    )
    .children(
      h.div
        .class("flex min-w-0 flex-col")
        .children(
          h.span
            .class("truncate text-ink-1", TYPE.ui, WEIGHT_MEDIUM)
            .children(parsed.shortName),
          h.span
            .class(
              "truncate font-(family-name:--font-code) text-ink-3",
              TYPE.micro
            )
            .children(model)
        ),
      h.button
        .attrs({
          type: "button",
          "aria-pressed": favorite ? "true" : "false",
          "aria-label": favorite
            ? `Remove ${model} from favorites`
            : `Add ${model} to favorites`,
          title: favorite ? "Remove from favorites" : "Add to favorites",
          "data-star": model,
        })
        .class(
          classNames(
            "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) hover:bg-select-2",
            FOCUS_RING,
            FEEDBACK_MOTION,
            PRESS_FEEDBACK,
            HIT_TARGET,
            favorite ? "text-tone-waiting" : "text-ink-3 hover:text-ink-1"
          )
        )
        .on(
          "click",
          SettingsPageMessage.ToggledFavorite({ model, favorite: !favorite })
        )
        .children(Icon(h, favorite ? "StarFilled" : "Star", "regular"))
    );
};

const addModelRow = (h: H, model: SettingsPageModel, line: ProviderLine) =>
  h.form
    .attr("data-slot", "add-model")
    .class("flex items-end gap-2 ps-6")
    .on(
      "submit",
      SettingsPageMessage.ClickedAddModel({ accountId: line.accountId })
    )
    .children(
      h.div.class("min-w-0 flex-1").children(
        TextField(h, {
          ...fieldDefaults(
            `settings-model-id-${line.accountId}`,
            "Model id",
            model.fields[modelIdField(line.accountId)] ?? "",
            (text) =>
              SettingsPageMessage.UpdatedModelId({
                accountId: line.accountId,
                text,
              })
          ),
          placeholder: Option.some("A model this endpoint serves"),
        })
      ),
      press(
        h,
        "Add model",
        SettingsPageMessage.ClickedAddModel({ accountId: line.accountId })
      )
    );

const providerLine = (
  h: H,
  model: SettingsPageModel,
  line: ProviderLine,
  favorites: ReadonlySet<string>
) =>
  Match.valueTags(line.account, {
    Absent: () => null,
    Disconnected: () => null,
    Connected: (account) =>
      h.li
        .key(line.accountId)
        .attrs({ "data-account": line.accountId, "data-slot": "provider" })
        .class(
          "flex flex-col gap-2 border-t border-stroke-1 py-4 first:border-t-0",
          TYPE.ui
        )
        .children(
          h.div.class("flex flex-wrap items-center gap-2.5").children(
            ProviderMark(h, account.provider, "regular"),
            h.div
              .class("min-w-0 flex-1 basis-48")
              .children(
                h.span
                  .class("block truncate text-ink-1", TYPE.body, WEIGHT_STRONG)
                  .children(account.label),
                Option.isSome(account.keyPrefix) &&
                  h.code
                    .class(
                      "font-(family-name:--font-code) text-ink-3",
                      TYPE.micro
                    )
                    .children(`API key ${account.keyPrefix.value}...`),
                isEndpointProvider(account.provider) &&
                  Option.isSome(account.baseUrl) &&
                  h.code
                    .attr("data-slot", "provider-address")
                    .class(
                      "block truncate font-(family-name:--font-code) text-ink-3",
                      TYPE.micro
                    )
                    .children(account.baseUrl.value)
              ),
            StatusBadge(h, healthOf(account.health)),
            isEndpointProvider(account.provider) &&
              press(
                h,
                "Refresh models",
                SettingsPageMessage.ClickedRefreshModels({
                  accountId: line.accountId,
                }),
                {
                  variant: "ghost",
                  busy: h.isRunning(RefreshProvider),
                  name: `Refresh ${account.label} models`,
                }
              ),
            press(
              h,
              "Disconnect",
              SettingsPageMessage.ClickedDisconnect({
                accountId: line.accountId,
              }),
              { variant: "ghost", name: `Disconnect ${account.label}` }
            )
          ),
          shownModelsOf(account).length > 0 &&
            h.div
              .attrs({ role: "group", "aria-label": `${account.label} models` })
              .class("flex flex-col ps-6")
              .children(
                shownModelsOf(account).map((shown) =>
                  providerModelRow(h, shown, favorites.has(shown))
                )
              ),
          isEndpointProvider(account.provider) && addModelRow(h, model, line)
        ),
  });

const deviceLine = (h: H, model: SettingsPageModel, line: DeviceLine) =>
  Match.valueTags(line.device, {
    Revoked: (device) =>
      h.li
        .key(line.deviceId)
        .attrs({ "data-device": line.deviceId, "data-state": "revoked" })
        .class(lineClass, TYPE.ui)
        .children(
          h.span.class("flex-1 text-ink-3").children(device.label),
          h.span
            .class("text-ink-3", TYPE.small)
            .children(`Revoked ${timeText(device.revokedAt)}`)
        ),
    Paired: (device) => {
      const renaming = Option.exists(
        model.renaming,
        (id) => id === line.deviceId
      );
      const revoking = Option.exists(
        model.revoking,
        (id) => id === line.deviceId
      );

      return h.li
        .key(line.deviceId)
        .attrs({ "data-device": line.deviceId, "data-state": "paired" })
        .class(lineClass, TYPE.ui)
        .children(
          renaming
            ? h.form
                .class("flex flex-1 items-end gap-(--space-2)")
                .on("submit", SettingsPageMessage.ClickedSaveDevice())
                .children(
                  field(h, model, "renameLabel", "Device name", {
                    fallback: device.label,
                  }),
                  h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
                  press(h, "Cancel", SettingsPageMessage.CancelledRename(), {
                    variant: "ghost",
                  }),
                  press(h, "Save", SettingsPageMessage.ClickedSaveDevice(), {
                    variant: "primary",
                  })
                )
            : h.div.class("flex min-w-0 flex-1 flex-col").children(
                h.span
                  .class("truncate text-ink-1", WEIGHT_MEDIUM)
                  .children(device.label),
                h.span
                  .attr("data-slot", "device-access")
                  .class("text-ink-3", TYPE.small)
                  .children(
                    [
                      device.platform,
                      "Full access",
                      device.keyBound ? "Key-bound" : "Token only",
                      ...(device.hasPush ? ["Notifications on"] : []),
                    ].join(" · ")
                  )
              ),
          !renaming &&
            press(
              h,
              "Rename",
              SettingsPageMessage.ClickedRenameDevice({
                deviceId: line.deviceId,
                label: device.label,
              }),
              { variant: "ghost", name: `Rename ${device.label}` }
            ),
          revoking
            ? h.span
                .attrs({
                  role: "group",
                  "aria-label": `Revoke ${device.label}?`,
                })
                .class("inline-flex items-center gap-(--space-1)")
                .children(
                  h.span.class("text-ink-2", TYPE.small).children("Revoke?"),
                  press(h, "Keep", SettingsPageMessage.CancelledRevoke(), {
                    variant: "ghost",
                  }),
                  press(
                    h,
                    "Revoke now",
                    SettingsPageMessage.ConfirmedRevoke(),
                    {
                      variant: "danger",
                    }
                  )
                )
            : press(
                h,
                "Revoke",
                SettingsPageMessage.AskedRevoke({ deviceId: line.deviceId }),
                { variant: "ghost", name: `Revoke ${device.label}` }
              )
        );
    },
  });

const peerLine = (h: H, model: SettingsPageModel, line: PeerLine) =>
  Match.valueTags(line.peer, {
    Absent: () => null,
    Unlinked: (peer) =>
      h.li
        .key(line.brainId)
        .attr("data-peer", line.brainId)
        .class(lineClass, TYPE.ui)
        .children(
          h.span.class("flex-1 text-ink-3").children(`${peer.name} (unlinked)`)
        ),
    Linked: (peer) =>
      h.li
        .key(line.brainId)
        .attrs({ "data-peer": line.brainId, "data-slot": "peer" })
        .class(lineClass, TYPE.ui)
        .children(
          h.span
            .class("min-w-0 flex-1 truncate text-ink-1", WEIGHT_MEDIUM)
            .children(peer.name),
          h.span.class("text-ink-3", TYPE.small).children(peer.baseUrl),
          StatusBadge(h, healthOf(peer.health)),
          Option.contains(model.unlinking, line.brainId)
            ? confirmRow(h, {
                slot: "peer-unlink",
                label: `Unlink ${peer.name}?`,
                text: "Unlink this brain? Neither brain can start threads on the other after that.",
                keep: "Keep",
                confirm: "Unlink now",
                busy: h.isRunning(CairnUi.UnlinkPeerBrain),
                onKeep: SettingsPageMessage.CancelledUnlinkPeer(),
                onConfirm: SettingsPageMessage.ConfirmedUnlinkPeer(),
              })
            : press(
                h,
                "Unlink",
                SettingsPageMessage.AskedUnlinkPeer({ brainId: line.brainId }),
                { variant: "ghost", name: `Unlink ${peer.name}` }
              )
        ),
  });

const alwaysAllowedLine = (h: H, tool: ToolName) =>
  h.li
    .key(tool)
    .attr("data-slot", "always-allowed-tool")
    .class(lineClass, TYPE.ui)
    .children(
      h.span
        .class(
          "min-w-0 flex-1 truncate font-(family-name:--font-code) text-ink-1",
          TYPE.small
        )
        .children(tool),
      press(
        h,
        "Remove",
        SettingsPageMessage.ClickedRemoveAlwaysAllowed({ tool }),
        { variant: "danger", name: `Remove ${tool}` }
      )
    );

const choiceGroup = <A extends string>(
  h: H,
  label: string,
  hint: string,
  choices: ReadonlyArray<readonly [A, string]>,
  current: A,
  patchOf: (value: A) => typeof StoredSettings.Type
) =>
  h.div
    .attrs({ role: "group", "aria-label": label })
    .class(
      "flex flex-wrap items-center justify-between gap-3 border-t border-stroke-1 py-3 first:border-t-0"
    )
    .children(
      h.div
        .class("flex flex-col gap-0.5")
        .children(
          h.span.class("text-ink-1", TYPE.ui, WEIGHT_MEDIUM).children(label),
          h.span.class("text-ink-3", TYPE.small).children(hint)
        ),
      h.div
        .class("inline-flex gap-0.5 rounded-[8px] bg-surface-sunken p-0.5")
        .children(
          choices.map(([value, word]) => {
            const pressed = value === current;

            return h.button
              .key(value)
              .attrs({
                type: "button",
                "aria-pressed": pressed ? "true" : "false",
              })
              .class(
                classNames(
                  "h-7 rounded-[6px] px-2.5",
                  TYPE.small,
                  WEIGHT_MEDIUM,
                  FOCUS_RING,
                  FEEDBACK_MOTION,
                  PRESS_FEEDBACK,
                  pressed
                    ? "bg-select-3 text-ink-1 shadow-xs"
                    : "text-ink-3 hover:text-ink-1"
                )
              )
              .on(
                "click",
                SettingsPageMessage.ClickedClient({ patch: patchOf(value) })
              )
              .children(word);
          })
        )
    );

const THEMES: ReadonlyArray<readonly [Theme, string]> = [
  ["dark", "Dark"],
  ["light", "Light"],
];

const SHORTCUTS: ReadonlyArray<readonly [SendShortcut, string]> = [
  ["enter", "Enter"],
  ["mod-enter-multiline", "Ctrl/Cmd+Enter when multi-line"],
  ["mod-enter", "Ctrl/Cmd+Enter"],
];

const FOLLOW_UPS: ReadonlyArray<readonly [FollowUpBehaviour, string]> = [
  ["queue", "Queue"],
  ["steer", "Steer"],
];

const COMPOSER_COLLAPSE: ReadonlyArray<
  readonly ["open" | "collapsed", string]
> = [
  ["open", "Open"],
  ["collapsed", "One line when idle"],
];

const TIMESTAMPS: ReadonlyArray<readonly [TimestampFormat, string]> = [
  ["relative", "Relative"],
  ["clock", "Clock"],
];

const WIDTHS: ReadonlyArray<readonly [ChatWidth, string]> = [
  ["comfortable", "Comfortable"],
  ["wide", "Wide"],
];

const DIFF_LAYOUTS: ReadonlyArray<readonly [DiffLayout, string]> = [
  ["unified", "Unified"],
  ["split", "Split"],
];

const TOOL_CALLS: ReadonlyArray<readonly [ToolVisibility, string]> = [
  ["showAll", "Show all"],
  ["hideSuccessful", "Hide successful"],
  ["hideAll", "Hide all"],
  ["zen", "Answers only"],
];

const SOUNDS: ReadonlyArray<readonly [Sounds, string]> = [
  ["off", "Off"],
  ["on", "On"],
];

const FONT_STEP = 0.05;

const textOf = (value: Option.Option<string>): string =>
  Option.getOrElse(value, () => "");

const fontScaleOf = (scale: number): number =>
  Math.min(
    MAX_FONT_SCALE,
    Math.max(MIN_FONT_SCALE, Math.round(scale * 100) / 100)
  );

const terminalFontSizeOf = (size: number): number =>
  Math.min(MAX_TERMINAL_FONT_SIZE, Math.max(MIN_TERMINAL_FONT_SIZE, size));

const TERMINAL_FONT_LIMIT = 200;

const NAV_ITEMS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
}> = [
  { id: "settings-providers", label: "Providers", icon: "Sparkles" },
  { id: "settings-executor", label: "Executor", icon: "Wrench" },
  { id: "settings-tools", label: "Allowed tools", icon: "ShieldCheck" },
  { id: "settings-machines", label: "Machines", icon: "Desktop" },
  { id: "settings-devices", label: "Devices", icon: "Lock" },
  { id: "settings-brain", label: "Brain settings", icon: "Brain" },
  { id: "settings-browser", label: "This browser", icon: "Settings" },
  { id: "settings-keyboard", label: "Keyboard", icon: "CornerDownLeft" },
  { id: "settings-advanced", label: "Advanced", icon: "Wrench" },
];

const jumpStrip = (h: H) =>
  h.nav
    .attr("aria-label", "Jump to a settings section")
    .class(
      "-mx-5 flex gap-(--space-1) overflow-x-auto overscroll-x-contain px-5 [scrollbar-width:none] md:-mx-8 md:px-8 lg:hidden"
    )
    .children(
      NAV_ITEMS.map((item) =>
        h.a
          .key(item.id)
          .attr("href", `#${item.id}`)
          .class(
            classNames(
              "flex min-h-(--hit-target) shrink-0 items-center gap-(--space-1-5) rounded-(--radius-small) bg-select-1 px-3 text-ink-2 hover:text-ink-1",
              FOCUS_RING
            ),
            TYPE.ui
          )
          .children(Icon(h, item.icon, "small"), item.label)
      )
    );

const brainModelRow = (
  h: H,
  model: SettingsPageModel,
  name: "titleModel" | "judgeModel",
  label: string,
  hint: string,
  current: Option.Option<string>,
  excludeBridge: boolean
) => {
  const value = textOr(model, name, textOf(current)).trim();
  const selected = value === "" ? Option.none() : Option.some(value);

  return h.div
    .class(
      "flex flex-wrap items-center justify-between gap-3 border-t border-stroke-1 py-3 first:border-t-0"
    )
    .children(
      h.div
        .class("flex min-w-0 flex-1 flex-col gap-0.5")
        .children(
          h.span.class("text-ink-1", TYPE.ui, WEIGHT_MEDIUM).children(label),
          h.span.class("text-ink-3", TYPE.small).children(hint)
        ),
      ModelPickerNoDeps(h, {
        key: `settings-model:${name}`,
        props: {
          selected,
          fallbackLabel: "None",
          triggerLabel: label,
          placement: "down",
          showThinking: false,
          excludeBridge,
          allowClear: true,
          openRequest: NO_OPEN_REQUEST,
        },
        onEmit: {
          Selected: ({ spec }) =>
            SettingsPageMessage.PickedBrainModel({ field: name, spec }),
        },
      })
    );
};

export const SettingsPageNoDeps = SettingsPageDef.make({
  init: () => ({
    fields: {},
    connectOpen: false,
    pairing: Option.none(),
    renaming: Option.none(),
    revoking: Option.none(),
    unlinking: Option.none(),
    notice: Option.none(),
    error: Option.none(),
    recordingKey: Option.none(),
    keyProblem: Option.none(),
  }),
  update: {
    UpdatedField: ($, { field: name, text }) =>
      $.evolve({ fields: (fields) => ({ ...fields, [name]: text }) }),
    PickedBrainModel: ($, { field: name, spec }) =>
      $.evolve({
        fields: (fields) => ({
          ...fields,
          [name]: Option.getOrElse(spec, () => ""),
        }),
      }),
    OpenedConnect: ($) => $.evolve({ connectOpen: true }),
    ClosedConnect: ($) => $.evolve({ connectOpen: false }),
    ConnectedProvider: ($, { problem }) =>
      $.evolve({
        connectOpen: false,
        notice: Option.isSome(problem)
          ? Option.none()
          : Option.some("Provider connected."),
        error: problem,
      }),
    ToggledFavorite: handleToggleFavorite,
    UpdatedModelId: ($, { accountId, text }) =>
      $.evolve({
        fields: (fields) => ({ ...fields, [modelIdField(accountId)]: text }),
      }),
    ClickedAddModel: handleAddModel,
    ClickedRefreshModels: handleRefreshModels,
    RefreshedModels: ($, { models, problem }) =>
      $.evolve({
        notice: Option.isSome(problem)
          ? Option.none()
          : Option.some(`${String(models)} models listed.`),
        error: problem,
      }),
    ClickedDisconnect: ($, { accountId }) =>
      $.run(
        CairnUi.DisconnectProvider.make({ input: { accountId } }).pipe(
          Command.match(done("Provider disconnected."))
        )
      ),
    ClickedLinkExecutor: handleLinkExecutor,
    ClickedUnlinkExecutor: ($) =>
      $.run(
        CairnUi.UnlinkExecutor.make({ input: {} }).pipe(
          Command.match(done("Executor unlinked."))
        )
      ),
    ClickedRemoveAlwaysAllowed: ($, { tool }) =>
      $.run(
        CairnUi.RemoveAlwaysAllowedTool.make({ input: { tool } }).pipe(
          Command.match(
            done(
              `Removed ${tool}. Threads launched from now on follow their mode for it.`
            )
          )
        )
      ),
    ClickedPairDevice: handlePair,
    IssuedCode: ($, { pairing }) => $.evolve({ pairing: Option.some(pairing) }),
    ClickedCopy: ($, { text }) =>
      $.run(
        CopyText.make({ text }).pipe(
          Command.match({
            onSuccess: () => SettingsPageMessage.Done({ notice: "Copied." }),
            onFailure: () =>
              SettingsPageMessage.Failed({
                reason: "This browser would not copy. Select the text instead.",
              }),
          })
        )
      ),
    ClickedRenameDevice: ($, { deviceId, label }) =>
      $.evolve({
        renaming: Option.some(deviceId),
        fields: (fields) => ({ ...fields, renameLabel: label }),
      }),
    ClickedSaveDevice: handleSaveDevice,
    CancelledRename: ($) => $.evolve({ renaming: Option.none() }),
    AskedRevoke: ($, { deviceId }) =>
      $.evolve({ revoking: Option.some(deviceId) }),
    ConfirmedRevoke: handleRevoke,
    CancelledRevoke: ($) => $.evolve({ revoking: Option.none() }),
    ClickedPush: ($) =>
      $.run(
        SubscribePush.make({ brainId: $.props.brainId }).pipe(
          Command.match({
            onSuccess: () =>
              SettingsPageMessage.Done({ notice: "Notifications are on." }),
            onFailure: (failure) =>
              SettingsPageMessage.Failed({
                reason:
                  failure._tag === "PushUnavailable"
                    ? "This browser did not allow notifications."
                    : callFailureText(failure),
              }),
          })
        )
      ),
    ClickedLinkPeer: handleLinkPeer,
    AskedUnlinkPeer: ($, { brainId }) =>
      $.evolve({ unlinking: Option.some(brainId) }),
    CancelledUnlinkPeer: ($) => $.evolve({ unlinking: Option.none() }),
    ConfirmedUnlinkPeer: handleUnlinkPeer,
    ToggledAdvanced: handleToggledAdvanced,
    OpenedThread: ($, { threadId }) =>
      $.emit(SettingsPageEvents.OpenedThread({ threadId })),
    ClickedSaveBrain: handleSaveBrain,
    ClickedClient: handleClient,
    ClickedRecordKey: ($, { id }) =>
      $.evolve({ recordingKey: Option.some(id), keyProblem: Option.none() }),
    CancelledKeyRecording: ($) =>
      $.evolve({ recordingKey: Option.none(), keyProblem: Option.none() }),
    RecordedKey: handleRecordedKey,
    RefusedKey: ($, { reason }) =>
      $.evolve({ keyProblem: Option.some(reason) }),
    ClickedUnassignKey: ($, { id }) =>
      $.run(
        saveKeys(
          withBinding($.props.clientSettings.keyBindings, id, "unassigned")
        )
      ),
    ClickedResetKey: ($, { id }) =>
      $.run(saveKeys(withoutBinding($.props.clientSettings.keyBindings, id))),
    ClickedResetAllKeys: ($) =>
      $.evolve({ recordingKey: Option.none(), keyProblem: Option.none() }).run(
        saveKeys({})
      ),
    Done: ($, { notice }) =>
      $.evolve({ notice: Option.some(notice), error: Option.none() }),
    Failed: ($, { reason }) =>
      $.evolve({ error: Option.some(reason), notice: Option.none() }),
  },
  subscriptions: ($) =>
    Option.match($.model.recordingKey, {
      onNone: () => [],
      onSome: (id) => [keyRecorder(id)],
    }),
  view: (h, model) => {
    const settings = settingsOf(h.queries.settings);
    const client = h.props.clientSettings;
    const executorStatus = h.queries.executor;
    const executorHealth = AsyncResult.isSuccess(executorStatus)
      ? Option.some(
          Option.match(executorStatus.value.toolCount, {
            onNone: () => executorStatus.value.status,
            onSome: (count) =>
              `${executorStatus.value.status}, ${String(count)} tools`,
          })
        )
      : Option.none();

    const providers = h.section
      .attrs({ id: "settings-providers", "aria-label": "Providers" })
      .class(sectionClass)
      .children(
        h.div
          .class("flex flex-wrap items-center justify-between gap-3")
          .children(
            sectionHeader(
              h,
              "Providers",
              "Connected model providers and which models appear in the picker."
            ),
            press(
              h,
              "Connect a provider",
              SettingsPageMessage.OpenedConnect(),
              {
                variant: "primary",
              }
            )
          ),
        Option.match(settings, {
          onNone: () => h.p.class("text-ink-3", TYPE.small).children("Loading"),
          onSome: (shown) => {
            const connected = shown.providers.filter(
              (line) => line.account._tag === "Connected"
            );

            return connected.length === 0
              ? h.p
                  .class("text-ink-3", TYPE.small)
                  .children(
                    "No providers yet. Connect one to give the brain models."
                  )
              : h.ul.children(
                  connected.map((line) =>
                    providerLine(
                      h,
                      model,
                      line,
                      new Set(shown.settings.favoriteModels)
                    )
                  )
                );
          },
        })
      );

    const executor = h.section
      .attrs({ id: "settings-executor", "aria-label": "Executor" })
      .class(sectionClass)
      .children(
        sectionHeader(
          h,
          "Executor",
          "Connect MCP servers and third-party tools through Executor."
        ),
        Option.match(
          Option.flatMap(settings, (shown) => shown.settings.executor),
          {
            onNone: () => [
              h.form
                .class("flex flex-col gap-3")
                .on("submit", SettingsPageMessage.ClickedLinkExecutor())
                .children(
                  h.p
                    .class("text-ink-2", TYPE.small)
                    .children("Link Executor to give threads its tools."),
                  field(h, model, "executorUrl", "Executor address", {
                    kind: "url",
                    placeholder: "https://executor.example",
                  }),
                  field(h, model, "executorToken", "Access token", {
                    kind: "password",
                  }),
                  field(h, model, "executorClient", "Client id"),
                  h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
                  h.div.class("flex justify-end").children(
                    press(
                      h,
                      "Link Executor",
                      SettingsPageMessage.ClickedLinkExecutor(),
                      {
                        variant: "primary",
                        busy: h.isRunning(LinkExecutor),
                      }
                    )
                  )
                ),
            ],
            onSome: (link) => [
              h.div
                .attr("data-slot", "executor-link")
                .class("flex flex-wrap items-center gap-(--space-2)", TYPE.ui)
                .children(
                  h.span
                    .class(
                      "min-w-0 flex-1 truncate font-(family-name:--font-code) text-ink-1",
                      TYPE.small
                    )
                    .children(link.url),
                  StatusBadge(h, healthOf(link.grant)),
                  Option.match(executorHealth, {
                    onNone: () => null,
                    onSome: (status) =>
                      h.span
                        .attr("data-slot", "executor-health")
                        .class("text-ink-3", TYPE.small)
                        .children(status),
                  }),
                  press(
                    h,
                    "Unlink",
                    SettingsPageMessage.ClickedUnlinkExecutor(),
                    {
                      variant: "danger",
                      name: "Unlink Executor",
                    }
                  )
                ),
            ],
          }
        )
      );

    const tools = h.section
      .attrs({ id: "settings-tools", "aria-label": "Allowed tools" })
      .class(sectionClass)
      .children(
        sectionHeader(
          h,
          "Allowed tools",
          "Tools every thread you start from now on runs without asking. Subagents still ask. Removing one does not take it back from threads already open."
        ),
        Option.match(settings, {
          onNone: () => null,
          onSome: (shown) =>
            shown.settings.alwaysAllowedTools.length === 0
              ? h.p
                  .class("text-ink-3", TYPE.small)
                  .children(
                    "No tools yet. Choose Always allow on a tool approval to add one."
                  )
              : h.ul.children(
                  shown.settings.alwaysAllowedTools.map((tool) =>
                    alwaysAllowedLine(h, tool)
                  )
                ),
        })
      );

    const devices = h.section
      .attrs({ id: "settings-devices", "aria-label": "Devices" })
      .class(sectionClass)
      .children(
        sectionHeader(
          h,
          "Devices",
          "Signed-in clients that control this brain. They do not run work. Each one has full access: threads, files, terminals, and pairing or revoking devices. Supported browsers use a device key; other browsers and the CLI use a bearer token."
        ),
        Option.match(settings, {
          onNone: () => null,
          onSome: (shown) =>
            h.ul.children(
              shown.devices.map((line) => deviceLine(h, model, line))
            ),
        }),
        h.form
          .class("flex flex-wrap items-end gap-(--space-2)")
          .on("submit", SettingsPageMessage.ClickedPairDevice())
          .children(
            field(h, model, "deviceLabel", "New device name", {
              placeholder: "Phone",
            }),
            h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
            press(
              h,
              "Pair new device",
              SettingsPageMessage.ClickedPairDevice(),
              {
                variant: "primary",
                busy: h.isRunning(IssuePairingCode),
              }
            )
          ),
        Option.match(model.pairing, {
          onNone: () => null,
          onSome: (pairing) =>
            h.div
              .attrs({ "data-slot": "pairing-code", role: "status" })
              .class(
                "flex flex-col gap-(--space-2) rounded-(--radius-medium) bg-select-1 p-(--space-4)"
              )
              .children(
                h.p
                  .class("text-ink-2", TYPE.small)
                  .children(
                    "Enter this code on the new device, or open the link there. Valid for 5 minutes."
                  ),
                h.p
                  .attr("data-slot", "pairing-access")
                  .class("text-ink-1", TYPE.small)
                  .children(
                    "Whoever redeems this code gets full access to this brain: every thread and file, terminals, and pairing or revoking devices. Share it only with a device you own."
                  ),
                h.p
                  .attr("data-slot", "code")
                  .class(
                    "font-(family-name:--font-code) text-ink-1 tracking-[0.16em]",
                    TYPE.display,
                    WEIGHT_STRONG
                  )
                  .children(pairing.code),
                h.code
                  .attr("data-slot", "pairing-uri")
                  .class(
                    "break-all font-(family-name:--font-code) text-ink-3",
                    TYPE.micro
                  )
                  .children(pairing.uri),
                h.div
                  .class("flex gap-(--space-2) pt-1")
                  .children(
                    press(
                      h,
                      "Copy code",
                      SettingsPageMessage.ClickedCopy({ text: pairing.code })
                    ),
                    press(
                      h,
                      "Copy link",
                      SettingsPageMessage.ClickedCopy({ text: pairing.uri })
                    )
                  )
              ),
        }),
        h.div
          .class(
            "flex flex-wrap items-center justify-between gap-(--space-2) border-t border-stroke-1 pt-3"
          )
          .children(
            h.span
              .class("text-ink-2", TYPE.small)
              .children(
                "Get notified on this browser when a thread needs you."
              ),
            press(
              h,
              "Turn on notifications",
              SettingsPageMessage.ClickedPush(),
              {
                busy: h.isRunning(SubscribePush),
              }
            )
          )
      );

    const machines = h.section
      .attrs({ id: "settings-machines", "aria-label": "Machines" })
      .class(sectionClass)
      .children(
        MachinesSectionNoDeps(h, {
          key: `machines:${h.props.brainId}`,
          props: { brainId: h.props.brainId, brainName: h.props.brainName },
          onEmit: {
            OpenedThread: ({ threadId }) =>
              SettingsPageMessage.OpenedThread({ threadId }),
          },
        })
      );

    const peers = h.section
      .attrs({ id: "settings-peers", "aria-label": "Peer brains" })
      .class("flex flex-col gap-(--space-4)")
      .children(
        h.div
          .class("flex flex-col gap-0.5")
          .children(
            h.h3
              .class("text-ink-1", TYPE.body, WEIGHT_STRONG)
              .children("Peer brains"),
            h.p
              .class("text-ink-3", TYPE.small)
              .children(
                "Links another Cairn brain, with its own projects, threads and history, so that each can start threads on the other. To run work on a machine of yours, add it under Machines instead."
              )
          ),
        Option.match(settings, {
          onNone: () => null,
          onSome: (shown) =>
            shown.peers.length === 0
              ? h.p.class("text-ink-3", TYPE.small).children("No peers linked.")
              : h.ul.children(
                  shown.peers.map((line) => peerLine(h, model, line))
                ),
        }),
        h.form
          .class("flex flex-col gap-3")
          .on("submit", SettingsPageMessage.ClickedLinkPeer())
          .children(
            field(h, model, "peerUrl", "Peer address", {
              kind: "url",
              placeholder: "https://peer.example",
            }),
            field(h, model, "peerCode", "Peer pairing code"),
            h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
            h.div.class("flex justify-end").children(
              press(h, "Link peer", SettingsPageMessage.ClickedLinkPeer(), {
                variant: "primary",
                busy: h.isRunning(LinkPeer),
              })
            )
          )
      );

    const advanced = h.section
      .attrs({ id: "settings-advanced", "aria-label": "Advanced" })
      .class(sectionClass)
      .children(
        h.details
          .open(client.advancedSettingsOpen)
          .on("toggle", ({ open }) =>
            SettingsPageMessage.ToggledAdvanced({ open })
          )
          .class("group/advanced flex flex-col")
          .children(
            h.summary
              .class(
                classNames(
                  "flex cursor-pointer items-start gap-(--space-2) rounded-(--radius-small) max-md:min-h-(--hit-target)",
                  FOCUS_RING
                )
              )
              .children(
                h.span
                  .class(
                    "flex h-6 shrink-0 items-center text-ink-3 group-open/advanced:rotate-90"
                  )
                  .children(Icon(h, "ChevronRight", "small")),
                sectionHeader(h, "Advanced", "Peer brains.")
              ),
            h.div.class("pt-(--space-4)", TOUCH_CONTROLS).children(peers)
          )
      );

    const brain = Option.match(settings, {
      onNone: () => null,
      onSome: (shown) => {
        const current = shown.settings;

        return h.section
          .attrs({ id: "settings-brain", "aria-label": "Brain settings" })
          .class(sectionClass)
          .children(
            h.div
              .class("flex flex-wrap items-center justify-between gap-3")
              .children(
                sectionHeader(
                  h,
                  "Brain settings",
                  "Identity, title and judge models, and bridge concurrency shared across devices."
                ),
                press(
                  h,
                  "Save brain settings",
                  SettingsPageMessage.ClickedSaveBrain(),
                  {
                    variant: "primary",
                    busy:
                      h.isRunning(CairnUi.UpdateSettings) ||
                      h.isRunning(CairnUi.SetAllowedOrigins),
                  }
                )
              ),
            h.form
              .class("flex flex-col gap-3")
              .on("submit", SettingsPageMessage.ClickedSaveBrain())
              .children(
                field(h, model, "name", "Brain name", {
                  fallback: textOf(current.name),
                }),
                h.div
                  .class("flex flex-col")
                  .children(
                    brainModelRow(
                      h,
                      model,
                      "titleModel",
                      "Title model",
                      "Cheap model that names threads and branches (never Bridge)",
                      current.titleModel,
                      true
                    ),
                    brainModelRow(
                      h,
                      model,
                      "judgeModel",
                      "Judge model",
                      "Evaluates goal criteria that use a model judge",
                      current.judgeModel,
                      false
                    )
                  ),
                field(h, model, "bridgeSlotCap", "Bridge slots", {
                  fallback: String(current.bridgeSlotCap),
                  hint: "Maximum parallel Claude generation permits.",
                }),
                field(h, model, "allowedOrigins", "Allowed origins", {
                  fallback: current.allowedOrigins.join("\n"),
                  hint: "Separate origins with spaces or commas.",
                }),
                h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" })
              )
          );
      },
    });

    const clientSection = h.section
      .attrs({ id: "settings-browser", "aria-label": "This browser" })
      .class(sectionClass)
      .children(
        sectionHeader(
          h,
          "This browser",
          "Preferences stored locally on this device."
        ),
        h.div.class("flex flex-col").children(
          choiceGroup(
            h,
            "Theme",
            "Dark is the default look; light switches surfaces to daylight",
            THEMES,
            client.theme,
            (theme) => ({ theme })
          ),
          choiceGroup(
            h,
            "Send with",
            "Keyboard shortcut to send from the composer. On a phone, Return breaks the line and the Send button sends.",
            SHORTCUTS,
            client.sendShortcut,
            (sendShortcut) => ({ sendShortcut })
          ),
          choiceGroup(
            h,
            "While a turn runs",
            "What sending does while the thread works; the other shortcut does the other",
            FOLLOW_UPS,
            client.followUp,
            (followUp) => ({ followUp })
          ),
          choiceGroup(
            h,
            "Composer",
            "Collapse a thread's composer to one line while you are not writing in it",
            COMPOSER_COLLAPSE,
            client.composerCollapsed ? "collapsed" : "open",
            (collapse) => ({ composerCollapsed: collapse === "collapsed" })
          ),
          choiceGroup(
            h,
            "Timestamps",
            "How times appear in threads and activity",
            TIMESTAMPS,
            client.timestampFormat,
            (timestampFormat) => ({ timestampFormat })
          ),
          choiceGroup(
            h,
            "Chat width",
            "Reading measure for thread transcripts",
            WIDTHS,
            client.chatWidth,
            (chatWidth) => ({ chatWidth })
          ),
          choiceGroup(
            h,
            "Tool calls",
            "What threads show of the commands, edits and searches agents run. Hide successful keeps failures; Answers only shows your messages and each turn's final answer. Requests always show.",
            TOOL_CALLS,
            client.toolVisibility,
            (toolVisibility) => ({ toolVisibility })
          ),
          choiceGroup(
            h,
            "Diff layout",
            "How the Changes panel shows a file's diff; Split needs a wide panel",
            DIFF_LAYOUTS,
            client.diffLayout,
            (diffLayout) => ({ diffLayout })
          ),
          choiceGroup(
            h,
            "Sounds",
            "A short chime when a thread finishes or asks for you while no tab on this device shows it",
            SOUNDS,
            client.sounds,
            (sounds) => ({ sounds })
          ),
          h.div
            .attrs({ role: "group", "aria-label": "Text size" })
            .class(
              "flex flex-wrap items-center justify-between gap-3 border-t border-stroke-1 py-3"
            )
            .children(
              h.div
                .class("flex flex-col gap-0.5")
                .children(
                  h.span
                    .class("text-ink-1", TYPE.ui, WEIGHT_MEDIUM)
                    .children("Text size"),
                  h.span
                    .class("text-ink-3", TYPE.small)
                    .children("Scales UI and transcript type proportionally")
                ),
              h.div.class("flex items-center gap-2").children(
                press(
                  h,
                  "Smaller",
                  SettingsPageMessage.ClickedClient({
                    patch: {
                      fontScale: fontScaleOf(client.fontScale - FONT_STEP),
                    },
                  }),
                  { variant: "secondary" }
                ),
                h.span
                  .attr("data-slot", "font-scale")
                  .class(
                    "min-w-10 text-center font-(family-name:--font-code) tabular-nums text-ink-1",
                    TYPE.small
                  )
                  .children(`${String(Math.round(client.fontScale * 100))}%`),
                press(
                  h,
                  "Larger",
                  SettingsPageMessage.ClickedClient({
                    patch: {
                      fontScale: fontScaleOf(client.fontScale + FONT_STEP),
                    },
                  }),
                  { variant: "secondary" }
                )
              )
            ),
          h.div
            .attr("data-slot", "terminal-font")
            .class(
              "flex flex-wrap items-end gap-3 border-t border-stroke-1 py-3"
            )
            .children(
              h.div.class("min-w-0 flex-1").children(
                field(h, model, "terminalFont", "Terminal font", {
                  fallback: client.terminalFontFamily,
                  placeholder: "The app's code font",
                  hint: "A monospace font installed on this device, such as JetBrains Mono. Leave it empty for the app's code font; a font that is not monospace is not used.",
                })
              ),
              press(
                h,
                "Save font",
                SettingsPageMessage.ClickedClient({
                  patch: {
                    terminalFontFamily: textOr(
                      model,
                      "terminalFont",
                      client.terminalFontFamily
                    )
                      .trim()
                      .slice(0, TERMINAL_FONT_LIMIT),
                  },
                }),
                { variant: "secondary" }
              )
            ),
          h.div
            .attrs({ role: "group", "aria-label": "Terminal text size" })
            .class(
              "flex flex-wrap items-center justify-between gap-3 border-t border-stroke-1 py-3"
            )
            .children(
              h.div
                .class("flex flex-col gap-0.5")
                .children(
                  h.span
                    .class("text-ink-1", TYPE.ui, WEIGHT_MEDIUM)
                    .children("Terminal text size"),
                  h.span
                    .class("text-ink-3", TYPE.small)
                    .children("Size of the text in a thread's terminal")
                ),
              h.div.class("flex items-center gap-2").children(
                press(
                  h,
                  "Smaller",
                  SettingsPageMessage.ClickedClient({
                    patch: {
                      terminalFontSize: terminalFontSizeOf(
                        client.terminalFontSize - 1
                      ),
                    },
                  }),
                  { variant: "secondary", name: "Smaller terminal text" }
                ),
                h.span
                  .attr("data-slot", "terminal-font-size")
                  .class(
                    "min-w-10 text-center font-(family-name:--font-code) tabular-nums text-ink-1",
                    TYPE.small
                  )
                  .children(`${String(client.terminalFontSize)}px`),
                press(
                  h,
                  "Larger",
                  SettingsPageMessage.ClickedClient({
                    patch: {
                      terminalFontSize: terminalFontSizeOf(
                        client.terminalFontSize + 1
                      ),
                    },
                  }),
                  { variant: "secondary", name: "Larger terminal text" }
                )
              )
            )
        )
      );

    const keyboardSection = h.section
      .attrs({ id: "settings-keyboard", "aria-label": "Keyboard" })
      .class(sectionClass)
      .children(
        sectionHeader(
          h,
          "Keyboard",
          "Shortcuts for threads and the composer, kept in this browser. A browser can keep some of them for its own tabs."
        ),
        Object.keys(client.keyBindings).length > 0 &&
          h.div.children(
            press(
              h,
              "Reset all shortcuts",
              SettingsPageMessage.ClickedResetAllKeys()
            )
          ),
        keyList(
          h,
          isApplePlatform(globalThis.navigator.userAgent),
          boundThreadKeys(client.keyBindings),
          {
            recording: model.recordingKey,
            problem: model.keyProblem,
            onRecord: (id) => SettingsPageMessage.ClickedRecordKey({ id }),
            onCancel: SettingsPageMessage.CancelledKeyRecording(),
            onUnassign: (id) => SettingsPageMessage.ClickedUnassignKey({ id }),
            onReset: (id) => SettingsPageMessage.ClickedResetKey({ id }),
          }
        )
      );

    return h.main
      .attrs({ "data-slot": "settings-page", "aria-label": "Settings" })
      .class("flex min-h-0 flex-1 overflow-hidden")
      .children(
        h.nav
          .attr("aria-label", "Settings sections")
          .class(
            "hidden w-48 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-stroke-1 px-3 py-5 lg:flex"
          )
          .children(
            h.h1
              .class("px-2.5 pb-3 text-ink-1", TYPE.title, WEIGHT_STRONG)
              .children("Settings"),
            NAV_ITEMS.map((item) =>
              h.a
                .key(item.id)
                .attr("href", `#${item.id}`)
                .class(
                  "flex h-8 items-center gap-2 rounded-[7px] px-2.5 text-ink-2 hover:bg-select-1 hover:text-ink-1",
                  TYPE.ui,
                  FOCUS_RING,
                  FEEDBACK_MOTION
                )
                .children(Icon(h, item.icon, "small"), item.label)
            )
          ),
        h.div
          .class("min-w-0 flex-1 overflow-y-auto")
          .children(
            h.div
              .class(
                "mx-auto flex w-full max-w-2xl flex-col gap-7 px-5 py-6 md:px-8 md:py-7 lg:mx-0 lg:px-10"
              )
              .children(
                h.h1
                  .class("text-ink-1 lg:hidden", TYPE.title, WEIGHT_STRONG)
                  .children("Settings"),
                jumpStrip(h),
                Option.isSome(model.notice) &&
                  h.p
                    .attr("role", "status")
                    .class(
                      "rounded-(--radius-small) bg-tone-done-wash px-3 py-2 text-tone-done",
                      TYPE.small,
                      WEIGHT_MEDIUM
                    )
                    .children(model.notice.value),
                Option.isSome(model.error) &&
                  h.p
                    .attr("role", "alert")
                    .class(
                      "rounded-(--radius-small) bg-tone-failed-wash px-3 py-2 text-tone-failed",
                      TYPE.small,
                      WEIGHT_MEDIUM
                    )
                    .children(model.error.value),
                providers,
                executor,
                tools,
                machines,
                devices,
                brain,
                clientSection,
                keyboardSection,
                advanced
              )
          ),
        Sheet(h, {
          id: "connect-provider",
          title: "Connect a provider",
          kind: "dialog",
          layout: "text",
          role: "dialog",
          open: model.connectOpen,
          closeLabel: "Close",
          onClose: () => SettingsPageMessage.ClosedConnect(),
          body: [
            ProviderConnectFormNoDeps(h, {
              key: `connect:${h.props.brainId}`,
              props: { brainId: h.props.brainId },
              onEmit: {
                Connected: ({ problem }) =>
                  SettingsPageMessage.ConnectedProvider({ problem }),
              },
            }),
          ],
          actions: [],
        })
      );
  },
});
