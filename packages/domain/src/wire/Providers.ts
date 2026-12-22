import { Schema } from "effect";

import { AccountId } from "../Ids.ts";
import { HttpUrl, ProviderAuthKind, ProviderKind, Title } from "../Types.ts";

export const AuthFlow = Schema.Literals(["paste", "auto", "code", "none"]);

export type AuthFlow = typeof AuthFlow.Type;

export const AuthPromptKind = Schema.Literals(["text", "secret", "url"]);

export const AuthPrompt = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  kind: AuthPromptKind,
  optional: Schema.Boolean,
  placeholder: Schema.OptionFromNullOr(Schema.String),
});

export type AuthPrompt = typeof AuthPrompt.Type;

export const ProviderAuthMethod = Schema.Struct({
  id: Schema.String,
  kind: ProviderAuthKind,
  label: Schema.String,
  flow: AuthFlow,
  piProviderId: Schema.String,
  prompts: Schema.Array(AuthPrompt),
});

export type ProviderAuthMethod = typeof ProviderAuthMethod.Type;

export const CredentialNeed = Schema.Literals(["required", "optional", "none"]);

export type CredentialNeed = typeof CredentialNeed.Type;

export const ProviderDescriptor = Schema.Struct({
  kind: ProviderKind,
  label: Schema.String,
  piProviderId: Schema.String,
  credential: CredentialNeed,
  envVars: Schema.Array(Schema.String),
  defaultBaseUrl: Schema.OptionFromNullOr(Schema.String),
  servesTitles: Schema.Boolean,
  methods: Schema.Array(ProviderAuthMethod),
});

export type ProviderDescriptor = typeof ProviderDescriptor.Type;

export const ProviderMethods = Schema.Struct({
  providers: Schema.Array(ProviderDescriptor),
});

export type ProviderMethods = typeof ProviderMethods.Type;

export const ConnectProviderRequest = Schema.Struct({
  provider: ProviderKind,
  apiKey: Schema.String.check(Schema.isMaxLength(8192)),
  label: Schema.optionalKey(Title),
  baseUrl: Schema.optionalKey(HttpUrl),
  probe: Schema.optionalKey(Schema.Boolean),
});

export type ConnectProviderRequest = typeof ConnectProviderRequest.Type;

export const RefreshProviderRequest = Schema.Struct({ accountId: AccountId });

export type RefreshProviderRequest = typeof RefreshProviderRequest.Type;

export const ConnectedProviderAnswer = Schema.Struct({
  accountId: AccountId,
  health: Schema.String,
  models: Schema.Array(Schema.String),
  problem: Schema.OptionFromOptionalNullOr(Schema.String, {
    onNoneEncoding: null,
  }),
  message: Schema.OptionFromNullOr(Schema.String),
});

export type ConnectedProviderAnswer = typeof ConnectedProviderAnswer.Type;
