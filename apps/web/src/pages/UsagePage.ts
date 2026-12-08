import { BRAIN_KEY, ThreadId } from "@cairn/domain/Ids";
import type { PlanWindow, SpendBasis } from "@cairn/domain/Types";
import type {
  BasisTotal,
  ProviderUsage,
  ThreadSpend,
  WorkflowSpend,
} from "@cairn/domain/views/UsagePageView";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  budgetRequestOf,
  budgetText,
  commandFailureText,
  dollarsOfMicros,
  microsOfDollars,
  moneyOf,
  NO_SETTINGS_CHANGE,
  planUsedText,
  spentText,
  timeText,
  titleOr,
  tokensOf,
} from "../features/Describe.ts";
import { Button, buttonDefaults } from "../kit/Button.ts";
import { TYPE, WEIGHT_MEDIUM, WEIGHT_STRONG } from "../kit/Classes.ts";
import { fieldDefaults, TextField } from "../kit/Field.ts";
import { CairnUi } from "../queries/CairnUi.ts";

export const UsagePageMessage = UiSchema.TaggedEnum({
  ClickedEditBudget: { threadId: ThreadId },
  UpdatedBudget: { text: Schema.String },
  CancelledBudget: {},
  ClickedSaveBudget: {},
  UpdatedDefaultBudget: { text: Schema.String },
  ClickedSaveDefault: {},
  Saved: { notice: Schema.String },
  Failed: { reason: Schema.String },
});

export type UsagePageMessage = typeof UsagePageMessage.Type;

export const UsagePageModel = Schema.Struct({
  editing: Schema.Option(ThreadId),
  budget: Schema.String,
  defaultBudget: Schema.String,
  notice: Schema.Option(Schema.String),
  error: Schema.Option(Schema.String),
});

export type UsagePageModel = typeof UsagePageModel.Type;

const UsagePageDef = Html.component({
  name: "UsagePage",
  model: UsagePageModel,
  message: UsagePageMessage,
  queries: {
    usage: {
      query: CairnUi.UsagePageView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
});

const saved = (notice: string) => ({
  onSuccess: () => UsagePageMessage.Saved({ notice }),
  onFailure: (failure: Parameters<typeof commandFailureText>[0]) =>
    UsagePageMessage.Failed({ reason: commandFailureText(failure) }),
});

const BUDGET_HELP = "Write a dollar amount, such as 12.50.";

const handleSaveBudget = UsagePageDef.update("ClickedSaveBudget", ($) => {
  const result = $.queries.usage;

  if (Option.isNone($.model.editing) || !AsyncResult.isSuccess(result)) {
    return $.model;
  }

  const threadId = $.model.editing.value;
  const micros = microsOfDollars($.model.budget);
  const spend = Option.flatMap(result.value.state, (page) =>
    Option.fromNullishOr(
      page.threads.find((thread) => thread.threadId === threadId)
    )
  );

  if (Option.isNone(micros) || Option.isNone(spend)) {
    return $.evolve({ error: Option.some(BUDGET_HELP) });
  }

  return $.evolve({ editing: Option.none(), error: Option.none() }).run(
    CairnUi.SetBudget.make({
      input: {
        threadId,
        budget: {
          ...budgetRequestOf(spend.value.budget),
          maxListMicros: Option.some(micros.value),
        },
      },
    }).pipe(Command.match(saved("Budget saved.")))
  );
});

const handleSaveDefault = UsagePageDef.update("ClickedSaveDefault", ($) => {
  const result = $.queries.usage;
  const micros = microsOfDollars($.model.defaultBudget);

  if (!AsyncResult.isSuccess(result)) {
    return $.model;
  }

  if (Option.isNone(micros)) {
    return $.evolve({ error: Option.some(BUDGET_HELP) });
  }

  const current = Option.match(result.value.state, {
    onNone: () => ({
      maxListMicros: Option.none(),
      maxTokens: Option.none(),
      warnPercent: 80,
    }),
    onSome: (page) => budgetRequestOf(page.defaultBudget),
  });

  return $.evolve({ error: Option.none() }).run(
    CairnUi.UpdateSettings.make({
      input: {
        ...NO_SETTINGS_CHANGE,
        defaultBudget: Option.some({
          ...current,
          maxListMicros: Option.some(micros.value),
        }),
      },
    }).pipe(Command.match(saved("Default budget saved.")))
  );
});

const BASIS_WORD: Readonly<Record<SpendBasis, string>> = {
  list_on_plan: "On a plan (list price)",
  metered: "Metered",
  unpriced: "Unpriced",
};

const sectionClass =
  "flex flex-col gap-(--space-3) border-t border-stroke-1 pt-6 first-of-type:border-t-0 first-of-type:pt-0";

const headingOf = (h: Html.H<UsagePageMessage>, text: string) =>
  h.h2
    .class("tracking-[-0.01em] text-ink-1", TYPE.title, WEIGHT_STRONG)
    .children(text);

const cellClass = "py-2.5 pe-3 text-start";

const ledgerTable = (
  h: Html.H<UsagePageMessage>,
  ledger: ReadonlyArray<BasisTotal>
) =>
  h.table
    .attr("aria-label", "Ledger")
    .class("w-full", TYPE.ui)
    .children(
      h.thead.children(
        h.tr
          .class("text-ink-3")
          .children(
            h.th.class(cellClass).children("Basis"),
            h.th.class(cellClass).children("Tokens"),
            h.th.class(cellClass).children("List price"),
            h.th.class(cellClass).children("Unpriced tokens")
          )
      ),
      h.tbody.children(
        ledger.map((line) =>
          h.tr
            .key(line.basis)
            .attr("data-basis", line.basis)
            .class("border-t border-stroke-1 tabular-nums")
            .children(
              h.td.class(cellClass).children(BASIS_WORD[line.basis]),
              h.td.class(cellClass).children(tokensOf(line.tokens)),
              h.td
                .class(cellClass)
                .children(
                  line.basis === "unpriced"
                    ? "Unknown"
                    : moneyOf(line.listMicros)
                ),
              h.td.class(cellClass).children(tokensOf(line.unpricedTokens))
            )
        )
      )
    );

const windowLine = (h: Html.H<UsagePageMessage>, window: PlanWindow) =>
  h.li
    .key(window.id)
    .attrs({
      "data-slot": "plan-window",
      "data-window": window.id,
      "data-known": Option.isSome(window.used) ? "true" : "false",
    })
    .class(
      "flex flex-col gap-2 rounded-(--radius-medium) bg-select-1 px-3.5 py-3",
      TYPE.ui
    )
    .children(
      h.div
        .class("flex flex-wrap items-center gap-(--space-2)")
        .children(
          h.span.class("min-w-0 flex-1 text-ink-2").children(window.label),
          h.span
            .class(
              "font-(family-name:--font-code) tabular-nums",
              WEIGHT_MEDIUM,
              window.exhausted ? "text-tone-failed" : "text-ink-1"
            )
            .children(window.exhausted ? "Used up" : planUsedText(window.used)),
          Option.isSome(window.resetsAt) &&
            h.span
              .class("text-ink-3", TYPE.small)
              .children(`Resets ${timeText(window.resetsAt.value)}`)
        ),
      Option.isSome(window.used) &&
        h.div
          .attr("aria-hidden", "true")
          .class(
            "h-1.5 w-full overflow-hidden rounded-(--radius-round) bg-select-2"
          )
          .children(
            h.div
              .class(
                "h-full rounded-(--radius-round)",
                window.exhausted ? "bg-tone-failed" : "bg-tone-working"
              )
              .style({
                width: `${String(Math.min(100, Math.max(0, Math.round(window.used.value * 100))))}%`,
              })
          )
    );

const providerBlock = (h: Html.H<UsagePageMessage>, provider: ProviderUsage) =>
  h.li
    .key(provider.accountId)
    .attr("data-account", provider.accountId)
    .class("flex flex-col gap-(--space-2)")
    .children(
      h.h3
        .class("text-ink-1", TYPE.ui, WEIGHT_MEDIUM)
        .children(provider.label, provider.connected ? "" : " (disconnected)"),
      provider.usageReading === "read" && provider.planWindows.length > 0
        ? h.ul
            .attr("aria-label", `${provider.label} plan windows`)
            .class("flex flex-col gap-(--space-1)")
            .children(
              provider.planWindows.map((window) => windowLine(h, window))
            )
        : h.p
            .class("text-ink-3", TYPE.small)
            .children(
              provider.usageReading === "unsupported"
                ? "This provider does not report plan usage. Share used: Unknown."
                : "Plan usage could not be read. Share used: Unknown."
            )
    );

const threadLine = (
  h: Html.H<UsagePageMessage>,
  model: UsagePageModel,
  thread: ThreadSpend,
  busy: boolean
) => {
  const editing = Option.exists(model.editing, (id) => id === thread.threadId);

  return h.li
    .key(thread.threadId)
    .attr("data-thread", thread.threadId)
    .class(
      "flex flex-wrap items-center gap-(--space-2) border-t border-stroke-1 py-(--space-2)",
      TYPE.ui
    )
    .children(
      h.span
        .class("min-w-0 flex-1 truncate text-ink-1")
        .children(titleOr(thread.title, thread.threadId)),
      h.span
        .class("text-ink-2 tabular-nums", TYPE.small)
        .children(`${spentText(thread.spent)} of ${budgetText(thread.budget)}`),
      editing
        ? h.form
            .attr("role", "group")
            .attr("aria-label", "Budget")
            .class("flex items-end gap-(--space-2)")
            .on("submit", UsagePageMessage.ClickedSaveBudget())
            .children(
              TextField(h, {
                ...fieldDefaults(
                  `budget-${thread.threadId}`,
                  "Budget ($)",
                  model.budget,
                  (text) => UsagePageMessage.UpdatedBudget({ text })
                ),
                placeholder: Option.some(
                  dollarsOfMicros(thread.budget.maxListMicros)
                ),
              }),
              h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
              Button(
                h,
                {
                  ...buttonDefaults<UsagePageMessage>(),
                  size: "small",
                  variant: "ghost",
                  onPress: Option.some(UsagePageMessage.CancelledBudget()),
                },
                ["Cancel"]
              ),
              Button(
                h,
                {
                  ...buttonDefaults<UsagePageMessage>(),
                  size: "small",
                  variant: "primary",
                  isBusy: busy,
                  onPress: Option.some(UsagePageMessage.ClickedSaveBudget()),
                },
                ["Save budget"]
              )
            )
        : Button(
            h,
            {
              ...buttonDefaults<UsagePageMessage>(),
              size: "small",
              variant: "ghost",
              label: Option.some(
                `Set budget for ${titleOr(thread.title, thread.threadId)}`
              ),
              onPress: Option.some(
                UsagePageMessage.ClickedEditBudget({
                  threadId: thread.threadId,
                })
              ),
            },
            ["Set budget"]
          )
    );
};

const workflowLine = (h: Html.H<UsagePageMessage>, workflow: WorkflowSpend) =>
  h.li
    .key(workflow.workflowId)
    .attr("data-workflow", workflow.workflowId)
    .class(
      "flex flex-wrap items-center gap-(--space-2) border-t border-stroke-1 py-(--space-2)",
      TYPE.ui
    )
    .children(
      h.span
        .class("min-w-0 flex-1 truncate text-ink-1")
        .children(workflow.name),
      h.span.class("text-ink-3", TYPE.small).children(workflow.status),
      h.span
        .class("text-ink-2 tabular-nums", TYPE.small)
        .children(
          `${spentText(workflow.spent)} of ${budgetText(workflow.budget)}`
        )
    );

export const UsagePageNoDeps = UsagePageDef.make({
  init: () => ({
    editing: Option.none(),
    budget: "",
    defaultBudget: "",
    notice: Option.none(),
    error: Option.none(),
  }),
  update: {
    ClickedEditBudget: ($, { threadId }) =>
      $.evolve({
        editing: Option.some(threadId),
        budget: "",
        notice: Option.none(),
      }),
    UpdatedBudget: ($, { text }) =>
      $.evolve({ budget: text, notice: Option.none() }),
    CancelledBudget: ($) =>
      $.evolve({ editing: Option.none(), error: Option.none() }),
    ClickedSaveBudget: handleSaveBudget,
    UpdatedDefaultBudget: ($, { text }) =>
      $.evolve({ defaultBudget: text, notice: Option.none() }),
    ClickedSaveDefault: handleSaveDefault,
    Saved: ($, { notice }) =>
      $.evolve({ notice: Option.some(notice), error: Option.none() }),
    Failed: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) => {
    const busy =
      h.isRunning(CairnUi.SetBudget) || h.isRunning(CairnUi.UpdateSettings);

    return h.main
      .attrs({ "data-slot": "usage-page", "aria-label": "Usage" })
      .class(
        "mx-auto flex w-full max-w-3xl flex-col gap-(--space-4) overflow-y-auto px-(--space-4) py-(--space-6)"
      )
      .children(
        h.h1.class("text-ink-1", TYPE.title, WEIGHT_STRONG).children("Usage"),
        Option.isSome(model.notice) &&
          h.p
            .attr("role", "status")
            .class("text-tone-done", TYPE.small)
            .children(model.notice.value),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed", TYPE.small)
            .children(model.error.value),
        AsyncResult.match(h.queries.usage, {
          onInitial: () => h.p.class("text-ink-3").children("Reading usage"),
          onFailure: () =>
            h.p
              .attr("role", "alert")
              .class("text-tone-failed")
              .children("Usage could not be read."),
          onSuccess: ({ value }) =>
            Option.match(value.state, {
              onNone: () =>
                h.p.class("text-ink-3").children("Nothing spent yet."),
              onSome: (page) =>
                h.div.class("flex flex-col gap-(--space-4)").children(
                  h.section
                    .attr("aria-label", "Ledger")
                    .class(sectionClass)
                    .children(
                      headingOf(h, "Ledger"),
                      ledgerTable(h, page.ledger)
                    ),
                  h.section
                    .attr("aria-label", "Plan windows")
                    .class(sectionClass)
                    .children(
                      headingOf(h, "Plan windows"),
                      page.providers.length === 0
                        ? h.p
                            .class("text-ink-3", TYPE.small)
                            .children("No providers connected.")
                        : h.ul
                            .class("flex flex-col gap-(--space-3)")
                            .children(
                              page.providers.map((provider) =>
                                providerBlock(h, provider)
                              )
                            )
                    ),
                  h.section
                    .attr("aria-label", "Threads")
                    .class(sectionClass)
                    .children(
                      headingOf(h, "Threads"),
                      h.ul.children(
                        page.threads.map((thread) =>
                          threadLine(h, model, thread, busy)
                        )
                      )
                    ),
                  h.section
                    .attr("aria-label", "Workflows")
                    .class(sectionClass)
                    .children(
                      headingOf(h, "Workflows"),
                      page.workflows.length === 0
                        ? h.p
                            .class("text-ink-3", TYPE.small)
                            .children("No workflows yet.")
                        : h.ul.children(
                            page.workflows.map((workflow) =>
                              workflowLine(h, workflow)
                            )
                          )
                    ),
                  h.section
                    .attr("aria-label", "Default budget")
                    .class(sectionClass)
                    .children(
                      headingOf(h, "Default budget"),
                      h.p
                        .class("text-ink-2", TYPE.small)
                        .children(
                          `New threads start with ${budgetText(page.defaultBudget)}.`
                        ),
                      h.form
                        .class("flex items-end gap-(--space-2)")
                        .on("submit", UsagePageMessage.ClickedSaveDefault())
                        .children(
                          TextField(h, {
                            ...fieldDefaults(
                              "default-budget",
                              "Default budget ($)",
                              model.defaultBudget,
                              (text) =>
                                UsagePageMessage.UpdatedDefaultBudget({ text })
                            ),
                            placeholder: Option.some(
                              dollarsOfMicros(page.defaultBudget.maxListMicros)
                            ),
                          }),
                          h.input.attrs({
                            type: "submit",
                            hidden: "",
                            tabindex: "-1",
                          }),
                          Button(
                            h,
                            {
                              ...buttonDefaults<UsagePageMessage>(),
                              variant: "primary",
                              isBusy: busy,
                              onPress: Option.some(
                                UsagePageMessage.ClickedSaveDefault()
                              ),
                            },
                            ["Save default"]
                          )
                        )
                    )
                ),
            }),
        })
      );
  },
});
