// The usage page (plan wave 6, 6G; surfaces note S9, models note M10): the
// spend ledger (the whole roll-up by model, then each thread with spend recorded), the plan windows
// of each plan Cairn knows (Claude on the bridge, Codex, OpenCode Go, and any other the brain
// reads), and the budgets (the default a brief or launch starts from, then each thread with one).
// The default changes in place (Change default budget), and each thread with spend recorded takes a
// budget of its own from its row (Set budget, `budget.declare`; ADR 0047), both in dollars at list
// price and tokens. A thread's form opens filled with the line the thread stands at, and takes no
// typing or save until that line is read.
// Unknown is never drawn as zero: an unpriced model reads "No price" with its tokens, an unread
// window reads Unknown on a hatched track, Codex with no login says so in place of its windows,
// and a thread with no spend recorded is not listed. Every reading carries `data-known`, which the
// `meters` judge reads beside its words.
//
// This module is the usage page component, `UsagePageComponent`, and its own chunk: the root loads
// it with `Component.lazy` (`page/Chunks.ts`), so nothing in the entry imports it statically. Its
// props are the root's context (`MetersContext`); a change to the epoch, the client or the rows'
// spend reaches `update` through the keyed `meters-context` Subscription.

import {
  budgetLinesOf,
  budgetWordOf,
  modelLinesOf,
  otherPlanProviders,
  PLAN_PROVIDERS,
  planStateOf,
  spendFigureOf,
  summaryFigureOf,
  windowPercentOf,
} from "@cairn/client-logic/Meters";
import type { PlanState, SpendFigure } from "@cairn/client-logic/Meters";
import type { Spend } from "@cairn/protocol/Spend";
import type { PlanWindow } from "@cairn/protocol/Usage";
import { Match, Option, Predicate, Stream } from "effect";
import { Component, Subscription } from "effect/ui";
import { Html } from "effect/ui/html";

import * as AsyncData from "../AsyncData.ts";
import { threadHref } from "../Route.ts";
import { formatDayTime } from "../settings/Time.ts";
import { button, buttonDefaults } from "../ui/Button.ts";
import { card, recordLines } from "../ui/Card.ts";
import type { Child } from "../ui/Child.ts";
import { TYPE, WEIGHT_MEDIUM, WEIGHT_STRONG } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { fieldDefaults, inputField } from "../ui/Field.ts";
import { markOfTone } from "../ui/Glyph.ts";
import { meter } from "../ui/Meter.ts";
import { statusChip } from "../ui/StatusChip.ts";
import { metersCommandLayers } from "./Command.ts";
import { Message } from "./Message.ts";
import { BudgetTarget, initial, MetersContext, Model } from "./Model.ts";
import type { BudgetForm, MeteredThread } from "./Model.ts";
import { inform, rowTokens, update } from "./Update.ts";

type H = Html.H<Message>;

/** The default budget's form target. */
const DEFAULT_TARGET = BudgetTarget.members[0].make({});

/** A reading's words, marked known or unknown for the judge. */
const reading = (h: H, known: boolean, text: string, extra = "") =>
  h.span
    .attr("data-meter-reading", "")
    .attr("data-known", known ? "true" : "false")
    .class(
      classNames(
        "min-w-0 break-words tabular-nums",
        known ? "text-ink-1" : "text-ink-3 italic",
        extra
      )
    )
    .children(text);

const quiet = (h: H, text: string) =>
  h.p.class(classNames("text-ink-2", TYPE.ui)).children(text);

/** A section's answer while it loads or after it failed, or its body. */
const remoteBody = <A>(
  h: H,
  data: AsyncData.AsyncData<A, string>,
  what: string,
  body: (value: A) => ReadonlyArray<Child<Message>>
): ReadonlyArray<Child<Message>> =>
  AsyncData.matchData<A, string, ReadonlyArray<Child<Message>>>(data, {
    onData: (value) => body(value),
    onIdle: () => [reading(h, false, `Reading ${what}...`)],
    onLoading: () => [reading(h, false, `Reading ${what}...`)],
    onFailure: (error) => [
      reading(h, false, `${what} unknown: ${error}`),
      button(
        h,
        {
          ...buttonDefaults<Message>(),
          size: "small",
          onClick: Option.some(Message.ClickedRetry()),
          attributes: { "data-action": "meters-retry" },
        },
        ["Try again"]
      ),
    ],
  });

const figureLine = (h: H, figure: SpendFigure, strong = false) =>
  reading(
    h,
    true,
    figure.text,
    strong ? classNames(TYPE.body, WEIGHT_STRONG) : TYPE.ui
  );

const listRow = (
  h: H,
  attributes: Html.Attributes,
  label: Child<Message>,
  value: Child<Message>
) =>
  h.li
    .attrs(attributes)
    .class(
      "flex min-w-0 flex-col gap-(--space-0-5) border-t border-stroke-1 py-(--space-2) first:border-t-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-(--space-3)"
    )
    .children(label, value);

const listLabel = (h: H, text: string) =>
  h.span
    .class(classNames("min-w-0 break-all text-ink-2", TYPE.ui, WEIGHT_MEDIUM))
    .children(text);

const ledgerBody = (h: H, spend: Spend): ReadonlyArray<Child<Message>> => {
  const lines = modelLinesOf(spend);

  return [
    h.div
      .attr("data-testid", "usage-spend-total")
      .children(figureLine(h, spendFigureOf(spend), true)),
    lines.length === 0
      ? quiet(h, "No model has spent anything yet.")
      : h.ul
          .attr("aria-label", "Spend by model")
          .class("flex flex-col")
          .children(
            lines.map((line) =>
              listRow(
                h,
                {
                  "data-testid": "usage-model",
                  "data-model": line.model,
                  "data-priced": line.priced ? "true" : "false",
                },
                listLabel(h, line.model),
                h.span
                  .class("flex min-w-0 flex-col sm:items-end")
                  .children(
                    reading(h, line.priced, line.price, TYPE.ui),
                    h.span
                      .class(classNames("text-ink-3 tabular-nums", TYPE.small))
                      .children(line.tokens)
                  )
              ).key(line.model)
            )
          ),
  ];
};

/** A target's key: `default`, or `thread-<id>`. */
const targetKey = (target: BudgetTarget): string =>
  Predicate.isTagged(target, "Thread")
    ? `thread-${target.threadId}`
    : "default";

/** Whether the open form sets `target`. */
const formIsFor = (model: Model, target: BudgetTarget): boolean =>
  Option.exists(
    model.form,
    (form) => targetKey(form.target) === targetKey(target)
  );

/** A form's hint: while its line is read, what it is waiting for; otherwise `hint`. */
const formHint = (form: BudgetForm, hint: string): string =>
  form.line === "reading" ? "Reading this thread's budget..." : hint;

/**
 * A budget form (ADR 0047): dollars at list price and tokens, both empty for no limit, then Save
 * and Cancel; the last save's error in place of its hint. Only a form filled from its line takes
 * typing or a save.
 */
const budgetFormView = (h: H, form: BudgetForm, hint: string) => {
  const id = targetKey(form.target);
  const closed = form.saving || form.line !== "read";

  return h.div
    .attr("data-testid", "usage-budget-form")
    .class(
      "flex min-w-0 flex-col gap-(--space-2) rounded-(--radius-small) border border-stroke-1 bg-surface-sunken p-(--space-3)"
    )
    .children(
      h.div.class("grid min-w-0 gap-(--space-2) sm:grid-cols-2").children(
        inputField(
          h,
          {
            ...fieldDefaults<Message>(
              `usage-budget-dollars-${id}`,
              "Dollars at API list price"
            ),
            isDisabled: closed,
          },
          {
            value: form.dollars,
            placeholder: Option.some("No limit"),
            onInput: Option.some((value: string) =>
              Message.ChangedBudgetDollars({ value })
            ),
          }
        ),
        inputField(
          h,
          {
            ...fieldDefaults<Message>(`usage-budget-tokens-${id}`, "Tokens"),
            isDisabled: closed,
          },
          {
            value: form.tokens,
            placeholder: Option.some("No limit"),
            onInput: Option.some((value: string) =>
              Message.ChangedBudgetTokens({ value })
            ),
          }
        )
      ),
      h.p
        .attr("data-testid", "usage-budget-form-hint")
        .class(
          classNames(
            Option.isSome(form.error) ? "text-tone-failed" : "text-ink-2",
            TYPE.small
          )
        )
        .children(Option.getOrElse(form.error, () => formHint(form, hint))),
      h.div.class("flex flex-wrap justify-end gap-(--space-2)").children(
        button(
          h,
          {
            ...buttonDefaults<Message>(),
            variant: "ghost",
            size: "small",
            onClick: Option.some(Message.ClickedCancelBudget()),
            isDisabled: form.saving,
            attributes: { "data-action": "cancel-budget" },
          },
          ["Cancel"]
        ),
        button(
          h,
          {
            ...buttonDefaults<Message>(),
            variant: "primary",
            size: "small",
            onClick: Option.some(Message.ClickedSaveBudget()),
            isDisabled: form.line !== "read",
            isBusy: form.saving,
            attributes: { "data-action": "save-budget" },
          },
          ["Save budget"]
        )
      )
    );
};

/** The button that opens a budget form, while no form is open for its target. */
const editBudgetButton = (
  h: H,
  target: BudgetTarget,
  action: string,
  label: string
) =>
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: "ghost",
      size: "small",
      onClick: Option.some(Message.ClickedEditBudget({ target })),
      attributes: { "data-action": action },
    },
    [label]
  );

const threadLedger = (
  model: Model,
  h: H,
  threads: ReadonlyArray<MeteredThread>
): ReadonlyArray<Child<Message>> =>
  threads.length === 0
    ? [quiet(h, "No thread has spend recorded yet.")]
    : [
        h.ul
          .attr("aria-label", "Spend by thread")
          .class("flex flex-col")
          .children(
            threads.flatMap((thread) => {
              const target = BudgetTarget.members[1].make({
                threadId: thread.threadId,
                title: thread.title,
              });

              const open = Option.filter(model.form, () =>
                formIsFor(model, target)
              );

              return [
                listRow(
                  h,
                  {
                    "data-testid": "usage-thread",
                    "data-thread-id": thread.threadId,
                  },
                  h.a
                    .attr("href", threadHref(thread.threadId))
                    .class(
                      classNames(
                        "min-w-0 break-words text-ink-1 underline-offset-4 hover:underline",
                        TYPE.ui,
                        WEIGHT_MEDIUM
                      )
                    )
                    .children(thread.title),
                  h.span
                    .class(
                      "flex min-w-0 flex-wrap items-center gap-(--space-2) sm:justify-end"
                    )
                    .children(
                      figureLine(h, summaryFigureOf(thread.spend)),
                      Option.isNone(open) &&
                        editBudgetButton(
                          h,
                          target,
                          "set-thread-budget",
                          "Set budget"
                        )
                    )
                ).key(`row-${thread.threadId}`),
                ...Option.toArray(
                  Option.map(open, (form) =>
                    h.li
                      .key(`form-${thread.threadId}`)
                      .class("pb-(--space-2)")
                      .children(
                        budgetFormView(
                          h,
                          form,
                          "This thread's own budget, filled with the line it stands at: at its line it and its subagents stop, and a raise is asked. Leave both empty to remove it."
                        )
                      )
                  )
                ),
              ];
            })
          ),
      ];

const spendSection = (model: Model, context: MetersContext, h: H) =>
  card(
    h,
    {
      tone: "neutral",
      title: "Spend ledger",
      aside: [],
      body: [
        h.div
          .class("flex flex-col gap-(--space-3)")
          .children(
            h.p
              .class(classNames("text-ink-3", TYPE.small))
              .children(
                "Dollars are API list prices. A plan (Claude Code, OpenCode Go) bills nothing per token, so its figure is what the same tokens would cost on the API."
              ),
            ...remoteBody(h, model.spend, "Spend", (spend) =>
              ledgerBody(h, spend)
            ),
            h.h4
              .class(classNames("text-ink-1", TYPE.ui, WEIGHT_STRONG))
              .children("By thread"),
            ...threadLedger(model, h, context.threads)
          ),
      ],
      actions: [],
    },
    { "data-testid": "usage-spend" }
  );

const windowMeter = (h: H, window: PlanWindow) => {
  const percent = windowPercentOf(window);

  const resets = Option.match(window.resetsAt, {
    onNone: () => "",
    onSome: (at) => `, resets ${formatDayTime(at)}`,
  });

  return h.div
    .key(window.id)
    .attr("data-window", window.id)
    .attr("data-known", Option.isSome(percent) ? "true" : "false")
    .children(
      meter(h, window.label, {
        value: percent,
        max: 100,
        warnAt: 0.75,
        // Read only while the value is known; an unknown reading shows the meter's own word.
        text: window.exhausted
          ? `Limited${resets}`
          : Option.match(percent, {
              onNone: () => "",
              onSome: (used) => `${String(used)}% used${resets}`,
            }),
      })
    );
};

const planBody = (h: H, state: PlanState): ReadonlyArray<Child<Message>> =>
  Match.value(state).pipe(
    Match.discriminatorsExhaustive("kind")({
      waiting: () => [
        reading(h, false, "Unknown: no reading has arrived yet."),
      ],
      absent: ({ why }) => [reading(h, false, why)],
      unreadable: () => [
        reading(
          h,
          false,
          "Unknown: the last reading failed or changed shape, so its windows are not shown."
        ),
      ],
      unsupported: () => [
        reading(h, false, "This plan publishes no windows Cairn can read."),
      ],
      read: ({ windows }) =>
        windows.length === 0
          ? [reading(h, false, "Read, but it reported no windows.")]
          : windows.map((window) => windowMeter(h, window)),
    })
  );

const planCard = (h: H, provider: string, name: string, state: PlanState) =>
  h.section
    .key(provider)
    .attr("data-testid", "usage-plan")
    .attr("data-provider", provider)
    .attr("data-plan-state", state.kind)
    .class(
      "flex min-w-0 flex-col gap-(--space-2) rounded-(--radius-small) border border-stroke-1 bg-surface-sunken p-(--space-3)"
    )
    .children(
      h.h4
        .class(classNames("text-ink-1", TYPE.ui, WEIGHT_STRONG))
        .children(name),
      ...planBody(h, state)
    );

const plansSection = (context: MetersContext, h: H) => {
  const { usage } = context;

  const fixed = PLAN_PROVIDERS.map(([provider, name]) =>
    planCard(h, provider, name, planStateOf(usage, provider))
  );

  const others = otherPlanProviders(usage).map((provider) =>
    planCard(h, provider, provider, planStateOf(usage, provider))
  );

  return card(
    h,
    {
      tone: "neutral",
      title: "Plan windows",
      aside: [],
      body: [
        h.div
          .class("grid min-w-0 gap-(--space-3) lg:grid-cols-2")
          .children(...fixed, ...others),
      ],
      actions: [],
    },
    { "data-testid": "usage-plans" }
  );
};

const budgetThreads = (
  h: H,
  threads: ReadonlyArray<MeteredThread>
): ReadonlyArray<Child<Message>> => {
  const rows = threads.flatMap((thread) =>
    Option.match(budgetWordOf(thread.spend.budget), {
      onNone: () => [],
      onSome: (word) => [
        listRow(
          h,
          {
            "data-testid": "usage-budget-thread",
            "data-thread-id": thread.threadId,
            "data-budget": thread.spend.budget,
          },
          h.span.class("flex min-w-0 flex-col gap-(--space-1)").children(
            listLabel(h, thread.title),
            statusChip(h, {
              tone: word.tone,
              mark: markOfTone(word.tone),
              word: word.word,
            })
          ),
          figureLine(h, summaryFigureOf(thread.spend))
        ).key(thread.threadId),
      ],
    })
  );

  return rows.length === 0
    ? [quiet(h, "No thread has a budget now.")]
    : [
        h.ul
          .attr("aria-label", "Threads with a budget")
          .class("flex flex-col")
          .children(rows),
      ];
};

const budgetsSection = (model: Model, context: MetersContext, h: H) =>
  card(
    h,
    {
      tone: "neutral",
      title: "Budgets",
      aside: [],
      body: [
        h.div.class("flex flex-col gap-(--space-3)").children(
          h.h4
            .class(classNames("text-ink-1", TYPE.ui, WEIGHT_STRONG))
            .children("Default for a brief or workflow"),
          ...remoteBody(h, model.server, "The default budget", (settings) => [
            h.div
              .attr("data-testid", "usage-default-budget")
              .children(recordLines(h, budgetLinesOf(settings.defaultBudget))),
            Option.match(
              Option.filter(model.form, () => formIsFor(model, DEFAULT_TARGET)),
              {
                onNone: () =>
                  h.div
                    .class("flex")
                    .children(
                      editBudgetButton(
                        h,
                        DEFAULT_TARGET,
                        "change-default-budget",
                        "Change default budget"
                      )
                    ),
                onSome: (form) =>
                  budgetFormView(
                    h,
                    form,
                    "A brief or workflow whose model names no budget starts from this one; the card shows it before Go. Leave both empty for no limit."
                  ),
              }
            ),
          ]),
          ...Option.toArray(
            Option.map(model.saved, (text) =>
              h.p
                .attr("data-testid", "usage-budget-saved")
                .attr("role", "status")
                .class(classNames("text-ink-2", TYPE.small))
                .children(text)
            )
          ),
          h.h4
            .class(classNames("text-ink-1", TYPE.ui, WEIGHT_STRONG))
            .children("Threads with a budget"),
          ...budgetThreads(h, context.threads)
        ),
      ],
      actions: [],
    },
    { "data-testid": "usage-budgets" }
  );

/** The usage page's view of `model` under the root's `context`. */
export const view = (h: H, model: Model, context: MetersContext) =>
  h.div
    .attr("data-testid", "usage-page")
    .class(
      "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-surface-ground"
    )
    .children(
      h.div
        .class(
          "mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-(--space-4) p-(--space-4) sm:p-(--space-6)"
        )
        .children(
          h.header
            .class(
              "flex min-w-0 flex-wrap items-baseline justify-between gap-(--space-2) max-md:ps-(--space-8)"
            )
            .children(
              h.h1
                .class(classNames("text-ink-1", TYPE.title, WEIGHT_STRONG))
                .children("Usage")
            ),
          spendSection(model, context, h),
          plansSection(context, h),
          budgetsSection(model, context, h)
        )
    );

/**
 * The usage page with its Commands still required: tests and stories provide fakes. Its props are
 * the root's context; a new epoch, the client coming back, or new spend on the rows sends
 * `ChangedContext` through the keyed `meters-context` Subscription.
 */
export const UsagePageNoDeps = Html.component({
  name: "UsagePage",
  props: MetersContext,
  model: Model,
  message: Message,
}).make({
  init: ($) => {
    const next = inform(initial, $.props);

    return $.set(next.model).run(...next.commands);
  },
  update: ($, message) => {
    const next = update($.model, $.props, message);

    return $.set(next.model).run(...next.commands);
  },
  subscriptions: ($) => [
    Subscription.make(
      "meters-context",
      [$.props.epoch, $.props.hasClient, rowTokens($.props)],
      () => Stream.make(Message.ChangedContext())
    ),
  ],
  view: (h, model) => view(h, model, h.props),
});

/** The usage page, with the meters' Commands over the live connection (`CairnConnection`). */
export const UsagePageComponent = UsagePageNoDeps.pipe(
  Component.provide(metersCommandLayers)
);
