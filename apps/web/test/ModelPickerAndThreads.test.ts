import { ThreadId } from "@cairn/domain/Ids";
import { ModelSpec, NonNegativeInt, Title } from "@cairn/domain/Types";
import type {
  ProjectRow,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ModelPickerEvents,
  ModelPickerNoDeps,
  NO_OPEN_REQUEST,
} from "../src/features/models/ModelPicker.ts";
import type { ModelPickerProps } from "../src/features/models/ModelPicker.ts";
import { resolveFallbackModel } from "../src/features/models/ModelResolution.ts";
import { rankModelSearch } from "../src/features/models/ModelSearch.ts";
import {
  parseModelSpec,
  shortModelName,
  withThinkingLevel,
} from "../src/features/models/ModelSpecDisplay.ts";
import {
  ProjectThreadsEvents,
  ProjectThreadsNoDeps,
} from "../src/features/shell/ProjectThreads.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  RecallThinking,
  RememberThinking,
} from "../src/queries/ClientCommands.ts";
import {
  AT,
  brainSettings,
  GLM,
  BRAIN_A,
  KIMI,
  OPUS,
  PROJECT,
  providerLine,
  RECEIPT,
  SONNET,
  viewOf,
  machinesView,
} from "./Fixtures.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const tab = (name: string) => HtmlLocator.role("tab", { name });
const textbox = (name: string) => HtmlLocator.role("textbox", { name });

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
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
  resting: false,
  pendingRequests: NonNegativeInt.make(0),
  requestKinds: [],
  liveChildren: 0,
  unseen: false,
  goal: Option.none(),
  lastActivityAt: AT,
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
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

const pick = (spec: string) => Locator.attr("data-model", spec);
const star = (spec: string) => Locator.attr("data-star", spec);
const dialog = Locator.attr("data-slot", "model-picker-popover");
const trigger = button("Choose model");

const pickerProps = (
  selected: Option.Option<string>,
  fields: Partial<ModelPickerProps> = {}
): ModelPickerProps => ({
  selected,
  fallbackLabel: "Choose a model",
  triggerLabel: "Choose model",
  placement: "up",
  showThinking: true,
  excludeBridge: false,
  allowClear: false,
  openRequest: NO_OPEN_REQUEST,
  ...fields,
});

const pressed = (name: string) =>
  ({
    key: name,
    shift: false,
    ctrl: false,
    meta: false,
    composing: false,
  }) as const;

describe("model resolution", () => {
  it("starts on the last used model, then a favorite, then a healthy provider's first model", () => {
    const opencodeOnly = [
      providerLine("opencode-go", "OpenCode Go", [KIMI, GLM]),
    ];

    assert.deepStrictEqual(
      resolveFallbackModel(
        brainSettings({
          lastUsedModel: Option.some(ModelSpec.make(`${OPUS}:high`)),
        })
      ),
      Option.some(ModelSpec.make(`${OPUS}:high`))
    );
    assert.deepStrictEqual(
      resolveFallbackModel(
        brainSettings(
          { lastUsedModel: Option.some(SONNET), favoriteModels: [OPUS, GLM] },
          opencodeOnly
        )
      ),
      Option.some(GLM)
    );
    assert.deepStrictEqual(
      resolveFallbackModel(
        brainSettings(
          { lastUsedModel: Option.some(SONNET), favoriteModels: [OPUS] },
          [
            providerLine("claude-bridge", "Claude Bridge", [SONNET, OPUS], {
              health: "failing",
            }),
            providerLine("opencode-go", "OpenCode Go", [KIMI, GLM], {
              health: "unknown",
            }),
          ]
        )
      ),
      Option.some(KIMI)
    );
    assert.deepStrictEqual(
      resolveFallbackModel(
        brainSettings({ lastUsedModel: Option.none() }, [
          providerLine("opencode-go", "OpenCode Go", [GLM], {
            health: "unknown",
          }),
          providerLine("claude-bridge", "Claude Bridge", [OPUS]),
        ])
      ),
      Option.some(OPUS)
    );
    assert.deepStrictEqual(
      resolveFallbackModel(
        brainSettings({ lastUsedModel: Option.some(SONNET) }, [
          providerLine("claude-bridge", "Claude Bridge", [SONNET], {
            health: "failing",
          }),
        ])
      ),
      Option.none()
    );
    assert.deepStrictEqual(
      resolveFallbackModel(
        brainSettings({ lastUsedModel: Option.some(SONNET) }, [])
      ),
      Option.none()
    );
  });

  it("ranks search matches across providers and lifts favorites", () => {
    const rows = [
      { spec: SONNET, label: "Claude Bridge", favorite: false },
      { spec: OPUS, label: "Claude Bridge", favorite: false },
      { spec: KIMI, label: "OpenCode Go", favorite: false },
      { spec: GLM, label: "OpenCode Go", favorite: true },
    ];
    const ranked = (query: string) =>
      rankModelSearch(rows, query, (row) => ({
        providerId: row.spec.split("/")[0] ?? "",
        providerLabel: row.label,
        shortName: row.spec.split("/")[1] ?? "",
        modelId: row.spec.split("/")[1] ?? "",
        isFavorite: row.favorite,
      })).map((row) => row.spec);

    assert.deepStrictEqual(ranked("opus"), [OPUS]);
    assert.deepStrictEqual(ranked("opencode"), [GLM, KIMI]);
    assert.deepStrictEqual(ranked("claude"), [SONNET, OPUS]);
    assert.deepStrictEqual(ranked("zzz"), []);
  });
});

describe("the model picker", () => {
  it.effect(
    "opens on Favorites, lists each provider's full list with favorites first, and stars without closing",
    () =>
      Effect.gen(function* () {
        const TUNED = ModelSpec.make("opencode-go/glm-5-tuned");
        const opencode = providerLine("opencode-go", "OpenCode Go", [
          KIMI,
          GLM,
        ]);
        const withTuned = {
          ...opencode,
          account:
            opencode.account._tag === "Connected"
              ? { ...opencode.account, enabledModels: [TUNED] }
              : opencode.account,
        };
        const settings = (favoriteModels: ReadonlyArray<ModelSpec>) =>
          viewOf(
            brainSettings({ favoriteModels }, [
              providerLine("claude-bridge", "Claude Bridge", [SONNET, OPUS]),
              withTuned,
            ])
          );
        const s = yield* HtmlScene.make(
          ModelPickerNoDeps,
          pickerProps(Option.some(SONNET))
        );

        s.loaded("settings", settings([GLM, OPUS]))
          .expect(trigger)
          .toHaveText("Sonnet 4.6")
          .click(trigger)
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(tab("Favorites"))
          .toHaveAttribute("aria-selected", "true")
          .expect(pick(OPUS))
          .toExist()
          .expect(pick(GLM))
          .toExist()
          .expect(pick(SONNET))
          .toBeAbsent()
          .click(tab("OpenCode Go"));

        assert.deepStrictEqual(
          s
            .all(Locator.attr("data-slot", "model-option"))
            .map((row) => row.attrs?.["data-favorite"]),
          ["true", "false", "false"]
        );
        s.expect(pick(GLM))
          .toExist()
          .expect(pick(KIMI))
          .toExist()
          .expect(pick(TUNED))
          .toExist()
          .click(star(KIMI))
          .expectExact(CairnUi.SetFavoriteModel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { model: KIMI, favorite: true },
        });

        s.resolve(CairnUi.SetFavoriteModel, RECEIPT)
          .expect(dialog)
          .toExist()
          .loaded("settings", settings([GLM, OPUS, KIMI]))
          .expect(star(KIMI))
          .toHaveAttribute("aria-pressed", "true")
          .click(star(GLM))
          .expectExact(CairnUi.SetFavoriteModel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { model: GLM, favorite: false },
        });

        s.resolve(CairnUi.SetFavoriteModel, RECEIPT).expect(dialog).toExist();
      })
  );

  it.effect(
    "opens on the current model's provider when no favorite is available, and hides a favorite whose provider is gone",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ModelPickerNoDeps,
          pickerProps(Option.some(KIMI))
        );

        s.loaded(
          "settings",
          viewOf(
            brainSettings({
              favoriteModels: [ModelSpec.make("openrouter/gone-model")],
            })
          )
        )
          .click(trigger)
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(tab("Favorites"))
          .toBeAbsent()
          .expect(tab("OpenCode Go"))
          .toHaveAttribute("aria-selected", "true")
          .expect(pick(KIMI))
          .toExist()
          .expect(pick("openrouter/gone-model"))
          .toBeAbsent()
          .expect(Locator.text("Choose a model"))
          .toBeAbsent()
          .click(star(KIMI))
          .resolve(CairnUi.SetFavoriteModel, RECEIPT)
          .loaded(
            "settings",
            viewOf(
              brainSettings({
                favoriteModels: [ModelSpec.make("openrouter/gone-model"), KIMI],
              })
            )
          )
          .expect(tab("Favorites"))
          .toExist()
          .expect(tab("OpenCode Go"))
          .toHaveAttribute("aria-selected", "true")
          .expect(star(KIMI))
          .toHaveAttribute("aria-pressed", "true");
      })
  );

  it.effect(
    "searches across providers, picks with the keyboard and restores the model's remembered thinking level",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ModelPickerNoDeps,
          pickerProps(Option.some(SONNET))
        );

        s.loaded("settings", viewOf(brainSettings({ favoriteModels: [GLM] })))
          .click(trigger)
          .resolve(HtmlCommand.Focus, { found: true })
          .type(textbox("Search models"), "o")
          .expect(tab("Favorites"))
          .toBeAbsent()
          .type(textbox("Search models"), "opus")
          .expect(pick(OPUS))
          .toExist()
          .expect(pick(KIMI))
          .toBeAbsent()
          .type(textbox("Search models"), "opencode")
          .fire(dialog, "keydown", pressed("ArrowDown"))
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .expect(Locator.attr("data-highlighted", "true"))
          .toHaveText(/GLM 5/u)
          .fire(dialog, "keydown", pressed("ArrowDown"))
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .fire(dialog, "keydown", pressed("ArrowUp"))
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .fire(dialog, "keydown", pressed("ArrowUp"))
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .expect(Locator.attr("data-highlighted", "true"))
          .toHaveText(/Kimi K2 5/u)
          .fire(dialog, "keydown", pressed("Enter"))
          .expectExact(RecallThinking)
          .expect(dialog)
          .toBeAbsent();

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          baseSpec: KIMI,
        });

        s.resolve(RecallThinking, Option.some("high"))
          .emitted(
            ModelPickerEvents.Selected({
              spec: Option.some(ModelSpec.make(`${KIMI}:high`)),
            })
          )
          .click(trigger)
          .resolve(HtmlCommand.Focus, { found: true })
          .fire(dialog, "keydown", pressed("Escape"))
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(dialog)
          .toBeAbsent();
      })
  );

  it.effect("remembers the thinking level picked for a model", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ModelPickerNoDeps,
        pickerProps(Option.some(OPUS))
      );

      s.loaded("settings", viewOf(brainSettings()))
        .click(trigger)
        .resolve(HtmlCommand.Focus, { found: true })
        .click(button("High"))
        .emitted(
          ModelPickerEvents.Selected({
            spec: Option.some(ModelSpec.make(`${OPUS}:high`)),
          })
        )
        .expectExact(RememberThinking);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        baseSpec: OPUS,
        level: "high",
      });

      s.resolve(RememberThinking, Component.noop);
    })
  );

  it.effect(
    "shows a prompt, not a chosen model, when nothing is selected, and offers no clear row",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ModelPickerNoDeps,
          pickerProps(Option.none())
        );

        s.loaded("settings", viewOf(brainSettings()))
          .expect(trigger)
          .toHaveText("Choose a model")
          .expect(trigger)
          .toHaveAttribute("data-state", "unset")
          .click(trigger)
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(pick(""))
          .toBeAbsent()
          .expect(Locator.text("Default model"))
          .toBeAbsent();
      })
  );

  it.effect("offers a clear row and omits bridge models for Settings", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ModelPickerNoDeps,
        pickerProps(Option.none(), {
          fallbackLabel: "Not set",
          triggerLabel: "Title model",
          placement: "down",
          showThinking: false,
          excludeBridge: true,
          allowClear: true,
        })
      );

      s.loaded("settings", viewOf(brainSettings()))
        .click(button("Title model"))
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(pick(SONNET))
        .toBeAbsent()
        .expect(pick(KIMI))
        .toExist()
        .click(pick(KIMI))
        .emitted(ModelPickerEvents.Selected({ spec: Option.some(KIMI) }))
        .click(button("Title model"))
        .resolve(HtmlCommand.Focus, { found: true })
        .click(pick(""))
        .emitted(ModelPickerEvents.Selected({ spec: Option.none() }));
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
            requestKinds: ["tool_gate"],
          }
        );
        const failedChild = threadRow("thread-sqlite", "SQLite retry", {
          model: Option.some(KIMI),
          resting: true,
          run: {
            activity: "failed",
            runId: Option.none(),
            errorClass: Option.some("provider_error"),
            errorDetail: Option.none(),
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
          brainId: BRAIN_A,
          row: project,
          activeThreadId: Option.some(root.threadId),
        });

        s.loaded("machines", machinesView());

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
          .expect(Locator.text("Needs approval"))
          .toExist()
          .expect(Locator.text("Kimi K2 5"))
          .toExist()
          .expect(Locator.text("Failed"))
          .toExist()
          .expect(Locator.text("Finished"))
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
