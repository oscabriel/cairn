import path from "node:path";

import {
  ConnectProvider,
  ProviderAccount,
  RecordProbe,
} from "@cairn/domain/aggregates/ProviderAccount";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { AccountId, BRAIN_KEY, ThreadId } from "@cairn/domain/Ids";
import { ModelSpec, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { WorkflowNodes } from "@cairn/harness/codemode/Codemode";
import { HarnessModels } from "@cairn/harness/pi/HarnessModels";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { ExtraProviders } from "@cairn/harness/providers/ProviderRegistry";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Exit, Layer, Option, Redacted, Scope } from "effect";

import { BrainServer, brainServer } from "../src/BrainServer.ts";
import { SCRATCH_PROJECT_ID } from "../src/model/BootSeed.ts";
import { DomainAccess } from "../src/model/DomainAccess.ts";
import { DoneWhenRegistry } from "../src/ports/DoneWhenRegistry.ts";
import {
  bearer,
  eventually,
  FAUX_MODEL,
  operationsOf,
  pairDevice,
  postJson,
  respond,
  textTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const E2E_LIMIT = testLimit(120_000);

const TITLE_MODEL = ModelSpec.make("openrouter/faux-title");

const TITLE_ACCOUNT = AccountId.make("acct-e2e-titles");

const SCRATCH_THREAD = ThreadId.make("t-e2e-titles-scratch");

const FIRST_MESSAGE =
  "the spring garden beds need a seedling plan\nand a watering rota";

const FIRST_TITLE = "Plan the spring seedling beds";

const SECOND_TITLE = "Seedlings and watering for spring";

const titleAnswer = (title: string): AssistantMessage =>
  fauxAssistantMessage(
    JSON.stringify({ title, branchSlug: "spring-seedlings" })
  );

const bootTitledBrain = Effect.fnUntraced(function* (dataDir: string) {
  const main = fauxProvider({});
  const titles = fauxProvider({
    provider: "openrouter",
    models: [{ id: "faux-title" }],
  });
  const models = createModels();

  models.setProvider(main.provider);

  const scope = yield* Scope.make();
  const brain = brainServer({
    config: Option.some(testConfigInput(dataDir)),
    domainStore: "sqlite",
    harnessStore: "sqlite",
    harnessModels: Option.some(HarnessModels.layerStatic(models)),
    bridge: false,
    agentDir: Option.none(),
  }).pipe(Layer.provide(Layer.succeed(ExtraProviders, [titles.provider])));
  const context = yield* Layer.buildWithScope(brain, scope).pipe(
    Effect.tapCause(() => Scope.close(scope, Exit.void))
  );

  const stop = Scope.close(scope, Exit.void);

  yield* Effect.addFinalizer(() => stop);

  const booted: Brain = {
    server: Context.get(context, BrainServer),
    access: Context.get(context, DomainAccess),
    pi: Context.get(context, PiHarness),
    nodes: Context.get(context, WorkflowNodes),
    doneWhen: Context.get(context, DoneWhenRegistry),
    faux: Option.some(main),
    ops: yield* operationsOf(context, scope),
    stop,
  };

  return { brain: booted, titles };
});

const recordOf = (detail: ThreadDetail | null): Option.Option<ThreadRecord> =>
  Option.flatMap(Option.fromNullishOr(detail), (shown) =>
    shown.thread._tag === "Thread" ? Option.some(shown.thread) : Option.none()
  );

const titleOf = (detail: ThreadDetail | null): string =>
  Option.getOrElse(
    Option.flatMap(recordOf(detail), (thread) => thread.title),
    () => "none"
  );

const userTextOf = (context: TranscriptContext | undefined): string =>
  (context?.messages ?? [])
    .flatMap((message) =>
      message.role === "user" && typeof message.content === "string"
        ? [message.content]
        : []
    )
    .join("\n");

describe("thread titles end to end", () => {
  it.live(
    "names a scratch thread from its first message with the title model, and names it again from its conversation on request",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-titles-");
        const { brain, titles } = yield* bootTitledBrain(
          path.join(dir, "brain")
        );
        const device = yield* pairDevice(brain, "Titles laptop");
        const seen: Array<TranscriptContext> = [];
        const answering =
          (title: string) =>
          (context: TranscriptContext): AssistantMessage => {
            seen.push(context);

            return titleAnswer(title);
          };

        yield* brain.server.vault.setProvider(TITLE_ACCOUNT, {
          _tag: "ApiKey",
          key: Redacted.make("sk-or-v1-titles-e2e"),
        });
        yield* brain.access.run(
          Effect.gen(function* () {
            const accounts = yield* ProviderAccount;

            yield* accounts.send(
              new ConnectProvider({
                accountId: TITLE_ACCOUNT,
                provider: "openrouter",
                label: Title.make("Titles"),
                authKind: "api",
                source: "vault",
                keyPrefix: Option.none(),
                baseUrl: Option.none(),
              })
            );
            yield* accounts.send(
              new RecordProbe({
                accountId: TITLE_ACCOUNT,
                health: "ok",
                availableModels: [TITLE_MODEL],
              })
            );
          })
        );

        titles.setResponses([answering(FIRST_TITLE)]);
        yield* respond(brain, [textTurn("Here is a plan.")]);

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* eventually(
              "the scratch project to reach the sidebar",
              api.ShellSidebarView.get(BRAIN_KEY),
              (shown) =>
                shown !== null &&
                shown.rows.some((row) => row.projectId === SCRATCH_PROJECT_ID)
            );
            yield* api.UpdateSettings({
              brainId: Option.none(),
              name: Option.none(),
              titleModel: Option.some(Option.some(TITLE_MODEL)),
              judgeModel: Option.none(),
              defaultBudget: Option.none(),
              bridgeEnabled: Option.none(),
              bridgeSlotCap: Option.none(),
            });
            yield* api.LaunchScratchThread({
              threadId: SCRATCH_THREAD,
              projectId: SCRATCH_PROJECT_ID,
              launch: {
                title: Option.some(Title.make("Scratch")),
                model: Option.some(FAUX_MODEL),
                workspace: { _tag: "ScratchDir", path: Option.none() },
                modeCeiling: "full-access",
                permissions: { mode: "full-access", allow: [] },
                budget: NO_LIMIT_BUDGET,
              },
            });
            yield* eventually(
              "the scratch thread to launch",
              api.ThreadDetailView.get(SCRATCH_THREAD),
              (detail) =>
                Option.exists(recordOf(detail), (thread) => thread.launched)
            );
          })
        );

        const sent = yield* postJson(
          `${brain.server.baseUrl}/api/threads/${SCRATCH_THREAD}/messages`,
          { text: FIRST_MESSAGE },
          bearer(device.token)
        );
        const first = yield* withApi(brain, device.token, (api) =>
          eventually(
            "the scratch thread to take its generated title",
            api.ThreadDetailView.get(SCRATCH_THREAD),
            (detail) => titleOf(detail) === FIRST_TITLE
          )
        );

        yield* eventually(
          "the scratch thread's first turn to end",
          brain.pi.waitForIdle(SCRATCH_THREAD).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false)
          ),
          (idle) => idle
        );

        titles.setResponses([answering(SECOND_TITLE)]);

        const second = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.RegenerateTitle({ threadId: SCRATCH_THREAD });

            return yield* eventually(
              "the scratch thread to take its regenerated title",
              api.ThreadDetailView.get(SCRATCH_THREAD),
              (detail) => titleOf(detail) === SECOND_TITLE
            );
          })
        );

        expect({
          sent: sent.status,
          first: titleOf(first),
          second: titleOf(second),
          asked: seen.map(userTextOf),
        }).toStrictEqual({
          sent: 202,
          first: FIRST_TITLE,
          second: SECOND_TITLE,
          asked: [
            FIRST_MESSAGE,
            `User: ${FIRST_MESSAGE}\n\nAssistant: Here is a plan.`,
          ],
        });
      }).pipe(Effect.scoped),
    E2E_LIMIT
  );
});
