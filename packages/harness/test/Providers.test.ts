import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import { AccountId } from "@cairn/domain/Ids";
import { ModelCatalogPort } from "@cairn/domain/Ports";
import { ModelSpec, ProviderKind } from "@cairn/domain/Types";
import type { PlanWindow } from "@cairn/domain/Types";
import type { Provider } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  normalizeContext,
} from "@earendil-works/pi-ai";
import { assert, describe, it } from "@effect/vitest";
import {
  ConfigProvider,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
} from "effect";
import { TestClock } from "effect/testing";

import {
  ANTHROPIC_AUTH_ENV,
  guardedAnthropicProvider,
  guardedAuthContext,
  isMeteredAnthropicKey,
  isOAuthToken,
  mustRefuseRequest,
  REFUSED_REQUEST_TEXT,
  safeBuiltinProviders,
  stripAnthropicEnvironment,
} from "../src/providers/AnthropicGuard.ts";
import {
  HostFallback,
  judgeHostCredential,
} from "../src/providers/HostFallback.ts";
import { ProviderAccounts } from "../src/providers/ProviderAccounts.ts";
import type { ProviderAccountRecord } from "../src/providers/ProviderAccounts.ts";
import {
  descriptorOf,
  piProviderIdFor,
  PROVIDER_DESCRIPTORS,
  refuseApiKey,
  refuseOAuth,
} from "../src/providers/ProviderAuthMethod.ts";
import {
  ExtraProviders,
  parseModelSpec,
  piCredentialOf,
  ProviderRegistry,
  secretOfPiCredential,
} from "../src/providers/ProviderRegistry.ts";
import { CredentialVault } from "../src/vault/CredentialVault.ts";
import type { ProviderSecret } from "../src/vault/CredentialVault.ts";

const FAKE_OAT = "sk-ant-oat01-fake-token-for-the-guard";

const METERED = "sk-ant-api03-metered-key-for-tests";

const GO_KEY = "sk-go-0123456789abcdef";

const apiKey = (key: string): ProviderSecret => ({
  _tag: "ApiKey",
  key: Redacted.make(key),
});

const connected = (
  provider: ConnectedProvider["provider"],
  overrides: Partial<ConnectedProvider> = {}
): ConnectedProvider => ({
  _tag: "Connected",
  provider,
  label: `${provider} account`,
  authKind: "api",
  source: "vault",
  keyPrefix: Option.none(),
  baseUrl: Option.none(),
  health: "ok",
  availableModels: [],
  enabledModels: [],
  usageReading: "unsupported",
  planWindows: [],
  connectedAt: DateTime.makeUnsafe(0),
  probedAt: Option.none(),
  ...overrides,
});

const record = (
  id: string,
  account: ConnectedProvider
): ProviderAccountRecord => ({ accountId: AccountId.make(id), account });

const goFaux = () =>
  fauxProvider({
    provider: "opencode-go",
    models: [
      { id: "gpt-6-luna", reasoning: true },
      { id: "gpt-6-sol", reasoning: true },
    ],
  });

interface RegistrySetup {
  readonly records: ReadonlyArray<ProviderAccountRecord>;
  readonly secrets?: ReadonlyArray<readonly [string, ProviderSecret]>;
  readonly extra?: ReadonlyArray<Provider>;
  readonly host?: Layer.Layer<HostFallback>;
}

const seededVault = (
  secrets: ReadonlyArray<readonly [string, ProviderSecret]>
) =>
  Layer.effect(
    CredentialVault,
    Effect.gen(function* () {
      const vault = yield* CredentialVault;

      for (const [id, secret] of secrets) {
        yield* vault.setProvider(AccountId.make(id), secret);
      }

      return vault;
    })
  ).pipe(Layer.provide(CredentialVault.layerMemory));

const registryLayer = (setup: RegistrySetup) => {
  const registry = ProviderRegistry.layerNoDeps.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ProviderAccounts.layerStatic(setup.records),
        seededVault(setup.secrets ?? []),
        Layer.succeed(ExtraProviders, setup.extra ?? []),
        setup.host ?? Layer.empty
      )
    )
  );

  return Layer.merge(
    registry,
    ProviderRegistry.modelCatalog.pipe(Layer.provide(registry))
  );
};

const openRegistry = (setup: RegistrySetup) =>
  Effect.map(Layer.build(registryLayer(setup)), (context) => ({
    registry: Context.get(context, ProviderRegistry),
    catalog: Context.get(context, ModelCatalogPort),
    vault: Context.get(context, CredentialVault),
  }));

const refusalOf = (registry: ProviderRegistry["Service"], spec: string) =>
  registry.check(spec).pipe(
    Effect.flip,
    Effect.map((refused) => refused.reason)
  );

const goSetup = (
  overrides: Partial<ConnectedProvider> = {},
  secrets: ReadonlyArray<readonly [string, ProviderSecret]> = [
    ["acct_go", apiKey(GO_KEY)],
  ]
): RegistrySetup => ({
  records: [record("acct_go", connected("opencode-go", overrides))],
  secrets,
  extra: [goFaux().provider],
});

const window = (
  exhausted: boolean,
  resetsAt: Option.Option<DateTime.Utc>
): PlanWindow => ({
  id: "weekly",
  label: "Weekly",
  used: Option.some(1),
  resetsAt,
  exhausted,
});

const seedAgentDir = () => {
  const agentDir = mkdtempSync(path.join(tmpdir(), "cairn-host-"));

  writeFileSync(
    path.join(agentDir, "auth.json"),
    JSON.stringify({
      anthropic: {
        type: "oauth",
        access: FAKE_OAT,
        refresh: "fake-refresh",
        expires: 4_102_444_800_000,
      },
      openrouter: { type: "api_key", key: "sk-or-v1-host-key" },
      "openai-codex": {
        type: "oauth",
        access: "host-codex-access",
        refresh: "host-codex-refresh",
        expires: 4_102_444_800_000,
      },
      "opencode-go": { type: "api_key", key: "!security find-password" },
      google: { type: "api_key", key: FAKE_OAT },
      openai: { type: "api_key" },
    }),
    { mode: 0o600 }
  );

  return agentDir;
};

describe("AnthropicGuard (ADR 0002)", () => {
  it("tells subscription tokens from metered keys", () => {
    assert.isTrue(isOAuthToken(FAKE_OAT));
    assert.isFalse(isOAuthToken(METERED));
    assert.isTrue(isMeteredAnthropicKey(METERED));
    assert.isFalse(isMeteredAnthropicKey(FAKE_OAT));
    assert.isFalse(isMeteredAnthropicKey("sk-ant-api03-x-sk-ant-oat01"));
  });

  it("refuses an OAuth api key or a Bearer header and lets a metered key through", () => {
    assert.isTrue(mustRefuseRequest({ apiKey: FAKE_OAT }));
    assert.isTrue(
      mustRefuseRequest({ headers: { Authorization: "Bearer anything" } })
    );
    assert.isTrue(
      mustRefuseRequest({ headers: { authorization: "  bearer anything" } })
    );
    assert.isFalse(mustRefuseRequest({ apiKey: METERED }));
    assert.isFalse(mustRefuseRequest({ headers: { "x-api-key": METERED } }));
    assert.isFalse(mustRefuseRequest(undefined));
  });

  it.effect(
    "ends a stream sent with a subscription token before it leaves",
    () =>
      Effect.gen(function* () {
        const provider = guardedAnthropicProvider();
        const [model] = provider.getModels();

        assert.isDefined(model, "pi-ai ships no Anthropic model");

        const context = normalizeContext({
          messages: [{ role: "user", content: "hello", timestamp: 0 }],
        });

        for (const options of [
          { apiKey: FAKE_OAT },
          { apiKey: METERED, headers: { Authorization: "Bearer x" } },
        ]) {
          const message = yield* Effect.promise(
            async () =>
              await provider.streamSimple(model, context, options).result()
          );

          assert.strictEqual(message.stopReason, "error");
          assert.include(message.errorMessage ?? "", REFUSED_REQUEST_TEXT);
        }
      })
  );

  it.effect(
    "resolves a metered key and never an OAuth login or Anthropic env",
    () =>
      Effect.gen(function* () {
        const provider = guardedAnthropicProvider();
        const resolveKey = provider.auth.apiKey;

        assert.isUndefined(provider.auth.oauth);

        assert.isDefined(
          resolveKey,
          "the guarded provider lost its api key auth"
        );

        const env = guardedAuthContext({
          env: async (name) =>
            await Promise.resolve(
              ANTHROPIC_AUTH_ENV.includes(name) ? FAKE_OAT : undefined
            ),
          fileExists: async () => await Promise.resolve(false),
        });

        const signal = yield* Effect.abortSignal;

        const metered = yield* Effect.promise(
          async () =>
            await resolveKey.resolve({
              ctx: env,
              credential: { type: "api_key", key: METERED },
              signal,
            })
        );

        assert.strictEqual(metered?.auth.apiKey, METERED);

        const subscription = yield* Effect.promise(
          async () =>
            await resolveKey.resolve({
              ctx: env,
              credential: { type: "api_key", key: FAKE_OAT },
              signal,
            })
        );

        assert.isUndefined(subscription);
        assert.isUndefined(
          yield* Effect.promise(async () => await env.env("ANTHROPIC_API_KEY"))
        );
      })
  );

  it("swaps the built-in Anthropic provider for the guarded one", () => {
    const anthropic = safeBuiltinProviders().filter(
      (provider) => provider.id === "anthropic"
    );

    assert.strictEqual(anthropic.length, 1);
    assert.isUndefined(anthropic[0]?.auth.oauth);
  });

  it.effect("strips every Anthropic auth variable from an environment", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = {
        ANTHROPIC_API_KEY: FAKE_OAT,
        CLAUDE_CODE_OAUTH_TOKEN: FAKE_OAT,
        PATH: "/usr/bin",
      };

      const removed = yield* stripAnthropicEnvironment(env);

      assert.deepStrictEqual(removed.toSorted(), [
        "ANTHROPIC_API_KEY",
        "CLAUDE_CODE_OAUTH_TOKEN",
      ]);
      assert.deepStrictEqual(env, { PATH: "/usr/bin" });
    })
  );
});

describe("provider auth methods", () => {
  it("describes every provider kind once", () => {
    assert.deepStrictEqual(
      PROVIDER_DESCRIPTORS.map((descriptor) => descriptor.kind).toSorted(),
      [...ProviderKind.literals].toSorted()
    );
  });

  it("offers Anthropic as a metered API key only", () => {
    const anthropic = descriptorOf("anthropic");

    assert.deepStrictEqual(
      anthropic.methods.map((method) => method.kind),
      ["api"]
    );
    assert.deepStrictEqual(anthropic.envVars, []);
  });

  it("declares OpenAI's API key and its OAuth sign-in", () => {
    assert.deepStrictEqual(
      descriptorOf("openai").methods.map((method) => method.kind),
      ["api", "oauth"]
    );
    assert.strictEqual(piProviderIdFor("openai", "oauth"), "openai-codex");
    assert.strictEqual(piProviderIdFor("openai", "api"), "openai");
  });

  it("keeps the bridge credential-free and out of title duty", () => {
    const bridge = descriptorOf("claude-bridge");

    assert.strictEqual(bridge.credential, "none");
    assert.isFalse(bridge.servesTitles);
    assert.isTrue(
      PROVIDER_DESCRIPTORS.filter((d) => d.kind !== "claude-bridge").every(
        (d) => d.servesTitles
      )
    );
  });

  it("asks a base URL and an optional key of endpoint providers", () => {
    for (const kind of ["ollama", "openai-compatible"] as const) {
      const [method] = descriptorOf(kind).methods;

      assert.strictEqual(method?.kind, "custom");
      assert.deepStrictEqual(
        method?.prompts.map((prompt) => [prompt.key, prompt.optional]),
        [
          ["baseUrl", false],
          ["apiKey", true],
        ]
      );
    }
  });

  it("refuses subscription tokens and unmetered Anthropic keys", () => {
    assert.deepStrictEqual(
      refuseApiKey("anthropic", Redacted.make(FAKE_OAT)),
      Option.some("subscription_token")
    );
    assert.deepStrictEqual(
      refuseApiKey("anthropic", Redacted.make("sk-other-key")),
      Option.some("unmetered_anthropic")
    );
    assert.deepStrictEqual(
      refuseApiKey("anthropic", Redacted.make(METERED)),
      Option.none()
    );
    assert.deepStrictEqual(
      refuseApiKey("openrouter", Redacted.make(FAKE_OAT)),
      Option.some("subscription_token")
    );
    assert.deepStrictEqual(
      refuseOAuth("anthropic", Redacted.make("any-access")),
      Option.some("anthropic_oauth")
    );
    assert.deepStrictEqual(
      refuseOAuth("openai", Redacted.make("access")),
      Option.none()
    );
  });
});

describe("model specs", () => {
  it.effect("parses provider, model id and thinking level", () =>
    Effect.gen(function* () {
      const parsed = yield* parseModelSpec("opencode-go/gpt-6-luna:high");

      assert.strictEqual(parsed.provider, "opencode-go");
      assert.strictEqual(parsed.modelId, "gpt-6-luna");
      assert.deepStrictEqual(parsed.level, Option.some("high"));

      const tagged = yield* parseModelSpec("ollama/qwen3:8b");

      assert.strictEqual(tagged.modelId, "qwen3:8b");
      assert.deepStrictEqual(tagged.level, Option.none());
    })
  );

  it.effect("refuses role names, malformed specs and unknown providers", () =>
    Effect.gen(function* () {
      for (const [input, reason] of [
        ["@worker", "role_alias"],
        ["gpt-6-luna", "malformed"],
        ["opencode-go/", "malformed"],
        ["nope/model", "unknown_provider"],
      ] as const) {
        const refused = yield* Effect.flip(parseModelSpec(input));

        assert.strictEqual(refused.reason, reason, input);
        assert.include(refused.message, "No other model was chosen");
      }
    })
  );
});

describe("ProviderRegistry and ModelCatalogPort", () => {
  it.effect("runs a catalogued model with a vaulted key", () =>
    Effect.gen(function* () {
      const { catalog, registry } = yield* openRegistry(goSetup());

      assert.deepStrictEqual(
        yield* catalog.check(ModelSpec.make("opencode-go/gpt-6-luna:high")),
        { _tag: "Runnable" }
      );

      const resolved = yield* registry.resolve("opencode-go/gpt-6-luna:high");

      assert.strictEqual(resolved.model.id, "gpt-6-luna");
      assert.strictEqual(resolved.accountId, AccountId.make("acct_go"));
      assert.deepStrictEqual(resolved.parsed.level, Option.some("high"));
    }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses a model outside the catalog and never substitutes one",
    () =>
      Effect.gen(function* () {
        const { catalog, registry } = yield* openRegistry(goSetup());

        assert.strictEqual(
          yield* refusalOf(registry, "opencode-go/gpt-9-missing"),
          "not_in_catalog"
        );
        assert.deepStrictEqual(
          yield* catalog.check(ModelSpec.make("opencode-go/gpt-9-missing")),
          { _tag: "Unavailable", reason: "not_in_catalog" }
        );

        const sol = yield* registry.resolve("opencode-go/gpt-6-sol");

        assert.strictEqual(sol.model.id, "gpt-6-sol");
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses role names and unknown providers through the registry",
    () =>
      Effect.gen(function* () {
        const { catalog, registry } = yield* openRegistry(goSetup());

        assert.strictEqual(yield* refusalOf(registry, "@worker"), "role_alias");
        assert.strictEqual(
          yield* refusalOf(registry, "mystery/model"),
          "unknown_provider"
        );
        assert.strictEqual(
          yield* refusalOf(registry, "openai/gpt-6"),
          "no_account"
        );
        assert.deepStrictEqual(
          yield* catalog.check(ModelSpec.make("openai/gpt-6")),
          { _tag: "Unavailable", reason: "not_in_catalog" }
        );
      }).pipe(Effect.scoped)
  );

  it.effect("refuses an account with no credential", () =>
    Effect.gen(function* () {
      const { catalog, registry } = yield* openRegistry(goSetup({}, []));

      assert.strictEqual(
        yield* refusalOf(registry, "opencode-go/gpt-6-luna"),
        "no_credential"
      );
      assert.deepStrictEqual(
        yield* catalog.check(ModelSpec.make("opencode-go/gpt-6-luna")),
        { _tag: "Unavailable", reason: "no_credential" }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("refuses an unhealthy provider", () =>
    Effect.gen(function* () {
      const { catalog } = yield* openRegistry(goSetup({ health: "failing" }));

      assert.deepStrictEqual(
        yield* catalog.check(ModelSpec.make("opencode-go/gpt-6-luna")),
        { _tag: "Unavailable", reason: "unhealthy" }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("refuses a spent plan window until it resets", () =>
    Effect.gen(function* () {
      const resetsAt = DateTime.makeUnsafe(60_000);
      const { catalog } = yield* openRegistry(
        goSetup({ planWindows: [window(true, Option.some(resetsAt))] })
      );
      const spec = ModelSpec.make("opencode-go/gpt-6-luna");

      assert.deepStrictEqual(yield* catalog.check(spec), {
        _tag: "Unavailable",
        reason: "plan_window_closed",
      });

      yield* TestClock.adjust("2 minutes");

      assert.deepStrictEqual(yield* catalog.check(spec), { _tag: "Runnable" });
    }).pipe(Effect.scoped)
  );

  it.effect(
    "runs every model in its provider's list, whichever models its account names",
    () =>
      Effect.gen(function* () {
        const { registry } = yield* openRegistry(
          goSetup({ enabledModels: [ModelSpec.make("opencode-go/gpt-6-sol")] })
        );

        const luna = yield* registry.resolve("opencode-go/gpt-6-luna");
        const sol = yield* registry.resolve("opencode-go/gpt-6-sol:low");

        assert.deepStrictEqual(
          [luna.model.id, sol.model.id],
          ["gpt-6-luna", "gpt-6-sol"]
        );
      }).pipe(Effect.scoped)
  );

  it.effect("refuses a subscription token stored for Anthropic", () =>
    Effect.gen(function* () {
      const [model] = guardedAnthropicProvider().getModels();

      assert.isDefined(model, "pi-ai ships no Anthropic model");

      const { catalog, registry } = yield* openRegistry({
        records: [record("acct_ant", connected("anthropic"))],
        secrets: [["acct_ant", apiKey(FAKE_OAT)]],
      });

      assert.strictEqual(
        yield* refusalOf(registry, `anthropic/${model.id}`),
        "refused_credential"
      );
      assert.deepStrictEqual(
        yield* catalog.check(ModelSpec.make(`anthropic/${model.id}`)),
        { _tag: "Unavailable", reason: "no_credential" }
      );

      const metered = yield* openRegistry({
        records: [record("acct_ant", connected("anthropic"))],
        secrets: [["acct_ant", apiKey(METERED)]],
      });

      assert.deepStrictEqual(
        yield* metered.catalog.check(ModelSpec.make(`anthropic/${model.id}`)),
        { _tag: "Runnable" }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("falls through to a second account of the same provider", () =>
    Effect.gen(function* () {
      const { registry } = yield* openRegistry({
        records: [
          record("acct_empty", connected("opencode-go")),
          record("acct_keyed", connected("opencode-go")),
        ],
        secrets: [["acct_keyed", apiKey(GO_KEY)]],
        extra: [goFaux().provider],
      });

      const resolved = yield* registry.resolve("opencode-go/gpt-6-luna");

      assert.strictEqual(resolved.accountId, AccountId.make("acct_keyed"));
    }).pipe(Effect.scoped)
  );

  it.effect("reads an env credential through Config", () =>
    Effect.gen(function* () {
      const { registry } = yield* openRegistry({
        records: [
          record("acct_env", connected("opencode-go", { source: "env" })),
        ],
        extra: [goFaux().provider],
      });

      assert.strictEqual(
        yield* refusalOf(registry, "opencode-go/gpt-6-luna"),
        "no_credential"
      );

      const resolved = yield* registry
        .resolve("opencode-go/gpt-6-luna")
        .pipe(
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromEnvRecord({ OPENCODE_API_KEY: GO_KEY })
          )
        );

      assert.strictEqual(resolved.source, "env");
    }).pipe(Effect.scoped)
  );

  it.effect(
    "serves an injected faux provider end to end with the stored key",
    () =>
      Effect.gen(function* () {
        const faux = goFaux();
        let seenKey = "none";

        faux.setResponses([
          (_context, options) => {
            seenKey = options?.apiKey ?? "none";

            return fauxAssistantMessage("hello from faux");
          },
        ]);

        const { registry } = yield* openRegistry({
          ...goSetup(),
          extra: [
            {
              ...faux.provider,
              auth: {
                apiKey: {
                  name: "Keyed faux",
                  resolve: async ({ credential }) =>
                    await Promise.resolve(
                      credential?.key === undefined
                        ? undefined
                        : { auth: { apiKey: credential.key } }
                    ),
                },
              },
            },
          ],
        });

        const resolved = yield* registry.resolve("opencode-go/gpt-6-luna");

        const message = yield* Effect.promise(
          async () =>
            await resolved.models.completeSimple(resolved.model, {
              messages: [{ role: "user", content: "hi", timestamp: 0 }],
            })
        );

        assert.deepStrictEqual(message.content, [
          { type: "text", text: "hello from faux" },
        ]);
        assert.strictEqual(faux.state.callCount, 1);
        assert.strictEqual(seenKey, GO_KEY);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "lists every model of a usable provider whichever models its account names, and none of an unusable one",
    () =>
      Effect.gen(function* () {
        const named = {
          enabledModels: [ModelSpec.make("opencode-go/gpt-6-luna")],
        };
        const usable = yield* openRegistry({
          records: [record("acct_go", connected("opencode-go", named))],
          secrets: [["acct_go", apiKey(GO_KEY)]],
          extra: [goFaux().provider],
        });
        const failing = yield* openRegistry({
          records: [
            record(
              "acct_go",
              connected("opencode-go", { ...named, health: "failing" })
            ),
          ],
          secrets: [["acct_go", apiKey(GO_KEY)]],
          extra: [goFaux().provider],
        });

        assert.deepStrictEqual(
          [yield* usable.registry.runnable, yield* failing.registry.runnable],
          [
            [
              ModelSpec.make("opencode-go/gpt-6-luna"),
              ModelSpec.make("opencode-go/gpt-6-sol"),
            ],
            [],
          ]
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "runs the models an endpoint listed and the ones added by id, at its address",
    () =>
      Effect.gen(function* () {
        const { registry } = yield* openRegistry({
          records: [
            record(
              "acct_shed",
              connected("openai-compatible", {
                authKind: "custom",
                source: "custom",
                baseUrl: Option.some("http://127.0.0.1:8080/v1"),
                availableModels: [
                  ModelSpec.make("openai-compatible/shed-small"),
                  ModelSpec.make("openai-compatible/shed-large"),
                ],
                enabledModels: [
                  ModelSpec.make("openai-compatible/shed-small"),
                  ModelSpec.make("openai-compatible/team/shed-tuned:8b"),
                ],
              })
            ),
          ],
        });

        const resolved = yield* registry.resolve(
          "openai-compatible/team/shed-tuned:8b"
        );

        assert.strictEqual(resolved.model.id, "team/shed-tuned:8b");
        assert.strictEqual(resolved.model.baseUrl, "http://127.0.0.1:8080/v1");
        assert.deepStrictEqual(yield* registry.runnable, [
          ModelSpec.make("openai-compatible/shed-small"),
          ModelSpec.make("openai-compatible/shed-large"),
          ModelSpec.make("openai-compatible/team/shed-tuned:8b"),
        ]);
      }).pipe(Effect.scoped)
  );

  it.effect("has no model to run on an endpoint that listed none", () =>
    Effect.gen(function* () {
      const { registry } = yield* openRegistry({
        records: [
          record(
            "acct_shed",
            connected("openai-compatible", {
              authKind: "custom",
              source: "custom",
              baseUrl: Option.some("http://127.0.0.1:8080/v1"),
              health: "unknown",
            })
          ),
        ],
      });

      assert.deepStrictEqual(yield* registry.runnable, []);
      assert.strictEqual(
        yield* refusalOf(registry, "openai-compatible/shed-small"),
        "not_in_catalog"
      );
    }).pipe(Effect.scoped)
  );

  it("converts vault secrets to pi credentials and back", () => {
    const oauth: ProviderSecret = {
      _tag: "OAuth",
      accessToken: Redacted.make("access"),
      refreshToken: Redacted.make("refresh"),
      expiresAt: DateTime.makeUnsafe(5000),
    };

    assert.deepStrictEqual(piCredentialOf(oauth), {
      type: "oauth",
      access: "access",
      refresh: "refresh",
      expires: 5000,
    });

    const back = secretOfPiCredential(piCredentialOf(oauth));

    assert.isTrue(
      Option.isSome(back) &&
        back.value._tag === "OAuth" &&
        Redacted.value(back.value.refreshToken) === "refresh"
    );
    assert.deepStrictEqual(
      secretOfPiCredential({ type: "api_key" }),
      Option.none()
    );
  });
});

interface RefreshCounter {
  refreshes: number;
}

const REFRESHED_ACCESS = "codex-access-refreshed";

const STALE_ACCESS = "codex-access-stale";

const FAR_FUTURE = 4_102_444_800_000;

const settle = async (): Promise<void> => {
  await delay(20);
};

const oauthAuth = (counter: RefreshCounter): Provider["auth"] => ({
  oauth: {
    name: "Faux Codex",
    login: async () => await Promise.reject(new Error("no login in tests")),
    refresh: async (credential) => {
      counter.refreshes += 1;
      await settle();

      return {
        ...credential,
        access: REFRESHED_ACCESS,
        refresh: "codex-refresh-rotated",
        expires: FAR_FUTURE,
      };
    },
    toAuth: async (credential) =>
      await Promise.resolve({ apiKey: credential.access }),
  },
});

const codexFaux = (auth: Provider["auth"]) => {
  const faux = fauxProvider({
    provider: "openai-codex",
    models: [{ id: "gpt-6-codex" }],
  });

  return { ...faux, provider: { ...faux.provider, auth } };
};

const expiredCodex: ProviderSecret = {
  _tag: "OAuth",
  accessToken: Redacted.make(STALE_ACCESS),
  refreshToken: Redacted.make("codex-refresh-original"),
  expiresAt: DateTime.makeUnsafe(0),
};

const codexSetup = (counter: RefreshCounter): RegistrySetup => ({
  records: [record("acct_codex", connected("openai", { authKind: "oauth" }))],
  secrets: [["acct_codex", expiredCodex]],
  extra: [codexFaux(oauthAuth(counter)).provider],
});

const accessOf = (secret: Option.Option<ProviderSecret>): string =>
  Option.match(secret, {
    onNone: () => "none",
    onSome: (found) =>
      found._tag === "OAuth"
        ? Redacted.value(found.accessToken)
        : Redacted.value(found.key),
  });

const authKeyOf = (
  resolved: Effect.Success<ReturnType<ProviderRegistry["Service"]["resolve"]>>
) =>
  Effect.promise(
    async () => await resolved.models.getAuth(resolved.model)
  ).pipe(Effect.map((auth) => auth?.auth.apiKey ?? "none"));

describe("OAuth write-back", () => {
  it.effect(
    "persists a refreshed token to the vault and a later resolve sees it",
    () =>
      Effect.gen(function* () {
        const counter: RefreshCounter = { refreshes: 0 };
        const { registry, vault } = yield* openRegistry(codexSetup(counter));
        const first = yield* registry.resolve("openai/gpt-6-codex");

        assert.strictEqual(yield* authKeyOf(first), REFRESHED_ACCESS);
        assert.strictEqual(
          accessOf(yield* vault.provider(AccountId.make("acct_codex"))),
          REFRESHED_ACCESS
        );

        const second = yield* registry.resolve("openai/gpt-6-codex");

        assert.strictEqual(yield* authKeyOf(second), REFRESHED_ACCESS);
        assert.strictEqual(yield* authKeyOf(first), REFRESHED_ACCESS);
        assert.strictEqual(counter.refreshes, 1);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "keeps the stored credential when a racing refresh returns undefined",
    () =>
      Effect.gen(function* () {
        const counter: RefreshCounter = { refreshes: 0 };
        const { registry, vault } = yield* openRegistry(codexSetup(counter));
        const one = yield* registry.resolve("openai/gpt-6-codex");
        const two = yield* registry.resolve("openai/gpt-6-codex");

        const keys = yield* Effect.all([authKeyOf(one), authKeyOf(two)], {
          concurrency: "unbounded",
        });

        assert.deepStrictEqual(keys, [REFRESHED_ACCESS, REFRESHED_ACCESS]);
        assert.strictEqual(counter.refreshes, 1);

        const stored = yield* vault.provider(AccountId.make("acct_codex"));

        assert.isTrue(Option.isSome(stored) && stored.value._tag === "OAuth");
        assert.strictEqual(accessOf(stored), REFRESHED_ACCESS);

        const later = yield* registry.resolve("openai/gpt-6-codex");

        assert.strictEqual(yield* authKeyOf(later), REFRESHED_ACCESS);
        assert.strictEqual(counter.refreshes, 1);
      }).pipe(Effect.scoped)
  );

  it.effect("leaves the vault unchanged when modify returns undefined", () =>
    Effect.gen(function* () {
      const { vault } = yield* openRegistry(goSetup());
      const id = AccountId.make("acct_go");

      const kept = yield* vault.modifyProvider(id, () => Effect.succeedNone);

      assert.strictEqual(accessOf(kept), GO_KEY);
      assert.strictEqual(accessOf(yield* vault.provider(id)), GO_KEY);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "never lets an extra provider shadow the guarded Anthropic one",
    () =>
      Effect.gen(function* () {
        const [model] = guardedAnthropicProvider().getModels();

        assert.isDefined(model, "pi-ai ships no Anthropic model");

        const shadow = fauxProvider({
          provider: "anthropic",
          models: [{ id: model.id }],
        });

        const { registry } = yield* openRegistry({
          records: [record("acct_ant", connected("anthropic"))],
          secrets: [["acct_ant", apiKey(METERED)]],
          extra: [shadow.provider],
        });

        const resolved = yield* registry.resolve(`anthropic/${model.id}`);

        assert.notStrictEqual(resolved.provider, shadow.provider);
        assert.isUndefined(resolved.provider.auth.oauth);
      }).pipe(Effect.scoped)
  );
});

describe("host fallback", () => {
  it.effect(
    "reads usable keys, refuses the rest and never writes the agent dir",
    () =>
      Effect.gen(function* () {
        const agentDir = seedAgentDir();
        const before = readFileSync(path.join(agentDir, "auth.json"), "utf-8");
        const host = yield* HostFallback;

        const entries = yield* host.entries([
          "anthropic",
          "openrouter",
          "openai-codex",
          "opencode-go",
          "google",
          "openai",
          "mistral",
        ]);

        assert.deepStrictEqual(
          entries.map((entry) => [
            entry.providerId,
            Option.getOrElse(entry.refusal, () => "ok"),
          ]),
          [
            ["anthropic", "anthropic_oauth"],
            ["openrouter", "ok"],
            ["openai-codex", "host_oauth"],
            ["opencode-go", "not_literal"],
            ["google", "subscription_token"],
            ["openai", "malformed"],
          ]
        );

        const openrouter = yield* host.credential("openrouter");

        assert.isTrue(
          Option.isSome(openrouter) &&
            openrouter.value._tag === "ApiKey" &&
            Redacted.value(openrouter.value.key) === "sk-or-v1-host-key"
        );
        assert.isTrue(Option.isNone(yield* host.credential("anthropic")));
        assert.isTrue(Option.isNone(yield* host.credential("openai-codex")));
        assert.isTrue(Option.isNone(yield* host.credential("opencode-go")));

        assert.strictEqual(
          readFileSync(path.join(agentDir, "auth.json"), "utf-8"),
          before
        );
        assert.deepStrictEqual(readdirSync(agentDir), ["auth.json"]);
      }).pipe(
        Effect.provide(
          Layer.suspend(() => HostFallback.layer({ agentDir: seedAgentDir() }))
        )
      )
  );

  it("refuses an unmetered Anthropic key from the host", () => {
    const judged = judgeHostCredential("anthropic", {
      type: "api_key",
      key: "sk-not-anthropic",
    });

    assert.deepStrictEqual(
      judged.entry.refusal,
      Option.some("anthropic_unmetered")
    );
  });

  it("refuses every OAuth credential from the host so Cairn never rotates it", () => {
    const judged = judgeHostCredential("openai-codex", {
      type: "oauth",
      access: "host-access",
      refresh: "host-refresh",
      expires: 4_102_444_800_000,
    });

    assert.deepStrictEqual(judged.entry.refusal, Option.some("host_oauth"));
    assert.isTrue(Option.isNone(judged.secret));

    const key = judgeHostCredential("openrouter", {
      type: "api_key",
      key: "sk-or-v1-host-key",
    });

    assert.deepStrictEqual(key.entry.refusal, Option.none());
    assert.isTrue(Option.isSome(key.secret));
  });

  it.effect("refuses a pi-host OAuth account through the registry", () =>
    Effect.gen(function* () {
      const agentDir = seedAgentDir();
      const { registry } = yield* openRegistry({
        records: [
          record(
            "acct_codex",
            connected("openai", { source: "pi-host", authKind: "oauth" })
          ),
        ],
        extra: [codexFaux(oauthAuth({ refreshes: 0 })).provider],
        host: HostFallback.layer({ agentDir }),
      });

      assert.strictEqual(
        yield* refusalOf(registry, "openai/gpt-6-codex"),
        "no_credential"
      );
    }).pipe(Effect.scoped)
  );

  it.effect("feeds a pi-host account through the registry", () =>
    Effect.gen(function* () {
      const agentDir = seedAgentDir();
      const faux = fauxProvider({
        provider: "openrouter",
        models: [{ id: "faux-router" }],
      });

      const { registry } = yield* openRegistry({
        records: [
          record("acct_host", connected("openrouter", { source: "pi-host" })),
        ],
        extra: [faux.provider],
        host: HostFallback.layer({ agentDir }),
      });

      const resolved = yield* registry.resolve("openrouter/faux-router");

      assert.strictEqual(resolved.source, "pi-host");

      const without = yield* openRegistry({
        records: [
          record("acct_host", connected("openrouter", { source: "pi-host" })),
        ],
        extra: [faux.provider],
      });

      assert.strictEqual(
        yield* refusalOf(without.registry, "openrouter/faux-router"),
        "no_credential"
      );
    }).pipe(Effect.scoped)
  );
});
