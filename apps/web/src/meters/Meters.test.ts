// Scene tests for the meters (plan 6G): the usage page never draws an unknown as zero (an unpriced
// model, an unread window, Codex with no login, OpenCode Go's unreadable plan, a thread with no
// spend); and the page asks the brain once per epoch, and again when the rows show new spend. The
// page's update is tested as a pure function of its context, and its view through `HtmlScene`.

import { ThreadId } from "@cairn/protocol/Ids";
import type { ServerSettings } from "@cairn/protocol/Settings";
import { DEFAULT_BUDGET, Micros } from "@cairn/protocol/Spend";
import type { ModelSpend, Spend, SpendSummary } from "@cairn/protocol/Spend";
import type { UsageSnapshot } from "@cairn/protocol/Usage";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Command } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  FetchMetersSettings,
  FetchSpend,
  FetchThreadBudget,
  SaveBudget,
} from "./Command.ts";
import { Message } from "./Message.ts";
import { BudgetTarget, initial } from "./Model.ts";
import type { MetersContext, Model } from "./Model.ts";
import type { UpdateReturn } from "./Update.ts";
import { inform, update } from "./Update.ts";
import { UsagePageNoDeps } from "./UsageView.ts";

const tokens = (input: number) => ({
  input,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: Option.none(),
});

const modelSpend = (
  input: number,
  micros: Option.Option<number>,
  basis: ModelSpend["basis"]
): ModelSpend => ({
  tokens: tokens(input),
  listMicros: Option.map(micros, (value) => Micros.make(value)),
  basis,
});

const SPEND: Spend = {
  tokens: tokens(180_000),
  listMicros: Micros.make(1_250_000),
  unpricedTokens: 60_000,
  unpricedModels: ["opencode-go/beam-free"],
  byModel: {
    "claude-bridge/claude-opus-5-5": modelSpend(
      100_000,
      Option.some(1_000_000),
      "list_on_plan"
    ),
    "opencode-go/beam-free": modelSpend(60_000, Option.none(), "unpriced"),
    "opencode-go/qwen3.8-flash": modelSpend(
      20_000,
      Option.some(250_000),
      "metered"
    ),
  },
  compute: Option.none(),
};

const summary = (
  totalTokens: number,
  listMicros: number,
  unpricedTokens: number,
  budget: SpendSummary["budget"]
): SpendSummary => ({
  totalTokens,
  listMicros: Micros.make(listMicros),
  unpricedTokens,
  budget,
});

const USAGE: UsageSnapshot = {
  providers: [
    {
      provider: "claude-bridge",
      reading: "read",
      windows: [
        {
          id: "five_hour",
          label: "Session",
          used: Option.some(0.42),
          resetsAt: Option.none(),
          exhausted: false,
        },
        {
          id: "seven_day",
          label: "Weekly",
          used: Option.none(),
          resetsAt: Option.none(),
          exhausted: false,
        },
      ],
      checkedAt: Option.none(),
    },
    {
      provider: "opencode-go",
      reading: "unsupported",
      windows: [],
      checkedAt: Option.none(),
    },
  ],
};

const threadA = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a0001");

const threadB = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a0002");

const context = (fields: Partial<MetersContext>): MetersContext => ({
  epoch: 1,
  hasClient: true,
  usage: Option.some(USAGE),
  threads: [
    {
      threadId: threadA,
      title: "Port the parser",
      spend: summary(100_000, 1_000_000, 0, "warned"),
    },
    {
      threadId: threadB,
      title: "Free model notes",
      spend: summary(60_000, 0, 60_000, "none"),
    },
  ],
  ...fields,
});

const SETTINGS: ServerSettings = {
  autoSettleDays: 3,
  titleModel: Option.none(),
  bridgeEnabled: true,
  bridgeGenerationCap: 4,
  defaultBudget: { ...DEFAULT_BUDGET, maxTokens: 200_000 },
};

/** Zero as a reading prints it. */
const ZERO = /(?:^|\D)0%|\$0\.00/u;

/** The names of the Commands a step runs. */
const names = (next: UpdateReturn): ReadonlyArray<string> =>
  next.commands.map((command) => command.name);

const FETCH_SPEND = Command.nameOf(FetchSpend);

const FETCH_SETTINGS = Command.nameOf(FetchMetersSettings);

/** Matches text that contains `text`. */
const containing = (text: string): RegExp =>
  new RegExp(text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u");

/** An element with test id `id` whose `data-<name>` is `value`. */
const tagged = (id: string, name: string, value: string) =>
  Locator.and(Locator.testId(id), Locator.attr(`data-${name}`, value));

const threadRow = (threadId: string) =>
  tagged("usage-thread", "thread-id", threadId);

const plan = (provider: string) => tagged("usage-plan", "provider", provider);

const dollars = HtmlLocator.label("Dollars at API list price");

const tokensField = HtmlLocator.label("Tokens");

const saveBudget = HtmlLocator.role("button", { name: "Save budget" });

/** The pending Commands, as each one's name and args. */
const pendingOf = (s: {
  readonly pending: ReadonlyArray<{
    readonly command: { readonly name: string; readonly args: unknown };
  }>;
}): ReadonlyArray<readonly [string, unknown]> =>
  s.pending.map(({ command }) => [command.name, command.args] as const);

/** Mounts the usage page on `fields` and answers its two questions with SPEND and SETTINGS. */
const loadedPage = (fields: Partial<MetersContext>) =>
  Effect.map(HtmlScene.make(UsagePageNoDeps, context(fields)), (s) =>
    s
      .resolve(FetchSpend, Message.ReceivedSpend({ epoch: 1, spend: SPEND }))
      .resolve(
        FetchMetersSettings,
        Message.ReceivedServerSettings({ epoch: 1, settings: SETTINGS })
      )
  );

/** The usage page's model after both sections answered. */
const loaded = (fields: Partial<MetersContext>): Model => {
  const ctx = context(fields);

  const opened = inform(initial, ctx).model;

  const spent = update(
    opened,
    ctx,
    Message.ReceivedSpend({ epoch: 1, spend: SPEND })
  ).model;

  return update(
    spent,
    ctx,
    Message.ReceivedServerSettings({ epoch: 1, settings: SETTINGS })
  ).model;
};

/** The usage page's context with one row at `totalTokens`. */
const row = (totalTokens: number) => ({
  threads: [
    {
      threadId: threadA,
      title: "Port the parser",
      spend: summary(totalTokens, 1_200_000, 0, "within"),
    },
  ],
});

describe("the usage page", () => {
  it("asks the brain for each section once the page opens on a client", () => {
    const offline = inform(initial, context({ hasClient: false }));

    assert.lengthOf(offline.commands, 0);

    const opened = inform(offline.model, context({}));

    assert.deepStrictEqual(names(opened), [FETCH_SPEND, FETCH_SETTINGS]);

    // The same context again asks nothing; new spend on a row asks for the roll-up again.
    const again = inform(
      update(
        opened.model,
        context({}),
        Message.ReceivedSpend({ epoch: 1, spend: SPEND })
      ).model,
      context({})
    );

    assert.lengthOf(again.commands, 0);

    const more = inform(
      again.model,
      context({
        threads: [
          {
            threadId: threadA,
            title: "Port the parser",
            spend: summary(120_000, 1_200_000, 0, "warned"),
          },
        ],
      })
    );

    assert.deepStrictEqual(names(more), [FETCH_SPEND]);

    // A new epoch asks every section again.
    const reconnected = inform(more.model, context({ epoch: 2 }));

    assert.deepStrictEqual(names(reconnected), [FETCH_SPEND, FETCH_SETTINGS]);
  });

  it.effect(
    "asks on mount, and the context Subscription follows the epoch, client and spend",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(UsagePageNoDeps, context({}));

        s.expectExact(FetchSpend, FetchMetersSettings);
        assert.deepStrictEqual(s.subscriptions, [
          "meters-context:1,true,160000",
        ]);

        s.resolve(FetchSpend, Message.ReceivedSpend({ epoch: 1, spend: SPEND }))
          .resolve(
            FetchMetersSettings,
            Message.ReceivedServerSettings({ epoch: 1, settings: SETTINGS })
          )
          .props(context(row(120_000)))
          .subscription(
            "meters-context:1,true,120000",
            Message.ChangedContext()
          )
          .expectExact(FetchSpend)
          .resolve(
            FetchSpend,
            Message.ReceivedSpend({ epoch: 1, spend: SPEND })
          );
      })
  );

  it.effect("never draws an unknown as zero", () =>
    Effect.gen(function* () {
      const s = yield* loadedPage({});

      s.expect(Locator.testId("usage-spend-total"))
        .toHaveText("$1.25 at list price, plus 60k tokens with no price")
        .expect(
          Locator.inside(
            tagged("usage-model", "model", "opencode-go/beam-free"),
            Locator.attr("data-known")
          )
        )
        .toHaveText("No price")
        .expect(
          Locator.inside(
            tagged("usage-model", "model", "opencode-go/beam-free"),
            Locator.attr("data-known")
          )
        )
        .toHaveAttribute("data-known", "false")
        .expect(tagged("usage-model", "model", "claude-bridge/claude-opus-5-5"))
        .toHaveText(containing("$1.00 at API list price"))
        .expect(threadRow(threadB))
        .toHaveText(containing("No price: 60k tokens with no list price"))
        .expect(
          Locator.inside(
            Locator.attr("data-window", "five_hour"),
            Locator.attr("data-reading")
          )
        )
        .toHaveText("42% used")
        .expect(
          Locator.inside(
            Locator.attr("data-window", "seven_day"),
            Locator.attr("data-reading")
          )
        )
        .toHaveText("Unknown")
        .expect(
          Locator.inside(
            Locator.attr("data-window", "seven_day"),
            HtmlLocator.role("meter")
          )
        )
        .toHaveAttribute("aria-valuenow", false)
        .expect(plan("openai-codex"))
        .toHaveAttribute("data-plan-state", "absent")
        .expect(plan("openai-codex"))
        .toHaveText(containing("no Codex subscription"))
        .expect(plan("opencode-go"))
        .toHaveAttribute("data-plan-state", "unsupported")
        .expect(tagged("usage-budget-thread", "thread-id", threadA))
        .toHaveText(containing("Past its warning line"))
        .expect(tagged("usage-budget-thread", "thread-id", threadB))
        .toBeAbsent()
        .expect(Locator.testId("usage-default-budget"))
        .toHaveText(containing("200k tokens"))
        .expect(Locator.testId("usage-default-budget"))
        .toHaveText(containing("No limit"));

      const unknown = s
        .all(Locator.attr("data-known", "false"))
        .map((node) => Locator.textOf(node));

      assert.isAbove(unknown.length, 3);

      for (const words of unknown) {
        assert.notMatch(words, ZERO, `an unknown reads as zero: ${words}`);
      }
    })
  );

  it.effect("reads every plan as unknown before the first frame", () =>
    Effect.gen(function* () {
      const s = yield* loadedPage({ usage: Option.none() });

      s.expect(plan("claude-bridge"))
        .toHaveAttribute("data-plan-state", "waiting")
        .expect(plan("claude-bridge"))
        .toHaveText(containing("Unknown"))
        .expectNone();
    })
  );

  it("keeps one spend roll-up out at a time during a run, and asks again for spend that came meanwhile", () => {
    const opened = inform(initial, context({}));

    const answeredOnce = update(
      opened.model,
      context({}),
      Message.ReceivedSpend({ epoch: 1, spend: SPEND })
    ).model;

    const first = inform(answeredOnce, context(row(120_000)));
    const second = inform(first.model, context(row(150_000)));

    assert.deepStrictEqual(
      [names(first), names(second)],
      [[FETCH_SPEND], []],
      "a second spend.get went out while the first was still out"
    );

    // The first answer is older than the rows: the newer spend is asked for now.
    const answered = update(
      second.model,
      context(row(150_000)),
      Message.ReceivedSpend({ epoch: 1, spend: SPEND })
    );

    assert.deepStrictEqual(names(answered), [FETCH_SPEND]);

    const settled = update(
      answered.model,
      context(row(150_000)),
      Message.ReceivedSpend({ epoch: 1, spend: SPEND })
    );

    assert.lengthOf(settled.commands, 0);
  });

  it("drops an answer from another epoch", () => {
    const opened = inform(initial, context({})).model;

    const stale = update(
      opened,
      context({ epoch: 2 }),
      Message.ReceivedSpend({ epoch: 1, spend: SPEND })
    );

    assert.deepStrictEqual(stale.model, opened);
  });
});

describe("the usage page's budgets (ADR 0047)", () => {
  const DEFAULT_TARGET = BudgetTarget.members[0].make({});

  const threadTarget = BudgetTarget.members[1].make({
    threadId: threadA,
    title: "Port the parser",
  });

  const standing = {
    ...DEFAULT_BUDGET,
    maxListMicros: Micros.make(5_000_000),
    maxTokens: 500_000,
    warnAt: 0.9,
  };

  it.effect(
    "changes the default budget a brief or workflow starts from, in dollars and tokens",
    () =>
      Effect.gen(function* () {
        const saved = {
          ...DEFAULT_BUDGET,
          maxListMicros: Micros.make(5_000_000),
          maxTokens: 200_000,
        };

        const s = yield* loadedPage({});

        s.click(HtmlLocator.role("button", { name: "Change default budget" }))
          .expect(tokensField)
          .toHaveValue("200000")
          .expect(dollars)
          .toHaveValue("")
          .type(dollars, "5")
          .click(saveBudget)
          .expectExact(SaveBudget);

        assert.deepStrictEqual(pendingOf(s), [
          [
            Command.nameOf(SaveBudget),
            { target: DEFAULT_TARGET, budget: saved },
          ],
        ]);

        s.resolve(
          SaveBudget,
          Message.SavedBudget({
            target: DEFAULT_TARGET,
            budget: saved,
            settings: Option.some({ ...SETTINGS, defaultBudget: saved }),
          })
        )
          .expect(Locator.testId("usage-default-budget"))
          .toHaveText(containing("$5.00 at list price"))
          .expect(Locator.testId("usage-budget-form"))
          .toBeAbsent()
          .expect(Locator.testId("usage-budget-saved"))
          .toHaveText(containing("Default budget saved"))
          .expectNone();
      })
  );

  it.effect(
    "sets a thread's own budget from its row, through budget.declare",
    () =>
      Effect.gen(function* () {
        const budget = { ...DEFAULT_BUDGET, maxTokens: 300_000 };

        const s = yield* loadedPage({});

        s.click(
          Locator.inside(
            threadRow(threadA),
            HtmlLocator.role("button", { name: "Set budget" })
          )
        )
          .resolve(
            FetchThreadBudget,
            Message.ReceivedThreadBudget({
              threadId: threadA,
              budget: Option.none(),
            })
          )
          .type(tokensField, "300000")
          .click(saveBudget)
          .expectExact(SaveBudget);

        assert.deepStrictEqual(pendingOf(s), [
          [Command.nameOf(SaveBudget), { target: threadTarget, budget }],
        ]);

        s.resolve(
          SaveBudget,
          Message.SavedBudget({
            target: threadTarget,
            budget,
            settings: Option.none(),
          })
        )
          .expect(Locator.testId("usage-budget-saved"))
          .toHaveText(containing("Budget set for Port the parser"))
          .expectNone();
      })
  );

  it.effect("saves nothing that is not a budget, and says why", () =>
    Effect.gen(function* () {
      const s = yield* loadedPage({});

      s.click(HtmlLocator.role("button", { name: "Change default budget" }))
        .type(dollars, "lots")
        .click(saveBudget)
        .expect(Locator.testId("usage-budget-form-hint"))
        .toHaveText(containing("Dollars must be an amount above zero"))
        .expectNone();
    })
  );

  it.effect(
    "fills a thread's form from the line it stands at, so a save keeps the limits left alone",
    () =>
      Effect.gen(function* () {
        const raised = { ...standing, maxListMicros: Micros.make(10_000_000) };

        const s = yield* loadedPage({});

        s.click(
          Locator.inside(
            threadRow(threadA),
            HtmlLocator.role("button", { name: "Set budget" })
          )
        ).expectExact(FetchThreadBudget);

        assert.deepStrictEqual(pendingOf(s), [
          [Command.nameOf(FetchThreadBudget), { threadId: threadA }],
        ]);

        // Nothing can be saved over a line not read yet.
        s.expect(saveBudget)
          .toHaveAttribute("aria-disabled", "true")
          .expect(Locator.testId("usage-budget-form-hint"))
          .toHaveText(containing("Reading"))
          .resolve(
            FetchThreadBudget,
            Message.ReceivedThreadBudget({
              threadId: threadA,
              budget: Option.some(standing),
            })
          )
          .expect(dollars)
          .toHaveValue("5.00")
          .expect(tokensField)
          .toHaveValue("500000")
          .type(dollars, "10")
          .click(saveBudget)
          .expectExact(SaveBudget);

        assert.deepStrictEqual(pendingOf(s), [
          [
            Command.nameOf(SaveBudget),
            { target: threadTarget, budget: raised },
          ],
        ]);

        s.resolve(
          SaveBudget,
          Message.SavedBudget({
            target: threadTarget,
            budget: raised,
            settings: Option.none(),
          })
        )
          .expect(Locator.testId("usage-budget-saved"))
          .toHaveText(containing("Budget set for Port the parser"))
          .expectNone();
      })
  );

  it.effect(
    "says a thread's budget was removed when the save names no limit",
    () =>
      Effect.gen(function* () {
        const removed = { ...standing, maxListMicros: null, maxTokens: null };

        const s = yield* loadedPage({});

        s.click(
          Locator.inside(
            threadRow(threadA),
            HtmlLocator.role("button", { name: "Set budget" })
          )
        )
          .resolve(
            FetchThreadBudget,
            Message.ReceivedThreadBudget({
              threadId: threadA,
              budget: Option.some(standing),
            })
          )
          .type(dollars, "")
          .type(tokensField, "")
          .click(saveBudget)
          .expectExact(SaveBudget);

        assert.deepStrictEqual(pendingOf(s), [
          [
            Command.nameOf(SaveBudget),
            { target: threadTarget, budget: removed },
          ],
        ]);

        s.resolve(
          SaveBudget,
          Message.SavedBudget({
            target: threadTarget,
            budget: removed,
            settings: Option.none(),
          })
        )
          .expect(Locator.testId("usage-budget-saved"))
          .toHaveText(containing("Budget removed for Port the parser"))
          .expect(Locator.testId("usage-budget-saved"))
          .toHaveText(/^(?!.*At its line)/u)
          .expectNone();
      })
  );

  it.effect(
    "keeps a thread's form closed to saves when its line could not be read",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedPage({});

        s.click(
          Locator.inside(
            threadRow(threadA),
            HtmlLocator.role("button", { name: "Set budget" })
          )
        )
          .resolve(
            FetchThreadBudget,
            Message.FailedThreadBudget({
              threadId: threadA,
              message: "The brain is restarting.",
            })
          )
          .expect(Locator.testId("usage-budget-form-hint"))
          .toHaveText(containing("The brain is restarting."))
          .expect(saveBudget)
          .toHaveAttribute("aria-disabled", "true")
          .expectNone();
      })
  );

  it("keeps the form whose save is out, and lands each answer only on its own form", () => {
    const ctx = context({});

    const threadBTarget = BudgetTarget.members[1].make({
      threadId: threadB,
      title: "Free model notes",
    });

    const budget = { ...DEFAULT_BUDGET, maxTokens: 300_000 };

    const opened = update(
      loaded({}),
      ctx,
      Message.ClickedEditBudget({ target: threadTarget })
    ).model;

    const read = update(
      opened,
      ctx,
      Message.ReceivedThreadBudget({ threadId: threadA, budget: Option.none() })
    ).model;

    const typed = update(
      read,
      ctx,
      Message.ChangedBudgetTokens({ value: "300000" })
    ).model;

    const saving = update(typed, ctx, Message.ClickedSaveBudget());

    assert.deepStrictEqual(names(saving), [Command.nameOf(SaveBudget)]);

    // Another row's Set budget, and Cancel, wait for the save's answer.
    const other = update(
      saving.model,
      ctx,
      Message.ClickedEditBudget({ target: threadBTarget })
    );

    const cancelled = update(other.model, ctx, Message.ClickedCancelBudget());

    assert.lengthOf(other.commands, 0);
    assert.deepStrictEqual(
      Option.map(cancelled.model.form, (form) => form.target),
      Option.some(threadTarget)
    );

    // An answer for another form never closes this one or writes its error here.
    const stray = update(
      cancelled.model,
      ctx,
      Message.FailedSaveBudget({
        target: threadBTarget,
        message: "Not this one.",
      })
    ).model;

    assert.deepStrictEqual(
      Option.map(stray.form, (form) => [form.saving, form.error]),
      Option.some([true, Option.none()])
    );

    const strayed = update(
      stray,
      ctx,
      Message.SavedBudget({
        target: threadBTarget,
        budget,
        settings: Option.none(),
      })
    ).model;

    assert.isTrue(Option.isSome(strayed.form));

    const landed = update(
      strayed,
      ctx,
      Message.SavedBudget({
        target: threadTarget,
        budget,
        settings: Option.none(),
      })
    ).model;

    assert.isTrue(Option.isNone(landed.form));
    assert.isTrue(
      Option.exists(landed.saved, (text) => text.includes("Port the parser"))
    );
  });
});
