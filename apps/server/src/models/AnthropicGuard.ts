import type {
  ApiKeyAuth,
  AssistantMessageEventStream,
  AuthContext,
  Model,
  Provider,
  StreamOptions,
} from "@earendil-works/pi-ai";
import { lazyStream } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { Effect, Option, Predicate } from "effect";

export const ANTHROPIC_PROVIDER = "anthropic";

export const REFUSED_PROVIDERS: ReadonlySet<string> = new Set([
  ANTHROPIC_PROVIDER,
]);

export const isRefusedProvider = (provider: string): boolean =>
  REFUSED_PROVIDERS.has(provider);

export const refusedProviderMessage = (provider: string): string =>
  `The ${provider} provider is refused here: Claude runs only through the claude-bridge provider, never pi-ai's built-in Anthropic login.`;

export const ANTHROPIC_AUTH_ENV: ReadonlyArray<string> = [
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_WORKSPACE_ID",
  "CLAUDE_CODE_OAUTH_TOKEN",
];

const refusedEnv: ReadonlySet<string> = new Set(ANTHROPIC_AUTH_ENV);

export const isOAuthToken = (value: string): boolean =>
  value.includes("sk-ant-oat");

export const isMeteredAnthropicKey = (value: string): boolean =>
  value.startsWith("sk-ant-api") && !isOAuthToken(value);

export const guardedAuthContext = (ctx: AuthContext): AuthContext => ({
  env: async (name) => {
    const value = refusedEnv.has(name)
      ? Option.none<string>()
      : Option.fromNullishOr(await ctx.env(name));

    return Option.getOrUndefined(value);
  },
  fileExists: async (path) => await ctx.fileExists(path),
});

export const stripAnthropicEnvironment = (env: NodeJS.ProcessEnv) =>
  Effect.sync(() => {
    const removed = ANTHROPIC_AUTH_ENV.filter((name) => name in env);

    for (const name of removed) {
      Reflect.deleteProperty(env, name);
    }

    return removed;
  });

export const REFUSED_REQUEST_TEXT =
  "AnthropicGuard refused the request: pi-ai's anthropic provider may not send a Claude subscription token or a Bearer header. Use the claude-bridge provider for Claude.";

const isBearer = (value: string | null): boolean =>
  Predicate.isString(value) && /^\s*bearer\s/iu.test(value);

const mustRefuse = (options: StreamOptions | undefined): boolean => {
  if (options === undefined) {
    return false;
  }

  if (Predicate.isString(options.apiKey) && isOAuthToken(options.apiKey)) {
    return true;
  }

  return Object.entries(options.headers ?? {}).some(
    ([name, value]) => name.toLowerCase() === "authorization" && isBearer(value)
  );
};

const refusedStream = <TApi extends string>(
  model: Model<TApi>
): AssistantMessageEventStream =>
  lazyStream(
    model,
    async () => await Promise.reject(new Error(REFUSED_REQUEST_TEXT))
  );

const guardedApiKey = (base: ApiKeyAuth): ApiKeyAuth => ({
  name: "Anthropic API key (metered sk-ant-api keys only)",
  resolve: async ({ ctx, credential, signal }) => {
    const guarded = guardedAuthContext(ctx);

    const metered =
      credential !== undefined &&
      Predicate.isString(credential.key) &&
      isMeteredAnthropicKey(credential.key);

    return metered
      ? await base.resolve({ ctx: guarded, credential, signal })
      : await base.resolve({ ctx: guarded, signal });
  },
});

export const GUARDED_PROVIDER_KEYS: ReadonlyArray<string> = [
  "id",
  "name",
  "baseUrl",
  "headers",
  "auth",
  "getModels",
  "getAllModels",
  "refreshModels",
  "filterModels",
  "filterAllModels",
  "stream",
  "streamSimple",
];

export const guardedAnthropicProvider = (): Provider<"anthropic-messages"> => {
  const base = anthropicProvider();
  const { apiKey } = base.auth;

  return {
    ...base,
    auth: apiKey === undefined ? {} : { apiKey: guardedApiKey(apiKey) },
    stream: (model, context, options) =>
      mustRefuse(options)
        ? refusedStream(model)
        : base.stream(model, context, options),
    streamSimple: (model, context, options) =>
      mustRefuse(options)
        ? refusedStream(model)
        : base.streamSimple(model, context, options),
  };
};
