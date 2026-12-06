// The meters' update (plan wave 6, 6G). The brain is asked for each section when the usage page
// mounts on a client, and again on a new epoch; answers from another epoch are dropped. On the usage page, new spend on the thread rows asks for the roll-up again, one question
// at a time. One budget form is open at a time (ADR 0047): the default a brief or workflow starts
// from, saved through `settings.update`, or a thread's own budget, through `budget.declare`; each in
// dollars at list price and tokens, both empty for no limit. A thread's form is filled from the
// line the thread stands at (`budget.get`) before it takes typing or a save, since a save replaces
// that line whole. While a save is out its form stays open and no other opens, and each answer
// lands only on the form it was sent from.

import { budgetDraftOf, budgetOfDraft } from "@cairn/client-logic/Meters";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ShellSnapshot } from "@cairn/protocol/Shell";
import { DEFAULT_BUDGET } from "@cairn/protocol/Spend";
import type { Budget } from "@cairn/protocol/Spend";
import { Array, Match, Option, Order, Predicate, Result } from "effect";
import type { Command } from "effect/ui";
import { UiStruct } from "effect/ui";

import * as AsyncData from "../AsyncData.ts";
import {
  FetchMetersSettings,
  FetchSpend,
  FetchThreadBudget,
  SaveBudget,
} from "./Command.ts";
import type { MetersCommands } from "./Command.ts";
import { Message } from "./Message.ts";
import type {
  BudgetForm,
  BudgetTarget,
  MeteredThread,
  MetersContext,
  Model,
} from "./Model.ts";

/** A step of the meters' update: the next Model and the Commands to run. */
export interface UpdateReturn {
  readonly model: Model;
  readonly commands: ReadonlyArray<Command.Command<Message, MetersCommands>>;
}

const stay = (model: Model): UpdateReturn => ({ model, commands: [] });

/** What the root holds that the meters read. */
export interface MetersInputs {
  readonly epoch: number;
  readonly hasClient: boolean;
  readonly usage: MetersContext["usage"];
  readonly shell: Option.Option<ShellSnapshot>;
}

const byListPriceThenTokens = Order.combine(
  Order.mapInput(
    Order.flip(Order.Number),
    (thread: MeteredThread) => thread.spend.listMicros
  ),
  Order.mapInput(
    Order.flip(Order.Number),
    (thread: MeteredThread) => thread.spend.totalTokens
  )
);

/** The rows with spend recorded, the most spent first. */
const meteredThreadsOf = (
  shell: Option.Option<ShellSnapshot>
): ReadonlyArray<MeteredThread> =>
  Option.match(shell, {
    onNone: () => [],
    onSome: (snapshot) =>
      Array.sort(
        snapshot.threads.flatMap((thread) =>
          Option.match(thread.spend, {
            onNone: () => [],
            onSome: (spend) => [
              { threadId: thread.id, title: thread.title, spend },
            ],
          })
        ),
        byListPriceThenTokens
      ),
  });

/** The usage page's props (its context) from the root's state. */
export const contextOf = (inputs: MetersInputs): MetersContext => ({
  epoch: inputs.epoch,
  hasClient: inputs.hasClient,
  usage: inputs.usage,
  threads: meteredThreadsOf(inputs.shell),
});

/** The section state to show while asking again: kept data stays on screen. */
const reloading = <A>(
  data: AsyncData.AsyncData<A, string>
): AsyncData.AsyncData<A, string> =>
  Option.getOrElse(AsyncData.revalidateOrLoad(data), () => data);

/** Every token the rows show: new spend on any of them asks for the roll-up again. */
export const rowTokens = (context: MetersContext): number =>
  context.threads.reduce((sum, thread) => sum + thread.spend.totalTokens, 0);

/** Asks the brain for every section. */
const loadSections = (model: Model, context: MetersContext): UpdateReturn => {
  const { epoch } = context;

  return {
    model: UiStruct.evolve(model, {
      loadedEpoch: Option.some(epoch),
      spend: reloading,
      spendAt: rowTokens(context),
      server: reloading,
    }),
    commands: [FetchSpend.make({ epoch }), FetchMetersSettings.make({ epoch })],
  };
};

/**
 * Asks for the roll-up again when the usage page's rows show spend it was not asked with. One
 * `spend.get` is out at a time (`Loading` or `Refreshing`), so an older roll-up never lands after a
 * newer one; spend that arrives meanwhile is asked for once that answer is in.
 */
const askNewSpend = (model: Model, context: MetersContext): UpdateReturn => {
  const tokens = rowTokens(context);

  if (
    !context.hasClient ||
    tokens === model.spendAt ||
    AsyncData.isPending(model.spend)
  ) {
    return stay(model);
  }

  return {
    model: UiStruct.evolve(model, {
      spend: reloading,
      spendAt: tokens,
    }),
    commands: [FetchSpend.make({ epoch: context.epoch })],
  };
};

/**
 * Takes the root's context (the page's props): the first context on a client, a new epoch or new
 * spend asks the brain. The same context again asks nothing, so it is safe to run on every change.
 */
export const inform = (model: Model, context: MetersContext): UpdateReturn => {
  if (!context.hasClient) {
    return stay(model);
  }

  if (!Option.contains(model.loadedEpoch, context.epoch)) {
    return loadSections(model, context);
  }

  return askNewSpend(model, context);
};

/** The budget a form writes its two limits over: no limit but `budget`'s warning line (ADR 0047). */
const baseOf = (budget: Budget): Budget => ({
  ...DEFAULT_BUDGET,
  warnAt: budget.warnAt,
});

/** Whether `budget` sets a limit the form offers. */
const hasLimit = (budget: Budget): boolean =>
  budget.maxListMicros !== null || budget.maxTokens !== null;

/** Whether two targets set the same budget. */
const sameTarget = (a: BudgetTarget, b: BudgetTarget): boolean =>
  Predicate.isTagged(a, "Thread")
    ? Predicate.isTagged(b, "Thread") && a.threadId === b.threadId
    : Predicate.isTagged(b, "Default");

/** Whether a save is out for the open form. */
const savingNow = (model: Model): boolean =>
  Option.exists(model.form, (form) => form.saving);

/** A form at `line`, filled from `budget`. */
const filledForm = (
  target: BudgetTarget,
  line: BudgetForm["line"],
  budget: Budget
): BudgetForm => ({
  target,
  line,
  base: baseOf(budget),
  ...budgetDraftOf(budget),
  saving: false,
  error: Option.none(),
});

/**
 * Opens the form for `target`: the default's filled from the settings on the page, a thread's
 * empty and closed to saves until `budget.get` says the line it stands at.
 */
const openForm = (model: Model, target: BudgetTarget): UpdateReturn => {
  const opened = (form: BudgetForm) =>
    UiStruct.evolve(model, {
      form: Option.some(form),
      saved: Option.none(),
    });

  if (Predicate.isTagged(target, "Thread")) {
    return {
      model: opened(filledForm(target, "reading", DEFAULT_BUDGET)),
      commands: [FetchThreadBudget.make({ threadId: target.threadId })],
    };
  }

  const current = Option.match(AsyncData.getData(model.server), {
    onNone: () => DEFAULT_BUDGET,
    onSome: (settings) => settings.defaultBudget,
  });

  return stay(opened(filledForm(target, "read", current)));
};

/** Changes the open form while it is still reading `threadId`'s line. */
const answerRead = (
  model: Model,
  threadId: ThreadId,
  change: (form: BudgetForm) => BudgetForm
): UpdateReturn =>
  stay(
    UiStruct.evolve(model, {
      form: (form) =>
        Option.map(form, (open) =>
          open.line === "reading" &&
          Predicate.isTagged(open.target, "Thread") &&
          open.target.threadId === threadId
            ? change(open)
            : open
        ),
    })
  );

/** Changes the open form as typed, unless it is not filled yet or its save is out. */
const typeForm = (
  model: Model,
  change: (form: BudgetForm) => BudgetForm
): UpdateReturn =>
  stay(
    UiStruct.evolve(model, {
      form: (form) =>
        Option.map(form, (open) =>
          open.saving || open.line !== "read"
            ? open
            : change({ ...open, error: Option.none() })
        ),
    })
  );

/** What a saved form set, in words: removed when it named no limit. */
const savedText = (target: BudgetTarget, budget: Budget): string => {
  if (Predicate.isTagged(target, "Thread")) {
    return hasLimit(budget)
      ? `Budget set for ${target.title}. At its line the thread and its subagents stop.`
      : `Budget removed for ${target.title}: it has no line of its own now.`;
  }

  return hasLimit(budget)
    ? "Default budget saved. Briefs and workflows proposed from now on start from it."
    : "Default budget removed. Briefs and workflows proposed from now on have no limit unless their model names one.";
};

/** Saves the open form's budget, or says why it is not one. */
const saveForm = (model: Model, context: MetersContext): UpdateReturn =>
  Option.match(
    Option.filter(model.form, (form) => !form.saving && form.line === "read"),
    {
      onNone: () => stay(model),
      onSome: (form) =>
        Result.match(budgetOfDraft(form.base, form), {
          onFailure: (problem) =>
            stay(
              UiStruct.evolve(model, {
                form: Option.some({ ...form, error: Option.some(problem) }),
              })
            ),
          onSuccess: (budget) =>
            context.hasClient
              ? {
                  model: UiStruct.evolve(model, {
                    form: Option.some({
                      ...form,
                      saving: true,
                      error: Option.none(),
                    }),
                  }),
                  commands: [SaveBudget.make({ target: form.target, budget })],
                }
              : stay(
                  UiStruct.evolve(model, {
                    form: Option.some({
                      ...form,
                      error: Option.some(
                        "Cairn is reconnecting. Save again once it is back."
                      ),
                    }),
                  })
                ),
        }),
    }
  );

/** The answer for `epoch`, written when it is still the page's epoch. */
const answer = (
  model: Model,
  context: MetersContext,
  epoch: number,
  write: (model: Model) => UpdateReturn
): UpdateReturn => (epoch === context.epoch ? write(model) : stay(model));

/** The meters' update, over the page's current context (its props). */
export const update = (
  model: Model,
  context: MetersContext,
  message: Message
): UpdateReturn =>
  Message.match(message, {
    ChangedContext: () => inform(model, context),
    ReceivedSpend: ({ epoch, spend }) =>
      answer(model, context, epoch, (current) =>
        askNewSpend(
          UiStruct.evolve(current, { spend: AsyncData.succeed(spend) }),
          context
        )
      ),
    ReceivedServerSettings: ({ epoch, settings }) =>
      answer(model, context, epoch, (current) =>
        stay(UiStruct.evolve(current, { server: AsyncData.succeed(settings) }))
      ),
    FailedLoad: ({ epoch, message: text, section }) =>
      answer(model, context, epoch, (current) => {
        const failed = AsyncData.fail(text);

        return stay(
          Match.value(section).pipe(
            Match.when("spend", () =>
              UiStruct.evolve(current, { spend: failed })
            ),
            Match.when("server", () =>
              UiStruct.evolve(current, { server: failed })
            ),
            Match.exhaustive
          )
        );
      }),
    ClickedRetry: () =>
      context.hasClient ? loadSections(model, context) : stay(model),
    // A save that is out keeps its form: another row's form waits for its answer.
    ClickedEditBudget: ({ target }) =>
      savingNow(model) ? stay(model) : openForm(model, target),
    ReceivedThreadBudget: ({ threadId, budget }) =>
      answerRead(model, threadId, (form) =>
        filledForm(
          form.target,
          "read",
          Option.getOrElse(budget, () => DEFAULT_BUDGET)
        )
      ),
    FailedThreadBudget: ({ threadId, message: text }) =>
      answerRead(model, threadId, (form) => ({
        ...form,
        line: "unread",
        error: Option.some(
          `${text} Its budget cannot be changed until it is read: cancel and set it again.`
        ),
      })),
    ChangedBudgetDollars: ({ value }) =>
      typeForm(model, (form) => ({ ...form, dollars: value })),
    ChangedBudgetTokens: ({ value }) =>
      typeForm(model, (form) => ({ ...form, tokens: value })),
    ClickedSaveBudget: () => saveForm(model, context),
    ClickedCancelBudget: () =>
      savingNow(model)
        ? stay(model)
        : stay(UiStruct.evolve(model, { form: Option.none() })),
    SavedBudget: ({ target, budget, settings }) =>
      stay(
        UiStruct.evolve(model, {
          form: (form) =>
            Option.filter(
              form,
              (open) => !(open.saving && sameTarget(open.target, target))
            ),
          saved: Option.some(savedText(target, budget)),
          server: (server) =>
            Option.match(settings, {
              onNone: () => server,
              onSome: (found) => AsyncData.succeed(found),
            }),
        })
      ),
    FailedSaveBudget: ({ target, message: text }) =>
      stay(
        UiStruct.evolve(model, {
          form: (form) =>
            Option.map(form, (open) =>
              open.saving && sameTarget(open.target, target)
                ? { ...open, saving: false, error: Option.some(text) }
                : open
            ),
        })
      ),
  });
