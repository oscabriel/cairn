import { CairnApi } from "@cairn/domain/CairnApi";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import { HttpUrl, ProviderKind, Title } from "@cairn/domain/Types";
import { Config, Effect, Option, Redacted, Schema } from "effect";
import { HttpClient } from "effect/http";

import {
  decodeOption,
  hasSwitch,
  optionOf,
  parseArgs,
  positionalAt,
  requirePositional,
  UsageError,
} from "./Args.ts";
import type { ArgSpec, ParsedArgs } from "./Args.ts";
import {
  authorized,
  BrainRequestFailed,
  getJson,
  postJson,
} from "./BrainClient.ts";
import type { BrainTarget } from "./BrainClient.ts";
import { CliOutput } from "./CliOutput.ts";
import { configDirOf } from "./CliPaths.ts";
import { HostsStore, trimUrl } from "./HostsStore.ts";
import { resolveTarget, TARGET_OPTIONS } from "./Targets.ts";

export const DOMAIN_PATH = "/api/domain";

export const DEFAULT_EXECUTOR_CLIENT_ID = "cairn-cli";

export const AUTH_SPEC: ArgSpec = {
  command: "auth",
  options: [
    ...TARGET_OPTIONS,
    "key",
    "key-env",
    "label",
    "base-url",
    "client-id",
    "token",
    "token-env",
    "refresh-token-env",
    "expires-at",
    "connection",
  ],
  switches: ["probe"],
};

export const MethodSummary = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  label: Schema.String,
});

export const ProviderSummary = Schema.Struct({
  kind: Schema.String,
  label: Schema.String,
  methods: Schema.Array(MethodSummary),
});

export const ProviderMethods = Schema.Struct({
  providers: Schema.Array(ProviderSummary),
});

export const Connected = Schema.Struct({
  accountId: Schema.String,
  health: Schema.String,
  models: Schema.Array(Schema.String),
  message: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const WhoAmI = Schema.Struct({
  brainId: Schema.String,
  name: Schema.String,
});

export const ExecutorStatus = Schema.Struct({
  status: Schema.String,
  toolCount: Schema.NullOr(Schema.Finite),
  baseUrl: Schema.optionalKey(Schema.String),
});

const EpochMillis = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThan(0)
);

const isProviderKind = Schema.is(ProviderKind);

const readSecretEnv = Effect.fn("AuthCommands.readSecretEnv")(function* (
  name: string,
  command: string
) {
  return yield* Config.Redacted(name).pipe(
    Effect.mapError(
      () =>
        new UsageError({
          message: `cairn ${command} found no value in ${name}. Export it first, or pass the value another way.`,
          command,
        })
    )
  );
});

const secretOf = Effect.fn("AuthCommands.secretOf")(function* (
  parsed: ParsedArgs,
  valueFlag: string,
  envFlag: string,
  positional: Option.Option<string>
) {
  const direct = Option.orElse(optionOf(parsed, valueFlag), () => positional);
  const fromEnv = optionOf(parsed, envFlag);

  if (Option.isSome(direct) === Option.isSome(fromEnv)) {
    return yield* new UsageError({
      message: `cairn ${parsed.command} needs exactly one of --${valueFlag} <value> or --${envFlag} <ENV_NAME>.`,
      command: parsed.command,
    });
  }

  return Option.isSome(direct)
    ? Redacted.make(direct.value)
    : yield* readSecretEnv(
        Option.getOrElse(fromEnv, () => ""),
        parsed.command
      );
});

const listProviders = Effect.fn("AuthCommands.listProviders")(function* (
  target: BrainTarget
) {
  const output = yield* CliOutput;
  const methods = yield* getJson(
    target,
    "/api/providers/methods",
    "listing provider sign-in methods",
    ProviderMethods
  );

  for (const provider of methods.providers) {
    yield* output.out(
      `${provider.kind}  ${provider.label}  [${provider.methods.map((method) => method.id).join(", ")}]`
    );
  }

  return methods.providers.length;
});

const login = Effect.fn("AuthCommands.login")(function* (
  parsed: ParsedArgs,
  target: BrainTarget
) {
  const output = yield* CliOutput;
  const provider = yield* requirePositional(
    parsed,
    1,
    "a provider kind, such as openai"
  );

  if (!isProviderKind(provider)) {
    return yield* new UsageError({
      message: `cairn auth login does not know the provider ${provider}. Run cairn auth providers for the kinds.`,
      command: "auth login",
    });
  }

  const keyed =
    Option.isSome(optionOf(parsed, "key")) ||
    Option.isSome(optionOf(parsed, "key-env"));
  const key = keyed
    ? yield* secretOf(parsed, "key", "key-env", Option.none())
    : Redacted.make("");
  const label = yield* decodeOption(
    parsed,
    "label",
    Title,
    "a label of 1 to 200 characters"
  );
  const baseUrl = yield* decodeOption(
    parsed,
    "base-url",
    HttpUrl,
    "an http or https URL"
  );
  const connected = yield* postJson(
    target,
    "/api/providers/connect",
    {
      provider,
      apiKey: Redacted.value(key),
      ...Option.match(label, {
        onNone: () => ({}),
        onSome: (value) => ({ label: value }),
      }),
      ...Option.match(baseUrl, {
        onNone: () => ({}),
        onSome: (value) => ({ baseUrl: value }),
      }),
      probe: hasSwitch(parsed, "probe"),
    },
    `connecting ${provider}`,
    Connected
  );

  yield* output.out(
    `connected ${provider} as account ${connected.accountId} (health ${connected.health}, ${String(connected.models.length)} models)`
  );

  if (typeof connected.message === "string") {
    yield* output.out(connected.message);
  }

  return connected;
});

const providerLines = Effect.fn("AuthCommands.providerLines")(function* (
  target: BrainTarget
) {
  const client = yield* HttpClient.HttpClient;
  const withToken = HttpClient.mapRequest(client, (request) =>
    authorized(request, target.token)
  );

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const api = yield* CairnApi.clientHttp(
        `${trimUrl(target.url)}${DOMAIN_PATH}`
      );
      const settings = yield* api.SettingsView.get(BRAIN_KEY);

      return Option.match(Option.fromNullishOr(settings), {
        onNone: () => [],
        onSome: (view) =>
          view.providers.map((line) => {
            const { account } = line;

            if (account._tag !== "Connected") {
              return `provider ${line.accountId}  ${account._tag.toLowerCase()}`;
            }

            const prefix = Option.match(account.keyPrefix, {
              onNone: () => "no key prefix",
              onSome: (value) => `key ${value}…`,
            });

            return `provider ${line.accountId}  ${account.provider}  ${account.label}  connected  ${account.health}  ${prefix}`;
          }),
      });
    })
  ).pipe(
    Effect.provideService(HttpClient.HttpClient, withToken),
    Effect.mapError(
      () =>
        new BrainRequestFailed({
          message:
            "The brain could not show its settings. Check this CLI and the brain run the same Cairn version.",
          operation: "reading the brain's settings",
          reason: "bad_response",
          retryable: true,
        })
    )
  );
});

const status = Effect.fn("AuthCommands.status")(function* (
  target: BrainTarget
) {
  const output = yield* CliOutput;

  yield* getJson(
    target,
    "/api/auth/whoami",
    "checking this device's sign-in",
    WhoAmI
  );

  const lines = yield* providerLines(target);
  const executor = yield* getJson(
    target,
    "/api/executor/status",
    "reading Executor's status",
    ExecutorStatus
  );

  if (lines.length === 0) {
    yield* output.out(
      "no providers connected; run cairn auth login <provider>"
    );
  }

  for (const line of lines) {
    yield* output.out(line);
  }

  return yield* output.out(
    `executor ${executor.status}${executor.toolCount === null ? "" : ` (${String(executor.toolCount)} tools)`}${executor.baseUrl === undefined ? "" : ` at ${executor.baseUrl}`}`
  );
});

const linkExecutor = Effect.fn("AuthCommands.linkExecutor")(function* (
  parsed: ParsedArgs,
  target: BrainTarget
) {
  const output = yield* CliOutput;
  const baseUrl = yield* requirePositional(parsed, 1, "Executor's base URL");
  const token = yield* secretOf(
    parsed,
    "token",
    "token-env",
    positionalAt(parsed, 2)
  );
  const refreshToken = yield* Effect.transposeOption(
    Option.map(optionOf(parsed, "refresh-token-env"), (name) =>
      readSecretEnv(name, parsed.command)
    )
  );
  const expiresAt = yield* decodeOption(
    parsed,
    "expires-at",
    EpochMillis,
    "a time in epoch milliseconds"
  );
  const linked = yield* postJson(
    target,
    "/api/executor/link",
    {
      baseUrl,
      accessToken: Redacted.value(token),
      clientId: Option.getOrElse(
        optionOf(parsed, "client-id"),
        () => DEFAULT_EXECUTOR_CLIENT_ID
      ),
      refreshToken: Option.getOrUndefined(
        Option.map(refreshToken, Redacted.value)
      ),
      expiresAt: Option.getOrUndefined(expiresAt),
      connection: Option.getOrUndefined(optionOf(parsed, "connection")),
    },
    "linking Executor",
    ExecutorStatus
  );

  return yield* output.out(
    `executor ${linked.status}${linked.toolCount === null ? "" : ` (${String(linked.toolCount)} tools)`}`
  );
});

export const runAuth = Effect.fn("AuthCommands.runAuth")(function* (
  argv: ReadonlyArray<string>
) {
  const parsed = yield* parseArgs(argv, AUTH_SPEC);
  const configDir = yield* configDirOf("auth", optionOf(parsed, "config-dir"));
  const action = Option.getOrElse(positionalAt(parsed, 0), () => "status");

  return yield* Effect.gen(function* () {
    const resolved = yield* resolveTarget(parsed);

    switch (action) {
      case "providers": {
        return yield* Effect.asVoid(listProviders(resolved.target));
      }
      case "login": {
        return yield* Effect.asVoid(login(parsed, resolved.target));
      }
      case "status": {
        return yield* status(resolved.target);
      }
      case "executor": {
        return yield* linkExecutor(parsed, resolved.target);
      }
      default: {
        return yield* new UsageError({
          message: `cairn auth has no ${action} action. Use providers, login, status or executor.`,
          command: "auth",
        });
      }
    }
  }).pipe(Effect.provide(HostsStore.layerFile({ configDir })));
});
