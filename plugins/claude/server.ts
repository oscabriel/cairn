import type { Api, Model } from "@earendil-works/pi-roam/v1";
import {
  constant,
  defineFacet,
  forbidden,
  invalid,
  method,
  obj,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ModelsRefreshedAt } from "@earendil-works/pi-roam/v1/providers";
import {
  DEFAULT_PROMPT_CACHE,
  PromptCache,
} from "@earendil-works/pi-roam/v1/providers";
import {
  callerOf,
  loadProvider,
  OneThing,
  Things,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
  machineAnswer,
  machineAvailable,
} from "@earendil-works/pi-roam/v1/server/environments";
import {
  ModelDefinitions,
  modelDefinition,
  modelInfo,
  ModelRows,
  modelRows,
  setPromptCache,
} from "@earendil-works/pi-roam/v1/server/providers";

import { openAccountReader, UNREAD_ACCOUNT } from "./account.ts";
import { claudeModels, DEFAULT_LONG_CONTEXT } from "./bridge/ClaudeModels.ts";
import {
  CLAUDE_PROVIDER,
  ClaudeAccountState,
  ClaudeProviderKind,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { claudePlugin } from "./plugin.ts";

const listModels = async (): Promise<ReadonlyArray<Model<Api>>> => {
  const anthropic = await loadProvider("anthropic");

  return claudeModels(anthropic?.getModels() ?? [], DEFAULT_LONG_CONTEXT);
};

const PromptCacheValue = claudePlugin.thingValue(
  ClaudeProviderKind,
  "prompt-cache",
  { version: 1, schema: PromptCache, empty: DEFAULT_PROMPT_CACHE }
);

const Catalog = claudePlugin.local("catalog", {
  version: 1,
  params: {},
  members: { rows: ModelRows },
});

const Account = claudePlugin.local("account", {
  version: 1,
  params: {},
  members: { account: ClaudeAccountState, check: method(obj({})) },
});

const refused = (key: "noSignInHere" | "nothingToRefresh") =>
  invalid("args", `cairn.claude: ${key}`, { message: messages.message(key) });

export default defineFacet((host, self) => {
  host.serve(Catalog, (_params, object) => ({
    rows: modelRows(
      object,
      object.follow(async () => {
        const models = await listModels();

        return { value: models.map(modelInfo), detach: () => {} };
      })
    ),
  }));

  host.serve(Account, (_params, object) => {
    const account = object.writable<ClaudeAccountState>(UNREAD_ACCOUNT);

    const reader = object.open(
      async () =>
        openAccountReader((next) => {
          account.set(next);
        }),
      async (opened) => {
        await opened.close();
      }
    );

    return {
      account: object.derive([account], ([value]) => value),
      check: async () => {
        await reader.value.check();

        return null;
      },
    };
  });

  thingServer(host, ClaudeProviderKind, {
    values: [PromptCacheValue],
    making: async ({ workspace, by }, ctx) => {
      const caller = callerOf(by);
      const device = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing
        .value;

      const answer =
        device === ""
          ? undefined
          : await machineAnswer(
              await ctx.get(Things, {}),
              workspace,
              device,
              caller,
              ctx
            );

      if (!machineAvailable(caller, answer)) {
        throw forbidden("cairn.claude: no access to This device", {
          message: messages.message("needsDevice"),
        });
      }
    },
    implement: ({ thing, self: object }) => {
      const promptCache = PromptCacheValue.at(object, thing);
      const machine = object.get(Account, {});

      return {
        info: object.derive([machine.account], ([account]) => ({
          providerType: CLAUDE_PROVIDER,
          providerName: "Claude",
          method: "oauth" as const,
          status:
            account.login === "signedOut" || account.login === "thirdParty"
              ? ("signInAgain" as const)
              : ("signedIn" as const),
          catalog: { kind: "listed" as const },
        })),
        models: object.list("models", object.get(Catalog, {}).rows).value,
        modelsRefreshedAt: constant<ModelsRefreshedAt>({ kind: "none" }),
        promptCache: promptCache.value,
        account: () => machine.account,
        authorize: async () => ({ auth: { apiKey: "not-used" } }),
        signInAgain: async () => {
          throw refused("noSignInHere");
        },
        refreshModels: async () => {
          throw refused("nothingToRefresh");
        },
        setPromptCache: async (change, ctx) =>
          setPromptCache(promptCache, change, ctx),
        checkAccount: async (args, ctx) => machine.check(args, ctx),
      };
    },
  });

  self.contribute(ModelDefinitions, [
    {
      kind: ClaudeProviderKind.name,
      definition: async (_provider, model) => {
        const models = await listModels();
        const found = models.find(({ id }) => id === model);

        return found === undefined ? undefined : modelDefinition(found);
      },
    },
  ]);
});
