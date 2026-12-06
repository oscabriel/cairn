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

export interface UpdateReturn {
  readonly model: Model;
  readonly commands: ReadonlyArray<Command.Command<Message, MetersCommands>>;
}

const stay = (model: Model): UpdateReturn => ({ model, commands: [] });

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

export const contextOf = (inputs: MetersInputs): MetersContext => ({
  epoch: inputs.epoch,
  hasClient: inputs.hasClient,
  usage: inputs.usage,
  threads: meteredThreadsOf(inputs.shell),
});

const reloading = <A>(
  data: AsyncData.AsyncData<A, string>
): AsyncData.AsyncData<A, string> =>
  Option.getOrElse(AsyncData.revalidateOrLoad(data), () => data);

export const rowTokens = (context: MetersContext): number =>
  context.threads.reduce((sum, thread) => sum + thread.spend.totalTokens, 0);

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

export const inform = (model: Model, context: MetersContext): UpdateReturn => {
  if (!context.hasClient) {
    return stay(model);
  }

  if (!Option.contains(model.loadedEpoch, context.epoch)) {
    return loadSections(model, context);
  }

  return askNewSpend(model, context);
};

const baseOf = (budget: Budget): Budget => ({
  ...DEFAULT_BUDGET,
  warnAt: budget.warnAt,
});

const hasLimit = (budget: Budget): boolean =>
  budget.maxListMicros !== null || budget.maxTokens !== null;

const sameTarget = (a: BudgetTarget, b: BudgetTarget): boolean =>
  Predicate.isTagged(a, "Thread")
    ? Predicate.isTagged(b, "Thread") && a.threadId === b.threadId
    : Predicate.isTagged(b, "Default");

const savingNow = (model: Model): boolean =>
  Option.exists(model.form, (form) => form.saving);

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

const answer = (
  model: Model,
  context: MetersContext,
  epoch: number,
  write: (model: Model) => UpdateReturn
): UpdateReturn => (epoch === context.epoch ? write(model) : stay(model));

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
