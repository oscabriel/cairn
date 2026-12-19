import { mkdirSync } from "node:fs";
import path from "node:path";

import { AddProject, Project } from "@cairn/domain/aggregates/Project";
import {
  ConnectProvider,
  DisconnectProvider,
  ProviderAccount,
  RecordPlanWindow,
  RecordProbe,
} from "@cairn/domain/aggregates/ProviderAccount";
import { RequestLaunch, Thread } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { AccountId, BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  BriefText,
  DisplayText,
  HttpUrl,
  ModelSpec,
  NO_LIMIT_BUDGET,
  Title,
} from "@cairn/domain/Types";
import type { ProviderKind } from "@cairn/domain/Types";
import { SettingsView } from "@cairn/domain/views/SettingsView";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { SubagentOperations } from "@cairn/harness/tools/SubagentTools";
import type { SpawnSubagentRequest } from "@cairn/harness/tools/SubagentTools";
import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
} from "effect";

import { BrainServer, brainServer } from "../src/BrainServer.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { SubagentOperationsLive } from "../src/rim/SubagentOperationsLive.ts";
import { eventually, FAUX_MODEL } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const LISTING_LIMIT = testLimit(60_000);

const PROJECT = ProjectId.make("p-models");

const PARENT = ThreadId.make("t-models-parent");

const STUB = ModelSpec.make("openai-compatible/stub-1");

const boot = Effect.fnUntraced(function* () {
  const dir = yield* tempDir("cairn-subagent-models-");
  const faux = fauxProvider({});
  const models = createModels();

  models.setProvider(faux.provider);

  const context = yield* Layer.build(
    brainServer({
      config: Option.some(testConfigInput(path.join(dir, "brain"))),
      domainStore: "memory",
      harnessStore: "memory",
      harnessModels: Option.some(HarnessModels.layerStatic(models)),
      bridge: false,
      agentDir: Option.none(),
    })
  );
  const ops = yield* Layer.build(
    SubagentOperationsLive.pipe(Layer.provide(Layer.succeedContext(context)))
  ).pipe(Effect.map(Context.get(SubagentOperations)));

  return {
    dir,
    access: Context.get(context, DomainAccess),
    pi: Context.get(context, PiHarness),
    vault: Context.get(context, BrainServer).vault,
    ops,
  };
});

type World = Effect.Success<ReturnType<typeof boot>>;

interface Account {
  readonly accountId: string;
  readonly provider: ProviderKind;
  readonly label: string;
  readonly health: "ok" | "failing";
  readonly models: ReadonlyArray<string>;
  readonly baseUrl?: string;
}

const connect = (world: World, account: Account) =>
  world.access.run(
    Effect.gen(function* () {
      const accounts = yield* ProviderAccount;
      const accountId = AccountId.make(account.accountId);

      yield* accounts.send(
        new ConnectProvider({
          accountId,
          provider: account.provider,
          label: Title.make(account.label),
          authKind: "api",
          source: "vault",
          keyPrefix: Option.none(),
          baseUrl: Option.map(Option.fromUndefinedOr(account.baseUrl), (url) =>
            HttpUrl.make(url)
          ),
        })
      );
      yield* accounts.send(
        new RecordProbe({
          accountId,
          health: account.health,
          availableModels: account.models.map((spec) => ModelSpec.make(spec)),
        })
      );
    })
  );

const providerCount = (world: World, count: number) =>
  eventually(
    `the settings view to hold ${String(count)} providers`,
    world.access.run(
      Effect.gen(function* () {
        const view = yield* SettingsView;

        return yield* view.get(BRAIN_KEY);
      })
    ),
    (settings) =>
      Option.exists(settings, (found) => found.providers.length === count)
  );

const DESK: Account = {
  accountId: "acct-desk",
  provider: "openai-compatible",
  label: "Desk box",
  health: "ok",
  models: [STUB],
  baseUrl: "http://127.0.0.1:9/v1",
};

describe("SubagentOperationsLive.listModels", () => {
  it.live(
    "names the providers that cannot run a subagent now, with why, and lists none of their models",
    () =>
      Effect.gen(function* () {
        const world = yield* boot();
        const resetsAt = DateTime.add(yield* DateTime.now, { hours: 2 });

        yield* connect(world, DESK);
        yield* connect(world, {
          accountId: "acct-box",
          provider: "ollama",
          label: "Garage box",
          health: "failing",
          models: ["ollama/qwen3"],
        });
        yield* connect(world, {
          accountId: "acct-go",
          provider: "opencode-go",
          label: "Go plan",
          health: "ok",
          models: ["opencode-go/gpt-6-luna"],
        });
        yield* connect(world, {
          accountId: "acct-keyless",
          provider: "anthropic",
          label: "Keyless",
          health: "ok",
          models: ["anthropic/claude-haiku-4-5"],
        });
        yield* connect(world, {
          accountId: "acct-router",
          provider: "openrouter",
          label: "Router",
          health: "ok",
          models: ["openrouter/some-model"],
        });
        yield* world.access.run(
          Effect.gen(function* () {
            const accounts = yield* ProviderAccount;

            yield* accounts.send(
              new RecordPlanWindow({
                accountId: AccountId.make("acct-go"),
                usageReading: "read",
                planWindows: [
                  {
                    id: "weekly",
                    label: DisplayText.make("Weekly"),
                    used: Option.some(1),
                    resetsAt: Option.some(resetsAt),
                    exhausted: true,
                  },
                ],
              })
            );
            yield* accounts
              .send(
                new DisconnectProvider({
                  accountId: AccountId.make("acct-router"),
                })
              )
              .pipe(asSystem("test"));
          })
        );
        yield* providerCount(world, 5);

        const listing = yield* world.ops.listModels(PARENT);

        expect({
          specs: listing.models.map((choice) => choice.spec),
          levels: listing.models.map((choice) => choice.thinkingLevels),
          unavailable: listing.unavailable,
        }).toStrictEqual({
          specs: [STUB],
          levels: [["off", "minimal", "low", "medium", "high", "xhigh", "max"]],
          unavailable: [
            {
              provider: "ollama",
              label: "Garage box",
              reason: "failing",
              resetsAt: Option.none(),
            },
            {
              provider: "opencode-go",
              label: "Go plan",
              reason: "limited",
              resetsAt: Option.some(resetsAt),
            },
            {
              provider: "anthropic",
              label: "Keyless",
              reason: "no_credential",
              resetsAt: Option.none(),
            },
            {
              provider: "openrouter",
              label: "Router",
              reason: "not_connected",
              resetsAt: Option.none(),
            },
          ],
        });
      }).pipe(Effect.scoped),
    LISTING_LIMIT
  );
});

const launchParent = (world: World) =>
  Effect.gen(function* () {
    const root = path.join(world.dir, "plain-folder");

    mkdirSync(root, { recursive: true });

    yield* world.access.run(
      Effect.gen(function* () {
        const projects = yield* Project;
        const threads = yield* Thread;

        yield* projects
          .send(
            new AddProject({
              projectId: PROJECT,
              title: Title.make("Models project"),
              root,
              isScratch: false,
            })
          )
          .pipe(asSystem("test"));
        yield* threads
          .send(
            new RequestLaunch({
              threadId: PARENT,
              projectId: PROJECT,
              lineage: Option.none(),
              launch: {
                title: Option.some(Title.make("Models parent")),
                model: Option.some(FAUX_MODEL),
                workspace: {
                  _tag: "ProjectCheckout",
                  branch: Option.none(),
                  path: Option.none(),
                },
                modeCeiling: "full-access",
                permissions: { mode: "full-access", allow: [] },
                budget: NO_LIMIT_BUDGET,
              },
              initialPrompt: Option.none(),
              doneWhen: Option.none(),
            })
          )
          .pipe(asSystem("test"));
      })
    );
    yield* eventually(
      "the parent to open in the harness",
      world.pi.conversationOf(PARENT).pipe(Effect.option),
      Option.isSome
    );
  });

const spawnOn = (model: string): SpawnSubagentRequest => {
  const childThreadId = ThreadId.make(
    `subagent-models-${model.replaceAll(/[^A-Za-z0-9]/gu, "-")}`
  );

  return {
    parentThreadId: PARENT,
    childThreadId,
    commandId: RequestId.make(`subagent-spawn:${childThreadId}`),
    title: Title.make("Look around"),
    task: BriefText.make("Read README and say what it holds."),
    model: Option.some(ModelSpec.make(model)),
    workspace: "worktree",
    place: Option.none(),
    mode: Option.none(),
    budget: Option.none(),
    doneWhen: Option.none(),
  };
};

const refusalOf = (world: World, model: string) =>
  Effect.flip(world.ops.spawn(spawnOn(model))).pipe(
    Effect.timeout(Duration.seconds(30))
  );

describe("SubagentOperationsLive.spawn", () => {
  it.live(
    "refuses a thinking level the model does not take, with the levels it does",
    () =>
      Effect.gen(function* () {
        const world = yield* boot();

        yield* connect(world, DESK);
        yield* connect(world, {
          accountId: "acct-go",
          provider: "opencode-go",
          label: "Go plan",
          health: "ok",
          models: ["opencode-go/kimi-k3"],
        });
        yield* world.vault.setProvider(AccountId.make("acct-go"), {
          _tag: "ApiKey",
          key: Redacted.make("sk-go-0123456789abcdef"),
        });
        yield* providerCount(world, 2);
        yield* launchParent(world);

        const unsupported = yield* refusalOf(world, "opencode-go/kimi-k3:high");
        const own = yield* refusalOf(world, "opencode-go/kimi-k3:max");
        const mapped = yield* refusalOf(world, `${STUB}:max`);
        const unresolved = yield* refusalOf(world, `${FAUX_MODEL}:xhigh`);

        expect({
          unsupported: unsupported._tag,
          refused:
            unsupported._tag === "SubagentLevelUnsupported"
              ? {
                  model: unsupported.model,
                  level: unsupported.level,
                  levels: unsupported.levels,
                }
              : {},
          own: own._tag,
          mapped: mapped._tag,
          unresolved: unresolved._tag,
        }).toStrictEqual({
          unsupported: "SubagentLevelUnsupported",
          refused: {
            model: "opencode-go/kimi-k3:high",
            level: "high",
            levels: ["max"],
          },
          own: "SubagentWorktreeUnavailable",
          mapped: "SubagentWorktreeUnavailable",
          unresolved: "SubagentWorktreeUnavailable",
        });
      }).pipe(Effect.scoped),
    LISTING_LIMIT
  );
});
