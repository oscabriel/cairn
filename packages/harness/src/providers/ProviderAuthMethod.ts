import { ProviderAuthKind, ProviderKind } from "@cairn/domain/Types";
import { Option, Redacted, Schema } from "effect";

import { isMeteredAnthropicKey, isOAuthToken } from "./AnthropicGuard.ts";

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

const apiKeyPrompt = (label: string, placeholder: string): AuthPrompt => ({
  key: "apiKey",
  label,
  kind: "secret",
  optional: false,
  placeholder: Option.some(placeholder),
});

const apiKeyMethod = (
  piProviderId: string,
  label: string,
  placeholder: string
): ProviderAuthMethod => ({
  id: "api-key",
  kind: "api",
  label,
  flow: "paste",
  piProviderId,
  prompts: [apiKeyPrompt(label, placeholder)],
});

const endpointMethod = (
  piProviderId: string,
  placeholder: string
): ProviderAuthMethod => ({
  id: "endpoint",
  kind: "custom",
  label: "OpenAI-compatible endpoint",
  flow: "paste",
  piProviderId,
  prompts: [
    {
      key: "baseUrl",
      label: "Base URL",
      kind: "url",
      optional: false,
      placeholder: Option.some(placeholder),
    },
    {
      key: "apiKey",
      label: "API key",
      kind: "secret",
      optional: true,
      placeholder: Option.none(),
    },
  ],
});

export const PROVIDER_CATALOG: {
  readonly [K in ProviderKind]: ProviderDescriptor;
} = {
  anthropic: {
    kind: "anthropic",
    label: "Anthropic (metered API key)",
    piProviderId: "anthropic",
    credential: "required",
    envVars: [],
    defaultBaseUrl: Option.none(),
    servesTitles: true,
    methods: [
      apiKeyMethod("anthropic", "Anthropic API key", "sk-ant-api03-..."),
    ],
  },
  openai: {
    kind: "openai",
    label: "OpenAI",
    piProviderId: "openai",
    credential: "required",
    envVars: ["OPENAI_API_KEY"],
    defaultBaseUrl: Option.none(),
    servesTitles: true,
    methods: [
      apiKeyMethod("openai", "OpenAI API key", "sk-..."),
      {
        id: "oauth",
        kind: "oauth",
        label: "Sign in with ChatGPT",
        flow: "auto",
        piProviderId: "openai-codex",
        prompts: [],
      },
    ],
  },
  google: {
    kind: "google",
    label: "Google Gemini",
    piProviderId: "google",
    credential: "required",
    envVars: ["GEMINI_API_KEY"],
    defaultBaseUrl: Option.none(),
    servesTitles: true,
    methods: [apiKeyMethod("google", "Gemini API key", "AIza...")],
  },
  openrouter: {
    kind: "openrouter",
    label: "OpenRouter",
    piProviderId: "openrouter",
    credential: "required",
    envVars: ["OPENROUTER_API_KEY"],
    defaultBaseUrl: Option.none(),
    servesTitles: true,
    methods: [apiKeyMethod("openrouter", "OpenRouter API key", "sk-or-v1-...")],
  },
  "opencode-go": {
    kind: "opencode-go",
    label: "OpenCode Go",
    piProviderId: "opencode-go",
    credential: "required",
    envVars: ["OPENCODE_API_KEY"],
    defaultBaseUrl: Option.none(),
    servesTitles: true,
    methods: [apiKeyMethod("opencode-go", "OpenCode Go API key", "sk-...")],
  },
  bedrock: {
    kind: "bedrock",
    label: "Amazon Bedrock",
    piProviderId: "amazon-bedrock",
    credential: "required",
    envVars: ["AWS_BEARER_TOKEN_BEDROCK"],
    defaultBaseUrl: Option.none(),
    servesTitles: true,
    methods: [apiKeyMethod("amazon-bedrock", "Bedrock API key", "ABSK...")],
  },
  "claude-bridge": {
    kind: "claude-bridge",
    label: "Claude (through the bridge)",
    piProviderId: "claude-bridge",
    credential: "none",
    envVars: [],
    defaultBaseUrl: Option.none(),
    servesTitles: false,
    methods: [
      {
        id: "claude-login",
        kind: "custom",
        label: "Log in with the claude CLI on the brain",
        flow: "none",
        piProviderId: "claude-bridge",
        prompts: [],
      },
    ],
  },
  ollama: {
    kind: "ollama",
    label: "Ollama",
    piProviderId: "ollama",
    credential: "optional",
    envVars: [],
    defaultBaseUrl: Option.some("http://127.0.0.1:11434/v1"),
    servesTitles: true,
    methods: [endpointMethod("ollama", "http://127.0.0.1:11434/v1")],
  },
  "openai-compatible": {
    kind: "openai-compatible",
    label: "OpenAI-compatible endpoint",
    piProviderId: "openai-compatible",
    credential: "optional",
    envVars: [],
    defaultBaseUrl: Option.none(),
    servesTitles: true,
    methods: [endpointMethod("openai-compatible", "https://host/v1")],
  },
};

export const PROVIDER_DESCRIPTORS: ReadonlyArray<ProviderDescriptor> =
  Object.values(PROVIDER_CATALOG);

export const descriptorOf = (kind: ProviderKind): ProviderDescriptor =>
  PROVIDER_CATALOG[kind];

export const piProviderIdFor = (
  kind: ProviderKind,
  authKind: ProviderAuthKind
): string =>
  descriptorOf(kind).methods.find((method) => method.kind === authKind)
    ?.piProviderId ?? descriptorOf(kind).piProviderId;

export const CredentialRefusal = Schema.Literals([
  "subscription_token",
  "unmetered_anthropic",
  "anthropic_oauth",
  "empty",
]);

export type CredentialRefusal = typeof CredentialRefusal.Type;

export const refuseApiKey = (
  kind: ProviderKind,
  key: Redacted.Redacted
): Option.Option<CredentialRefusal> => {
  const value = Redacted.value(key);

  if (value.trim().length === 0) {
    return Option.some("empty");
  }

  if (isOAuthToken(value)) {
    return Option.some("subscription_token");
  }

  return kind === "anthropic" && !isMeteredAnthropicKey(value)
    ? Option.some("unmetered_anthropic")
    : Option.none();
};

export const refuseOAuth = (
  kind: ProviderKind,
  accessToken: Redacted.Redacted
): Option.Option<CredentialRefusal> => {
  if (kind === "anthropic") {
    return Option.some("anthropic_oauth");
  }

  return isOAuthToken(Redacted.value(accessToken))
    ? Option.some("subscription_token")
    : Option.none();
};
