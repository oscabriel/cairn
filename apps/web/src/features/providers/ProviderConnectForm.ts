import { AccountId, BrainId } from "@cairn/domain/Ids";
import { ConnectProviderRequest } from "@cairn/domain/wire/Providers";
import type {
  ProviderAuthMethod,
  ProviderDescriptor,
  ProviderMethods,
} from "@cairn/domain/wire/Providers";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import {
  ConnectProvider,
  ProviderMethodsQuery,
} from "../../queries/BrainCommands.ts";
import { callFailureText } from "../Describe.ts";

export const ProviderConnectMessage = UiSchema.TaggedEnum({
  PickedProvider: { value: Schema.String },
  PickedMethod: { value: Schema.String },
  UpdatedValue: { key: Schema.String, text: Schema.String },
  ClickedConnect: {},
  Connected: {
    accountId: AccountId,
    models: Schema.Int,
    problem: Schema.Option(Schema.String),
  },
  Failed: { reason: Schema.String },
});

export type ProviderConnectMessage = typeof ProviderConnectMessage.Type;

export const ProviderConnectEvents = UiSchema.TaggedEnum({
  Connected: { accountId: AccountId, problem: Schema.Option(Schema.String) },
});

export const ProviderConnectProps = Schema.Struct({ brainId: BrainId });

export const ProviderConnectModel = Schema.Struct({
  provider: Schema.String,
  method: Schema.String,
  values: Schema.Record(Schema.String, Schema.String),
  connected: Schema.Option(Schema.String),
  error: Schema.Option(Schema.String),
});

export type ProviderConnectModel = typeof ProviderConnectModel.Type;

const ProviderConnectDef = Html.component({
  name: "ProviderConnectForm",
  props: ProviderConnectProps,
  model: ProviderConnectModel,
  message: ProviderConnectMessage,
  events: ProviderConnectEvents,
  queries: {
    methods: {
      query: ProviderMethodsQuery,
      args: ({ props }) => ({ brainId: props.brainId }),
    },
  },
});

const providerOf = (
  methods: ProviderMethods,
  kind: string
): Option.Option<ProviderDescriptor> =>
  Option.fromNullishOr(
    methods.providers.find((provider) => provider.kind === kind)
  );

const methodOf = (
  provider: ProviderDescriptor,
  id: string
): Option.Option<ProviderAuthMethod> =>
  Option.fromNullishOr(
    provider.methods.find((method) => method.id === id) ?? provider.methods[0]
  );

export const isPastable = (method: ProviderAuthMethod): boolean =>
  method.flow === "paste" || method.flow === "none";

const decodeRequest = Schema.decodeUnknownOption(ConnectProviderRequest);

export const connectRequestOf = (
  provider: ProviderDescriptor,
  method: ProviderAuthMethod,
  values: Readonly<Record<string, string>>
) => {
  const filled = Object.fromEntries(
    method.prompts.flatMap((prompt) => {
      const value = (values[prompt.key] ?? "").trim();

      return value === "" ? [] : [[prompt.key, value] as const];
    })
  );

  return decodeRequest({
    ...filled,
    provider: provider.kind,
    apiKey: filled.apiKey ?? "",
    probe: true,
  });
};

const missingPrompt = (
  method: ProviderAuthMethod,
  values: Readonly<Record<string, string>>
): Option.Option<string> =>
  Option.fromNullishOr(
    method.prompts.find(
      (prompt) => !prompt.optional && (values[prompt.key] ?? "").trim() === ""
    )?.label
  );

const handleConnect = ProviderConnectDef.update("ClickedConnect", ($) => {
  const result = $.queries.methods;

  if (!AsyncResult.isSuccess(result)) {
    return $.model;
  }

  const provider = providerOf(result.value, $.model.provider);
  const method = Option.flatMap(provider, (shown) =>
    methodOf(shown, $.model.method)
  );

  if (Option.isNone(provider) || Option.isNone(method)) {
    return $.evolve({ error: Option.some("Pick a provider first.") });
  }

  const missing = missingPrompt(method.value, $.model.values);

  if (Option.isSome(missing)) {
    return $.evolve({ error: Option.some(`Fill in ${missing.value}.`) });
  }

  const request = connectRequestOf(
    provider.value,
    method.value,
    $.model.values
  );

  if (Option.isNone(request)) {
    return $.evolve({
      error: Option.some(
        "One of the values does not look right. Check the address."
      ),
    });
  }

  return $.evolve({ error: Option.none() }).run(
    ConnectProvider.make({
      brainId: $.props.brainId,
      request: request.value,
    }).pipe(
      Command.match({
        onSuccess: (connected) =>
          ProviderConnectMessage.Connected({
            accountId: connected.accountId,
            models: connected.models.length,
            problem: connected.message,
          }),
        onFailure: (failure) =>
          ProviderConnectMessage.Failed({ reason: callFailureText(failure) }),
      })
    )
  );
});

const pickerClass = `h-9 rounded-(--radius-medium) bg-select-2 px-3 text-ink-1 hover:bg-select-3 ${FOCUS_RING} ${FEEDBACK_MOTION}`;

const promptField = (
  h: Html.H<ProviderConnectMessage>,
  model: ProviderConnectModel,
  provider: ProviderDescriptor,
  method: ProviderAuthMethod
) =>
  method.prompts.map((prompt) =>
    TextField(h, {
      ...fieldDefaults(
        `${provider.kind}-${prompt.key}`,
        prompt.optional ? `${prompt.label} (optional)` : prompt.label,
        model.values[prompt.key] ?? "",
        (text) => ProviderConnectMessage.UpdatedValue({ key: prompt.key, text })
      ),
      kind: prompt.kind === "secret" ? "password" : prompt.kind,
      placeholder:
        prompt.key === "baseUrl"
          ? Option.orElse(prompt.placeholder, () => provider.defaultBaseUrl)
          : prompt.placeholder,
    })
  );

export const ProviderConnectFormNoDeps = ProviderConnectDef.make({
  init: () => ({
    provider: "",
    method: "",
    values: {},
    connected: Option.none(),
    error: Option.none(),
  }),
  update: {
    PickedProvider: ($, { value }) =>
      $.evolve({
        provider: value,
        method: "",
        values: {},
        error: Option.none(),
      }),
    PickedMethod: ($, { value }) => $.evolve({ method: value, values: {} }),
    UpdatedValue: ($, { key, text }) =>
      $.evolve({ values: (values) => ({ ...values, [key]: text }) }),
    ClickedConnect: handleConnect,
    Connected: ($, { accountId, models, problem }) =>
      $.evolve({
        values: {},
        connected: Option.isSome(problem)
          ? Option.none()
          : Option.some(
              `Connected. ${String(models)} models are ready to enable.`
            ),
        error: problem,
      }).emit(ProviderConnectEvents.Connected({ accountId, problem })),
    Failed: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) =>
    h.div
      .attr("data-slot", "provider-connect")
      .class("flex flex-col gap-(--space-3)")
      .children(
        AsyncResult.match(h.queries.methods, {
          onInitial: () =>
            h.p.class("text-ink-3").children("Asking the brain for providers"),
          onFailure: () =>
            h.p
              .attr("role", "alert")
              .class("text-tone-failed")
              .children(
                "The brain did not list its providers. Check its connection."
              ),
          onSuccess: ({ value }) => {
            const provider = providerOf(value, model.provider);
            const method = Option.flatMap(provider, (shown) =>
              methodOf(shown, model.method)
            );

            return h.form
              .class("flex flex-col gap-(--space-3)")
              .on("submit", ProviderConnectMessage.ClickedConnect())
              .children(
                h.input
                  .attrs({ type: "submit", hidden: "", tabindex: "-1" })
                  .class("hidden"),
                h.label
                  .class(
                    "flex flex-col gap-(--space-1) text-ink-2",
                    TYPE.ui,
                    WEIGHT_MEDIUM
                  )
                  .children(
                    "Provider",
                    h.select
                      .attrs({ "aria-label": "Provider", name: "provider" })
                      .class(pickerClass, TYPE.ui)
                      .value(model.provider)
                      .on("change", ({ value: picked }) =>
                        ProviderConnectMessage.PickedProvider({ value: picked })
                      )
                      .children(
                        h.option
                          .key("none")
                          .attr("value", "")
                          .selected(model.provider === "")
                          .children("Pick a provider"),
                        value.providers.map((shown) =>
                          h.option
                            .key(shown.kind)
                            .attr("value", shown.kind)
                            .selected(shown.kind === model.provider)
                            .children(shown.label)
                        )
                      )
                  ),
                Option.isSome(provider) &&
                  provider.value.methods.length > 1 &&
                  h.label
                    .class(
                      "flex flex-col gap-(--space-1) text-ink-2",
                      TYPE.ui,
                      WEIGHT_MEDIUM
                    )
                    .children(
                      "Sign-in method",
                      h.select
                        .attrs({
                          "aria-label": "Sign-in method",
                          name: "method",
                        })
                        .class(pickerClass, TYPE.ui)
                        .value(
                          Option.match(method, {
                            onNone: () => "",
                            onSome: (shown) => shown.id,
                          })
                        )
                        .on("change", ({ value: picked }) =>
                          ProviderConnectMessage.PickedMethod({ value: picked })
                        )
                        .children(
                          provider.value.methods.map((shown) =>
                            h.option
                              .key(shown.id)
                              .attr("value", shown.id)
                              .children(shown.label)
                          )
                        )
                    ),
                Option.isSome(provider) &&
                  Option.isSome(method) &&
                  (isPastable(method.value)
                    ? promptField(h, model, provider.value, method.value)
                    : h.p
                        .class("text-ink-2", TYPE.small)
                        .children(
                          `${method.value.label} signs in on the brain's host. Run it there, then come back.`
                        )),
                Option.isSome(provider) &&
                  Option.isSome(method) &&
                  isPastable(method.value) &&
                  h.div.class("flex justify-end").children(
                    Button(
                      h,
                      {
                        ...buttonDefaults<ProviderConnectMessage>(),
                        variant: "primary",
                        isBusy: h.isRunning(ConnectProvider),
                        onPress: Option.some(
                          ProviderConnectMessage.ClickedConnect()
                        ),
                      },
                      [`Connect ${provider.value.label}`]
                    )
                  )
              );
          },
        }),
        Option.isSome(model.connected) &&
          h.p
            .attr("role", "status")
            .class("text-tone-done", TYPE.small)
            .children(model.connected.value),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed", TYPE.small)
            .children(model.error.value)
      ),
});
