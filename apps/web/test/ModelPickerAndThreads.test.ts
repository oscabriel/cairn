import { AccountId, ThreadId } from "@cairn/domain/Ids";
import { ModelSpec, NonNegativeInt, Title } from "@cairn/domain/Types";
import type { BrainSettings } from "@cairn/domain/views/SettingsView";
import type {
  ProjectRow,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ModelPickerEvents,
  ModelPickerNoDeps,
} from "../src/features/models/ModelPicker.ts";
import {
  parseModelSpec,
  shortModelName,
  withThinkingLevel,
} from "../src/features/models/ModelSpecDisplay.ts";
import {
  ProjectThreadsEvents,
  ProjectThreadsNoDeps,
} from "../src/features/shell/ProjectThreads.ts";
import { AT, NO_BUDGET, PROJECT, viewOf } from "./Fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const tab = (name: string) => HtmlLocator.role("tab", { name });
const textbox = (name: string) => HtmlLocator.role("textbox", { name });

const SONNET = ModelSpec.make("claude-bridge/claude-sonnet-4-6");
const OPUS = ModelSpec.make("claude-bridge/claude-opus-4-6");
const KIMI = ModelSpec.make("opencode-go/kimi-k2-5");

const settingsWithProviders: BrainSettings = {
  settings: {
    brainId: Option.none(),
    name: Option.some("Beelink"),
    defaultModel: Option.some(SONNET),
    titleModel: Option.some(KIMI),
    judgeModel: Option.none(),
    defaultBudget: NO_BUDGET,
    bridgeEnabled: true,
    bridgeSlotCap: 4,
    executor: Option.none(),
    allowedOrigins: [],
  },
  providers: [
    {
      accountId: AccountId.make("account-bridge"),
      account: {
        _tag: "Connected",
        provider: "claude-bridge",
        label: "Claude Bridge",
        authKind: "oauth",
        source: "pi-host",
        keyPrefix: Option.none(),
        baseUrl: Option.none(),
        health: "ok",
        availableModels: [SONNET, OPUS],
        enabledModels: [SONNET, OPUS],
        usageReading: "read",
        planWindows: [],
        connectedAt: AT,
        probedAt: Option.some(AT),
      },
    },
    {
      accountId: AccountId.make("account-opencode"),
      account: {
        _tag: "Connected",
        provider: "opencode-go",
        label: "OpenCode Go",
        authKind: "api",
        source: "vault",
        keyPrefix: Option.some("sk-oc"),
        baseUrl: Option.none(),
        health: "ok",
        availableModels: [KIMI],
        enabledModels: [KIMI],
        usageReading: "unreadable",
        planWindows: [],
        connectedAt: AT,
        probedAt: Option.some(AT),
      },
    },
  ],
  devices: [],
  peers: [],
};

const threadRow = (
  id: string,
  title: string,
  overrides: Partial<ThreadRow> = {}
): ThreadRow => ({
  threadId: ThreadId.make(id),
  title: Option.some(Title.make(title)),
  model: Option.some(SONNET),
  relation: Option.some("subagent"),
  run: {
    activity: "idle",
    runId: Option.none(),
    errorClass: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
  resting: false,
  pendingRequests: NonNegativeInt.make(0),
  goal: Option.none(),
  ...overrides,
});

describe("model spec display", () => {
  it("formats short names and preserves or updates thinking suffixes", () => {
    assert.strictEqual(shortModelName("claude-sonnet-4-6"), "Sonnet 4.6");
    assert.strictEqual(shortModelName("claude-opus-4-6-20260501"), "Opus 4.6");
    assert.strictEqual(shortModelName("kimi-k2-5"), "Kimi K2 5");
    assert.strictEqual(shortModelName("glm-5"), "GLM 5");

    const parsed = parseModelSpec("claude-bridge/claude-opus-4-6:high");
    assert.strictEqual(parsed.providerId, "claude-bridge");
    assert.strictEqual(parsed.baseSpec, "claude-bridge/claude-opus-4-6");
    assert.strictEqual(parsed.shortName, "Opus 4.6");
    assert.deepStrictEqual(parsed.thinking, Option.some("high"));

    assert.strictEqual(
      withThinkingLevel("claude-bridge/claude-opus-4-6", Option.some("high")),
      "claude-bridge/claude-opus-4-6:high"
    );
    assert.strictEqual(
      withThinkingLevel(
        "claude-bridge/claude-opus-4-6:high",
        Option.some("off")
      ),
      "claude-bridge/claude-opus-4-6"
    );
  });
});

describe("the model picker", () => {
  it.effect(
    "filters by provider tab, searches across providers and emits a picked model",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ModelPickerNoDeps, {
          selected: Option.some(SONNET),
          fallbackLabel: "Default model",
          triggerLabel: "Choose model",
          placement: "up",
          showThinking: true,
          excludeBridge: false,
          allowClear: true,
          readOnlyNote: Option.none(),
        });

        s.loaded("settings", viewOf(settingsWithProviders))
          .click(button("Choose model"))
          .expect(Locator.attr("data-model", SONNET))
          .toExist()
          .expect(Locator.attr("data-model", KIMI))
          .toExist()
          .click(tab("OpenCode Go"))
          .expect(Locator.attr("data-model", SONNET))
          .toBeAbsent()
          .expect(Locator.attr("data-model", KIMI))
          .toExist()
          .type(textbox("Search models"), "opus")
          .expect(Locator.attr("data-model", OPUS))
          .toExist()
          .expect(Locator.attr("data-model", KIMI))
          .toBeAbsent()
          .click(Locator.attr("data-model", OPUS))
          .emitted(ModelPickerEvents.Selected({ spec: Option.some(OPUS) }));
      })
  );

  it.effect("updates the thinking level suffix on the selected model", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ModelPickerNoDeps, {
        selected: Option.some(OPUS),
        fallbackLabel: "Default model",
        triggerLabel: "Choose model",
        placement: "up",
        showThinking: true,
        excludeBridge: false,
        allowClear: false,
        readOnlyNote: Option.none(),
      });

      s.loaded("settings", viewOf(settingsWithProviders))
        .click(button("Choose model"))
        .click(button("High"))
        .emitted(
          ModelPickerEvents.Selected({
            spec: Option.some(
              ModelSpec.make("claude-bridge/claude-opus-4-6:high")
            ),
          })
        );
    })
  );

  it.effect("omits bridge models when excludeBridge is enabled", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ModelPickerNoDeps, {
        selected: Option.none(),
        fallbackLabel: "Not set",
        triggerLabel: "Title model",
        placement: "down",
        showThinking: false,
        excludeBridge: true,
        allowClear: true,
        readOnlyNote: Option.none(),
      });

      s.loaded("settings", viewOf(settingsWithProviders))
        .click(button("Title model"))
        .expect(Locator.attr("data-model", SONNET))
        .toBeAbsent()
        .expect(Locator.attr("data-model", KIMI))
        .toExist();
    })
  );
});

describe("the project thread tree", () => {
  it.effect(
    "shows the project thread anchor and orchestrated managed threads with models and states",
    () =>
      Effect.gen(function* () {
        const root = threadRow("thread-root", "Cairn", {
          relation: Option.none(),
          model: Option.some(OPUS),
          goal: Option.some({
            met: NonNegativeInt.make(3),
            notMet: NonNegativeInt.make(1),
            total: NonNegativeInt.make(4),
          }),
        });
        const waitingChild = threadRow(
          "thread-auth",
          "OAuth refresh rotation",
          {
            model: Option.some(SONNET),
            pendingRequests: NonNegativeInt.make(1),
          }
        );
        const failedChild = threadRow("thread-sqlite", "SQLite retry", {
          model: Option.some(KIMI),
          resting: true,
          run: {
            activity: "failed",
            runId: Option.none(),
            errorClass: Option.some("provider_error"),
            startedAt: Option.none(),
            endedAt: Option.none(),
          },
        });
        const settledChild = threadRow("thread-docs", "Update glossary", {
          model: Option.some(KIMI),
          resting: true,
        });

        const project: ProjectRow = {
          projectId: PROJECT,
          title: Title.make("Cairn"),
          isScratch: false,
          projectThread: Option.some(root),
          topLevel: [root],
          managed: [waitingChild, failedChild, settledChild],
          liveCount: NonNegativeInt.make(1),
          restingCount: NonNegativeInt.make(1),
          earlierCount: NonNegativeInt.make(0),
          pendingRequests: NonNegativeInt.make(1),
          needsYou: true,
        };

        const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
          row: project,
          activeThreadId: Option.some(root.threadId),
        });

        const rootRow = Locator.attr("data-thread", root.threadId);
        const authRow = Locator.attr("data-thread", waitingChild.threadId);
        const failedRow = Locator.attr("data-thread", failedChild.threadId);
        const settledRow = Locator.attr("data-thread", settledChild.threadId);

        s.expect(rootRow)
          .toExist()
          .expect(authRow)
          .toExist()
          .expect(failedRow)
          .toExist()
          .expect(settledRow)
          .toBeAbsent()
          .click(button("Resting (1)"))
          .expect(settledRow)
          .toExist()
          .expect(Locator.text("Sonnet 4.6"))
          .toExist()
          .expect(Locator.text("Needs input"))
          .toExist()
          .expect(Locator.text("Kimi K2 5"))
          .toExist()
          .expect(Locator.text("Failed"))
          .toExist()
          .expect(Locator.text("Settled"))
          .toExist()
          .expect(Locator.text("3/4"))
          .toExist()
          .expect(Locator.text("2 active · 1 settled"))
          .toExist()
          .click(authRow)
          .emitted(
            ProjectThreadsEvents.OpenedThread({
              threadId: waitingChild.threadId,
            })
          );
      })
  );
});
