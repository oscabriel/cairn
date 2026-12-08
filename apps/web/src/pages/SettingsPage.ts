import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import { Settings as SettingsAggregate } from "@cairn/domain/aggregates/Settings";
import type { SettingsState } from "@cairn/domain/aggregates/Settings";
import { AccountId, BRAIN_KEY, BrainId, DeviceId } from "@cairn/domain/Ids";
import { ModelSpec, Origin, Title } from "@cairn/domain/Types";
import type {
  BrainSettings,
  DeviceLine,
  PeerLine,
  ProviderLine,
} from "@cairn/domain/views/SettingsView";
import { Match, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { formatPairingUri } from "../domain/BrainCatalog.ts";
import type {
  ChatWidth,
  SendShortcut,
  Theme,
  TimestampFormat,
} from "../domain/ClientSettings.ts";
import {
  MAX_FONT_SCALE,
  MIN_FONT_SCALE,
  Settings,
  StoredSettings,
} from "../domain/ClientSettings.ts";
import {
  callFailureText,
  commandFailureText,
  NO_SETTINGS_CHANGE,
  timeText,
} from "../features/Describe.ts";
import { ProviderConnectFormNoDeps } from "../features/providers/ProviderConnectForm.ts";
import { StatusBadge } from "../kit/Badge.ts";
import type { Status } from "../kit/Badge.ts";
import { Button, buttonDefaults } from "../kit/Button.ts";
import { ToggleChip } from "../kit/Chip.ts";
import { TYPE, WEIGHT_MEDIUM, WEIGHT_STRONG } from "../kit/Classes.ts";
import { fieldDefaults, TextField } from "../kit/Field.ts";
import type { FieldKind } from "../kit/Field.ts";
import { Sheet } from "../kit/Sheet.ts";
import {
  ExecutorStatusQuery,
  IssuePairingCode,
  LinkExecutor,
  LinkPeer,
  SubscribePush,
} from "../queries/BrainCommands.ts";
import { ExecutorLinkRequest, PeerLinkRequest } from "../queries/BrainWire.ts";
import { CairnUi } from "../queries/CairnUi.ts";
import { CopyText, SaveClientSettings } from "../queries/ClientCommands.ts";

export const SettingsField = Schema.Literals([
  "name",
  "defaultModel",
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
]);

export type SettingsField = typeof SettingsField.Type;

export const IssuedPairing = Schema.Struct({
  code: Schema.String,
  uri: Schema.String,
});

export const SettingsPageMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: SettingsField, text: Schema.String },
  OpenedConnect: {},
  ClosedConnect: {},
  ConnectedProvider: {},
  ToggledModel: { accountId: AccountId, model: ModelSpec },
  ClickedDisconnect: { accountId: AccountId },
  ClickedLinkExecutor: {},
  ClickedUnlinkExecutor: {},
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
  ClickedUnlinkPeer: { brainId: BrainId },
  ClickedSaveBrain: {},
  ClickedClient: { patch: StoredSettings },
  SavedClient: { settings: Settings },
  Done: { notice: Schema.String },
  Failed: { reason: Schema.String },
});

export type SettingsPageMessage = typeof SettingsPageMessage.Type;

export const SettingsPageEvents = UiSchema.TaggedEnum({
  ChangedClientSettings: { settings: Settings },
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
  notice: Schema.Option(Schema.String),
  error: Schema.Option(Schema.String),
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

const handleToggleModel = SettingsPageDef.update(
  "ToggledModel",
  ($, { accountId, model }) => {
    const provider = providerOf(settingsOf($.queries.settings), accountId);

    if (Option.isNone(provider)) {
      return $.model;
    }

    const enabled = provider.value.enabledModels;
    const models = enabled.includes(model)
      ? enabled.filter((shown) => shown !== model)
      : [...enabled, model];

    return $.run(
      CairnUi.SetEnabledModels.make({ input: { accountId, models } }).pipe(
        Command.match(done("Models saved."))
      )
    );
  }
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
          defaultModel: field("defaultModel", current.defaultModel),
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
        onSuccess: (settings) => SettingsPageMessage.SavedClient({ settings }),
        onFailure: () =>
          SettingsPageMessage.Failed({
            reason: "This browser could not save its settings.",
          }),
      })
    )
  )
);

const sectionClass =
  "flex flex-col gap-(--space-3) rounded-(--radius-medium) border border-stroke-1 bg-surface-raised p-(--space-4)";

const lineClass =
  "flex flex-wrap items-center gap-(--space-2) border-t border-stroke-1 py-(--space-2)";

type H = Html.H<SettingsPageMessage>;

const heading = (h: H, text: string) =>
  h.h2.class("text-ink-1", TYPE.ui, WEIGHT_STRONG).children(text);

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
  connected: { tone: "done", mark: "done", word: "Connected" },
  unknown: { tone: "neutral", mark: "todo", word: "Unchecked" },
  unreachable: { tone: "failed", mark: "failed", word: "Unreachable" },
  unauthorized: { tone: "waiting", mark: "warning", word: "Unauthorized" },
  "needs-sign-in": { tone: "waiting", mark: "warning", word: "Needs sign-in" },
  disabled: { tone: "neutral", mark: "idle", word: "Disabled" },
};

const healthOf = (health: string): Status =>
  HEALTH_STATUS[health] ?? { tone: "neutral", mark: "info", word: health };

const providerLine = (h: H, line: ProviderLine) =>
  Match.valueTags(line.account, {
    Absent: () => null,
    Disconnected: (account) =>
      h.li
        .key(line.accountId)
        .attr("data-account", line.accountId)
        .class(lineClass, TYPE.ui)
        .children(
          h.span
            .class("flex-1 text-ink-3")
            .children(`${account.label} (disconnected)`)
        ),
    Connected: (account) =>
      h.li
        .key(line.accountId)
        .attrs({ "data-account": line.accountId, "data-slot": "provider" })
        .class(lineClass, "flex-col items-stretch", TYPE.ui)
        .children(
          h.div.class("flex flex-wrap items-center gap-(--space-2)").children(
            h.span
              .class("min-w-0 flex-1 text-ink-1", WEIGHT_MEDIUM)
              .children(account.label),
            StatusBadge(h, healthOf(account.health)),
            Option.isSome(account.keyPrefix) &&
              h.code
                .class("text-ink-3", TYPE.small)
                .children(`${account.keyPrefix.value}...`),
            press(
              h,
              "Disconnect",
              SettingsPageMessage.ClickedDisconnect({
                accountId: line.accountId,
              }),
              { variant: "danger", name: `Disconnect ${account.label}` }
            )
          ),
          account.availableModels.length > 0 &&
            h.div
              .attrs({ role: "group", "aria-label": `${account.label} models` })
              .class("flex flex-wrap gap-(--space-1)")
              .children(
                account.availableModels.map((model) =>
                  ToggleChip(
                    h,
                    {
                      isPressed: account.enabledModels.includes(model),
                      onPress: Option.some(
                        SettingsPageMessage.ToggledModel({
                          accountId: line.accountId,
                          model,
                        })
                      ),
                    },
                    { glyph: Option.none(), label: model, count: Option.none() }
                  )
                )
              )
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
            ? h.span.class("flex flex-1 items-end gap-(--space-2)").children(
                field(h, model, "renameLabel", "Device name", {
                  fallback: device.label,
                }),
                press(h, "Cancel", SettingsPageMessage.CancelledRename(), {
                  variant: "ghost",
                }),
                press(h, "Save", SettingsPageMessage.ClickedSaveDevice(), {
                  variant: "primary",
                })
              )
            : h.span
                .class("min-w-0 flex-1 truncate text-ink-1")
                .children(device.label),
          h.span.class("text-ink-3", TYPE.small).children(device.platform),
          device.hasPush &&
            h.span.class("text-ink-3", TYPE.small).children("Notifications on"),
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
                { variant: "danger", name: `Revoke ${device.label}` }
              )
        );
    },
  });

const peerLine = (h: H, line: PeerLine) =>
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
            .class("min-w-0 flex-1 truncate text-ink-1")
            .children(peer.name),
          h.span.class("text-ink-3", TYPE.small).children(peer.baseUrl),
          StatusBadge(h, healthOf(peer.health)),
          press(
            h,
            "Unlink",
            SettingsPageMessage.ClickedUnlinkPeer({ brainId: line.brainId }),
            { variant: "danger", name: `Unlink ${peer.name}` }
          )
        ),
  });

const choiceGroup = <A extends string>(
  h: H,
  label: string,
  choices: ReadonlyArray<readonly [A, string]>,
  current: A,
  patchOf: (value: A) => typeof StoredSettings.Type
) =>
  h.div
    .attrs({ role: "group", "aria-label": label })
    .class("flex flex-wrap items-center gap-(--space-2)")
    .children(
      h.span.class("w-36 text-ink-2", TYPE.ui).children(label),
      choices.map(([value, word]) =>
        ToggleChip(
          h,
          {
            isPressed: value === current,
            onPress: Option.some(
              SettingsPageMessage.ClickedClient({ patch: patchOf(value) })
            ),
          },
          { glyph: Option.none(), label: word, count: Option.none() }
        )
      )
    );

const THEMES: ReadonlyArray<readonly [Theme, string]> = [
  ["dark", "Dark"],
  ["light", "Light"],
];

const SHORTCUTS: ReadonlyArray<readonly [SendShortcut, string]> = [
  ["enter", "Enter"],
  ["mod-enter", "Ctrl or Cmd+Enter"],
];

const TIMESTAMPS: ReadonlyArray<readonly [TimestampFormat, string]> = [
  ["relative", "Relative"],
  ["clock", "Clock"],
];

const WIDTHS: ReadonlyArray<readonly [ChatWidth, string]> = [
  ["comfortable", "Comfortable"],
  ["wide", "Wide"],
];

const FONT_STEP = 0.05;

const textOf = (value: Option.Option<string>): string =>
  Option.getOrElse(value, () => "");

const fontScaleOf = (scale: number): number =>
  Math.min(
    MAX_FONT_SCALE,
    Math.max(MIN_FONT_SCALE, Math.round(scale * 100) / 100)
  );

export const SettingsPageNoDeps = SettingsPageDef.make({
  init: () => ({
    fields: {},
    connectOpen: false,
    pairing: Option.none(),
    renaming: Option.none(),
    revoking: Option.none(),
    notice: Option.none(),
    error: Option.none(),
  }),
  update: {
    UpdatedField: ($, { field: name, text }) =>
      $.evolve({ fields: (fields) => ({ ...fields, [name]: text }) }),
    OpenedConnect: ($) => $.evolve({ connectOpen: true }),
    ClosedConnect: ($) => $.evolve({ connectOpen: false }),
    ConnectedProvider: ($) =>
      $.evolve({
        connectOpen: false,
        notice: Option.some("Provider connected."),
      }),
    ToggledModel: handleToggleModel,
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
    ClickedUnlinkPeer: ($, { brainId }) =>
      $.run(
        CairnUi.UnlinkPeerBrain.make({ input: { brainId } }).pipe(
          Command.match(done("Peer brain unlinked."))
        )
      ),
    ClickedSaveBrain: handleSaveBrain,
    ClickedClient: handleClient,
    SavedClient: ($, { settings }) =>
      $.emit(SettingsPageEvents.ChangedClientSettings({ settings })),
    Done: ($, { notice }) =>
      $.evolve({ notice: Option.some(notice), error: Option.none() }),
    Failed: ($, { reason }) =>
      $.evolve({ error: Option.some(reason), notice: Option.none() }),
  },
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
      .attr("aria-label", "Providers")
      .class(sectionClass)
      .children(
        h.div.class("flex items-center justify-between").children(
          heading(h, "Providers"),
          press(h, "Connect a provider", SettingsPageMessage.OpenedConnect(), {
            variant: "primary",
          })
        ),
        Option.match(settings, {
          onNone: () => h.p.class("text-ink-3").children("Loading"),
          onSome: (shown) =>
            shown.providers.length === 0
              ? h.p
                  .class("text-ink-3", TYPE.small)
                  .children(
                    "No providers yet. Connect one to give the brain models."
                  )
              : h.ul.children(
                  shown.providers.map((line) => providerLine(h, line))
                ),
        })
      );

    const executor = h.section
      .attr("aria-label", "Executor")
      .class(sectionClass)
      .children(
        heading(h, "Executor"),
        Option.match(
          Option.flatMap(settings, (shown) => shown.settings.executor),
          {
            onNone: () => [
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
              ),
            ],
            onSome: (link) => [
              h.div
                .attr("data-slot", "executor-link")
                .class("flex flex-wrap items-center gap-(--space-2)", TYPE.ui)
                .children(
                  h.span
                    .class("min-w-0 flex-1 truncate text-ink-1")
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

    const devices = h.section
      .attr("aria-label", "Authorized devices")
      .class(sectionClass)
      .children(
        heading(h, "Authorized devices"),
        Option.match(settings, {
          onNone: () => null,
          onSome: (shown) =>
            h.ul.children(
              shown.devices.map((line) => deviceLine(h, model, line))
            ),
        }),
        h.div.class("flex flex-wrap items-end gap-(--space-2)").children(
          field(h, model, "deviceLabel", "New device name", {
            placeholder: "Phone",
          }),
          press(h, "Pair new device", SettingsPageMessage.ClickedPairDevice(), {
            variant: "primary",
            busy: h.isRunning(IssuePairingCode),
          })
        ),
        Option.match(model.pairing, {
          onNone: () => null,
          onSome: (pairing) =>
            h.div
              .attrs({ "data-slot": "pairing-code", role: "status" })
              .class(
                "flex flex-col gap-(--space-2) rounded-(--radius-small) bg-surface-sunken p-(--space-3)"
              )
              .children(
                h.p
                  .class("text-ink-2", TYPE.small)
                  .children(
                    "Enter this code on the new device, or open the link there."
                  ),
                h.p
                  .attr("data-slot", "code")
                  .class(
                    "text-ink-1 tracking-widest",
                    TYPE.title,
                    WEIGHT_STRONG
                  )
                  .children(pairing.code),
                h.code
                  .attr("data-slot", "pairing-uri")
                  .class("break-all text-ink-2", TYPE.small)
                  .children(pairing.uri),
                h.div
                  .class("flex gap-(--space-2)")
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
          .class("flex items-center justify-between gap-(--space-2)")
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

    const peers = h.section
      .attr("aria-label", "Peer brains")
      .class(sectionClass)
      .children(
        heading(h, "Peer brains"),
        Option.match(settings, {
          onNone: () => null,
          onSome: (shown) =>
            shown.peers.length === 0
              ? h.p.class("text-ink-3", TYPE.small).children("No peers linked.")
              : h.ul.children(shown.peers.map((line) => peerLine(h, line))),
        }),
        field(h, model, "peerUrl", "Peer address", {
          kind: "url",
          placeholder: "https://peer.example",
        }),
        field(h, model, "peerCode", "Peer pairing code"),
        h.div.class("flex justify-end").children(
          press(h, "Link peer", SettingsPageMessage.ClickedLinkPeer(), {
            variant: "primary",
            busy: h.isRunning(LinkPeer),
          })
        )
      );

    const brain = Option.match(settings, {
      onNone: () => null,
      onSome: (shown) => {
        const current = shown.settings;

        return h.section
          .attr("aria-label", "Brain settings")
          .class(sectionClass)
          .children(
            heading(h, "Brain settings"),
            field(h, model, "name", "Brain name", {
              fallback: textOf(current.name),
            }),
            field(h, model, "defaultModel", "Default model", {
              fallback: textOf(current.defaultModel),
            }),
            field(h, model, "titleModel", "Title model", {
              fallback: textOf(current.titleModel),
            }),
            field(h, model, "judgeModel", "Judge model", {
              fallback: textOf(current.judgeModel),
            }),
            field(h, model, "bridgeSlotCap", "Bridge slots", {
              fallback: String(current.bridgeSlotCap),
            }),
            field(h, model, "allowedOrigins", "Allowed origins", {
              fallback: current.allowedOrigins.join("\n"),
              hint: "Separate origins with spaces or commas.",
            }),
            h.div.class("flex justify-end").children(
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
            )
          );
      },
    });

    const clientSection = h.section
      .attr("aria-label", "This browser")
      .class(sectionClass)
      .children(
        heading(h, "This browser"),
        choiceGroup(h, "Theme", THEMES, client.theme, (theme) => ({ theme })),
        choiceGroup(
          h,
          "Send with",
          SHORTCUTS,
          client.sendShortcut,
          (sendShortcut) => ({
            sendShortcut,
          })
        ),
        choiceGroup(
          h,
          "Timestamps",
          TIMESTAMPS,
          client.timestampFormat,
          (timestampFormat) => ({
            timestampFormat,
          })
        ),
        choiceGroup(h, "Chat width", WIDTHS, client.chatWidth, (chatWidth) => ({
          chatWidth,
        })),
        h.div
          .attrs({ role: "group", "aria-label": "Text size" })
          .class("flex items-center gap-(--space-2)")
          .children(
            h.span.class("w-36 text-ink-2", TYPE.ui).children("Text size"),
            press(
              h,
              "Smaller",
              SettingsPageMessage.ClickedClient({
                patch: { fontScale: fontScaleOf(client.fontScale - FONT_STEP) },
              }),
              { variant: "ghost" }
            ),
            h.span
              .attr("data-slot", "font-scale")
              .class("tabular-nums text-ink-1", TYPE.ui)
              .children(`${String(Math.round(client.fontScale * 100))}%`),
            press(
              h,
              "Larger",
              SettingsPageMessage.ClickedClient({
                patch: { fontScale: fontScaleOf(client.fontScale + FONT_STEP) },
              }),
              { variant: "ghost" }
            )
          )
      );

    return h.main
      .attrs({ "data-slot": "settings-page", "aria-label": "Settings" })
      .class(
        "mx-auto flex w-full max-w-3xl flex-col gap-(--space-4) overflow-y-auto px-(--space-4) py-(--space-6)"
      )
      .children(
        h.h1
          .class("text-ink-1", TYPE.title, WEIGHT_STRONG)
          .children("Settings"),
        Option.isSome(model.notice) &&
          h.p
            .attr("role", "status")
            .class("text-tone-done", TYPE.small)
            .children(model.notice.value),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed", TYPE.small)
            .children(model.error.value),
        providers,
        executor,
        devices,
        peers,
        brain,
        clientSection,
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
                Connected: () => SettingsPageMessage.ConnectedProvider(),
              },
            }),
          ],
          actions: [],
        })
      );
  },
});
