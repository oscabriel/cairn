import { setTimeout } from "node:timers/promises";

import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import { AccountId } from "@cairn/domain/Ids";
import type {
  AssistantMessage,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Stream,
} from "effect";
import { LanguageModel } from "effect/ai";

import {
  BRANCH_SLUG_MAX,
  FALLBACK_TITLE,
  firstLineTitle,
  OneShotRunner,
  OneShotTimeout,
  sanitizeBranchSlug,
  sanitizeTitle,
  TITLE_MAX,
} from "../src/oneshots/OneShots.ts";
import {
  makePiAiLanguageModel,
  unfenceJson,
} from "../src/oneshots/PiAiLanguageModel.ts";
import { ProviderAccounts } from "../src/providers/ProviderAccounts.ts";
import {
  ExtraProviders,
  ProviderRegistry,
} from "../src/providers/ProviderRegistry.ts";
import { CredentialVault } from "../src/vault/CredentialVault.ts";

const ROUTER_KEY = "sk-or-v1-oneshot-test";

const routerAccount: ConnectedProvider = {
  _tag: "Connected",
  provider: "openrouter",
  label: "OpenRouter",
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
};

const routerFaux = () =>
  fauxProvider({
    provider: "openrouter",
    models: [{ id: "faux-small" }],
  });

const runnerLayer = (faux: ReturnType<typeof routerFaux>) => {
  const vault = Layer.effect(
    CredentialVault,
    Effect.gen(function* () {
      const opened = yield* CredentialVault;

      yield* opened.setProvider(AccountId.make("acct_router"), {
        _tag: "ApiKey",
        key: Redacted.make(ROUTER_KEY),
      });

      return opened;
    })
  ).pipe(Layer.provide(CredentialVault.layerMemory));

  return OneShotRunner.layer.pipe(
    Layer.provide(ProviderRegistry.layerNoDeps),
    Layer.provide(
      Layer.mergeAll(
        ProviderAccounts.layerStatic([
          { accountId: AccountId.make("acct_router"), account: routerAccount },
        ]),
        vault,
        Layer.succeed(ExtraProviders, [faux.provider])
      )
    )
  );
};

const openRunner = (faux: ReturnType<typeof routerFaux>) =>
  Effect.map(Layer.build(runnerLayer(faux)), (context) =>
    Context.get(context, OneShotRunner)
  );

const capture = (
  answer: () => AssistantMessage
): {
  readonly seen: Array<TranscriptContext>;
  readonly step: (context: TranscriptContext) => AssistantMessage;
} => {
  const seen: Array<TranscriptContext> = [];

  return {
    seen,
    step: (context) => {
      seen.push(context);

      return answer();
    },
  };
};

const textsOf = (
  context: TranscriptContext | undefined,
  role: "system" | "user"
): string =>
  (context?.messages ?? [])
    .flatMap((message) =>
      message.role === role && typeof message.content === "string"
        ? [message.content]
        : []
    )
    .join("\n");

const userTextOf = (context: TranscriptContext | undefined): string =>
  textsOf(context, "user");

const systemTextOf = (context: TranscriptContext | undefined): string =>
  textsOf(context, "system");

const SPEC = "openrouter/faux-small";

describe("title and slug sanitizing", () => {
  it("makes git-safe branch slugs", () => {
    assert.strictEqual(
      sanitizeBranchSlug("  Fix the Login   Redirect!! "),
      "fix-the-login-redirect"
    );
    assert.strictEqual(
      sanitizeBranchSlug("Crème brûlée café"),
      "creme-brulee-cafe"
    );
    assert.strictEqual(sanitizeBranchSlug("--../refs/heads--"), "refs-heads");
    assert.strictEqual(sanitizeBranchSlug("🙂🙂"), "thread");
    assert.strictEqual(sanitizeBranchSlug(""), "thread");

    const long = sanitizeBranchSlug("word ".repeat(40));

    assert.isAtMost(long.length, BRANCH_SLUG_MAX);
    assert.isFalse(long.endsWith("-"));
  });

  it("collapses whitespace and clips titles at a word", () => {
    assert.deepStrictEqual(
      sanitizeTitle("  Fix\n the\tlogin  "),
      Option.some("Fix the login")
    );
    assert.deepStrictEqual(sanitizeTitle(" \n "), Option.none());

    const clipped = sanitizeTitle(`${"alpha ".repeat(30)}omega`);

    assert.isTrue(Option.isSome(clipped));
    assert.isAtMost(Option.getOrElse(clipped, () => "").length, TITLE_MAX);
    assert.isTrue(Option.getOrElse(clipped, () => "").endsWith("alpha"));
  });

  it("titles a thread from its first non-empty line", () => {
    assert.strictEqual(
      firstLineTitle("\n\n   Add dark mode\nto the settings page"),
      "Add dark mode"
    );
    assert.strictEqual(firstLineTitle(" \n\t"), FALLBACK_TITLE);
  });

  it("finds the JSON in fenced or chatty answers", () => {
    assert.strictEqual(unfenceJson('```json\n{"a":1}\n```'), '{"a":1}');
    assert.strictEqual(unfenceJson('Sure! {"a":1} done'), '{"a":1}');
    assert.strictEqual(unfenceJson("no json"), "no json");
  });
});

describe("OneShotRunner.generateTitle", () => {
  it.effect("titles a thread with the chosen model", () =>
    Effect.gen(function* () {
      const faux = routerFaux();
      const { seen, step } = capture(() =>
        fauxAssistantMessage(
          JSON.stringify({
            title: "Fix the login redirect loop",
            branchSlug: "fix-login-redirect",
          })
        )
      );

      faux.setResponses([step]);

      const runner = yield* openRunner(faux);
      const title = yield* runner.generateTitle({
        firstMessage: "the login page keeps redirecting to itself",
        modelSpec: Option.some(SPEC),
      });

      assert.deepStrictEqual(title, {
        title: "Fix the login redirect loop",
        branch: "cairn/fix-login-redirect",
        source: "model",
        fallback: Option.none(),
      });
      assert.include(systemTextOf(seen[0]), "thread_title");
      assert.strictEqual(
        userTextOf(seen[0]),
        "the login page keeps redirecting to itself"
      );
    }).pipe(Effect.scoped)
  );

  it.effect(
    "reads a fenced answer and slugs the title when the slug is blank",
    () =>
      Effect.gen(function* () {
        const faux = routerFaux();

        faux.setResponses([
          fauxAssistantMessage(
            '```json\n{"title":"Add dark mode","branchSlug":"  "}\n```'
          ),
        ]);

        const runner = yield* openRunner(faux);
        const title = yield* runner.generateTitle({
          firstMessage: "please add dark mode",
          modelSpec: Option.some(`${SPEC}:low`),
        });

        assert.strictEqual(title.title, "Add dark mode");
        assert.strictEqual(title.branch, "cairn/add-dark-mode");
        assert.strictEqual(title.source, "model");
      }).pipe(Effect.scoped)
  );

  it.effect("falls back to the first line without a title model", () =>
    Effect.gen(function* () {
      const faux = routerFaux();
      const runner = yield* openRunner(faux);
      const title = yield* runner.generateTitle({
        firstMessage: "\nRefactor the session store\nand its tests",
        modelSpec: Option.none(),
      });

      assert.deepStrictEqual(title, {
        title: "Refactor the session store",
        branch: "cairn/refactor-the-session-store",
        source: "first_line",
        fallback: Option.some("no_title_model"),
      });
      assert.strictEqual(faux.state.callCount, 0);
    }).pipe(Effect.scoped)
  );

  it.effect("never asks the bridge for a title", () =>
    Effect.gen(function* () {
      const faux = routerFaux();
      const runner = yield* openRunner(faux);
      const title = yield* runner.generateTitle({
        firstMessage: "Write the release notes",
        modelSpec: Option.some("claude-bridge/opus"),
      });

      assert.deepStrictEqual(title.fallback, Option.some("bridge_refused"));
      assert.strictEqual(title.title, "Write the release notes");
      assert.strictEqual(faux.state.callCount, 0);
    }).pipe(Effect.scoped)
  );

  it.effect("falls back when the model is refused", () =>
    Effect.gen(function* () {
      const faux = routerFaux();
      const runner = yield* openRunner(faux);

      for (const spec of ["openrouter/missing", "@titler", "nope/model"]) {
        const title = yield* runner.generateTitle({
          firstMessage: "Ship it",
          modelSpec: Option.some(spec),
        });

        assert.deepStrictEqual(title.fallback, Option.some("model_refused"));
      }

      assert.strictEqual(faux.state.callCount, 0);
    }).pipe(Effect.scoped)
  );

  it.effect("falls back when the model fails or answers nonsense", () =>
    Effect.gen(function* () {
      const faux = routerFaux();

      faux.setResponses([
        fauxAssistantMessage("", {
          stopReason: "error",
          errorMessage: "upstream exploded",
        }),
        fauxAssistantMessage("I would call it something nice."),
        fauxAssistantMessage(JSON.stringify({ title: "   ", branchSlug: "x" })),
      ]);

      const runner = yield* openRunner(faux);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const title = yield* runner.generateTitle({
          firstMessage: "Tidy the logs",
          modelSpec: Option.some(SPEC),
        });

        assert.deepStrictEqual(title, {
          title: "Tidy the logs",
          branch: "cairn/tidy-the-logs",
          source: "first_line",
          fallback: Option.some("model_failed"),
        });
      }

      assert.strictEqual(faux.state.callCount, 3);
    }).pipe(Effect.scoped)
  );
});

describe("OneShotRunner.evaluateCriterion", () => {
  const request = {
    objective: "Ship dark mode",
    criterion: "The settings page has a dark theme toggle",
    transcriptSummary: "Added a toggle to settings; tests pass.",
    modelSpec: SPEC,
  };

  it.effect("returns a met verdict and shows the judge the whole goal", () =>
    Effect.gen(function* () {
      const faux = routerFaux();
      const { seen, step } = capture(() =>
        fauxAssistantMessage(
          JSON.stringify({ status: "met", evidence: "  The toggle exists.  " })
        )
      );

      faux.setResponses([step]);

      const runner = yield* openRunner(faux);
      const verdict = yield* runner.evaluateCriterion(request);

      assert.deepStrictEqual(verdict, {
        status: "met",
        evidence: "The toggle exists.",
      });

      const prompt = userTextOf(seen[0]);

      assert.include(prompt, request.objective);
      assert.include(prompt, request.criterion);
      assert.include(prompt, request.transcriptSummary);
      assert.include(systemTextOf(seen[0]), "criterion_verdict");
    }).pipe(Effect.scoped)
  );

  it.effect("returns a not_met verdict", () =>
    Effect.gen(function* () {
      const faux = routerFaux();

      faux.setResponses([
        fauxAssistantMessage(
          JSON.stringify({ status: "not_met", evidence: "No toggle yet." })
        ),
      ]);

      const runner = yield* openRunner(faux);

      assert.deepStrictEqual(yield* runner.evaluateCriterion(request), {
        status: "not_met",
        evidence: "No toggle yet.",
      });
    }).pipe(Effect.scoped)
  );

  it.effect("refuses a role name or missing model without substituting", () =>
    Effect.gen(function* () {
      const faux = routerFaux();
      const runner = yield* openRunner(faux);

      for (const spec of ["@judge", "openrouter/missing"]) {
        const error = yield* Effect.flip(
          runner.evaluateCriterion({ ...request, modelSpec: spec })
        );

        assert.strictEqual(error.reason, "model_refused");
        assert.isFalse(error.retryable);
        assert.strictEqual(error.spec, spec);
      }

      assert.strictEqual(faux.state.callCount, 0);
    }).pipe(Effect.scoped)
  );

  it.effect("reports a failed or unreadable judge as retryable", () =>
    Effect.gen(function* () {
      const faux = routerFaux();

      faux.setResponses([
        fauxAssistantMessage("", { stopReason: "error", errorMessage: "503" }),
        fauxAssistantMessage(JSON.stringify({ status: "maybe", evidence: "" })),
      ]);

      const runner = yield* openRunner(faux);

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const error = yield* Effect.flip(runner.evaluateCriterion(request));

        assert.strictEqual(error.reason, "model_failed");
        assert.isTrue(error.retryable);
      }
    }).pipe(Effect.scoped)
  );

  it.live("times out a judge that never answers", () =>
    Effect.gen(function* () {
      const faux = routerFaux();

      faux.setResponses([
        async (_context, options) =>
          await setTimeout(60_000, fauxAssistantMessage("too late"), {
            signal: options?.signal,
          }),
      ]);

      const runner = yield* openRunner(faux);
      const error = yield* Effect.flip(runner.evaluateCriterion(request));

      assert.strictEqual(error.reason, "timed_out");
      assert.isTrue(error.retryable);
    }).pipe(
      Effect.scoped,
      Effect.provideService(OneShotTimeout, Duration.millis(50))
    )
  );
});

const target = (faux: ReturnType<typeof routerFaux>) => {
  const models = createModels();

  models.setProvider(faux.provider);

  const [model] = faux.provider.getModels();

  assert.isDefined(model);

  return { models, model, level: Option.none() };
};

describe("PiAiLanguageModel", () => {
  it.effect("answers generateText through pi-ai", () =>
    Effect.gen(function* () {
      const faux = routerFaux();

      faux.setResponses([fauxAssistantMessage("plain answer")]);

      const model = yield* makePiAiLanguageModel(target(faux));
      const response = yield* model.generateText({
        prompt: [
          { role: "system", content: "Be brief." },
          { role: "user", content: "hello" },
        ],
      });

      assert.strictEqual(response.text, "plain answer");
      assert.strictEqual(response.finishReason, "stop");
    })
  );

  it.effect("streams the same answer as one text part", () =>
    Effect.gen(function* () {
      const faux = routerFaux();

      faux.setResponses([fauxAssistantMessage("streamed answer")]);

      const model = yield* makePiAiLanguageModel(target(faux));
      const parts = yield* Stream.runCollect(
        model.streamText({ prompt: "hello" })
      );
      const text = parts
        .flatMap((part) => (part.type === "text-delta" ? [part.delta] : []))
        .join("");

      assert.strictEqual(text, "streamed answer");
    })
  );

  it.effect("turns a failed request into an AiError", () =>
    Effect.gen(function* () {
      const faux = routerFaux();

      faux.setResponses([
        fauxAssistantMessage("", { stopReason: "error", errorMessage: "boom" }),
      ]);

      const model = yield* makePiAiLanguageModel(target(faux));
      const error = yield* Effect.flip(model.generateText({ prompt: "hello" }));

      assert.strictEqual(error._tag, "AiError");
      assert.include(error.message, "boom");
    })
  );

  it.effect("serves LanguageModel through its layer", () =>
    Effect.gen(function* () {
      const faux = routerFaux();

      faux.setResponses([fauxAssistantMessage("from the layer")]);

      const response = yield* LanguageModel.generateText({
        prompt: "hello",
      }).pipe(
        Effect.provide(
          Layer.effect(
            LanguageModel.LanguageModel,
            makePiAiLanguageModel(target(faux))
          )
        )
      );

      assert.strictEqual(response.text, "from the layer");
    })
  );
});
