import * as Domain from "@alchemy.run/domain";
import { Effect, Schema } from "effect";

import { ProviderAccount } from "../aggregates/ProviderAccount.ts";
import { Settings } from "../aggregates/Settings.ts";
import { WorkflowStatus } from "../aggregates/Workflow.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import {
  AccountId,
  BRAIN_KEY,
  BrainSingletonKey,
  ProjectId,
  ThreadId,
  WorkflowId,
} from "../Ids.ts";
import {
  Budget,
  NO_LIMIT_BUDGET,
  NonNegativeInt,
  PlanWindow,
  ProviderKind,
  SpendBasis,
  Spent,
  Title,
  UsageReading,
} from "../Types.ts";
import type { SpendReceipt } from "../Types.ts";
import { replaceOrAppend } from "./Lines.ts";
import { readBrainWide } from "./ReadAccess.ts";
import { ThreadIndexView } from "./ThreadIndexView.ts";
import { WorkflowIndexView } from "./WorkflowIndexView.ts";

export const BasisTotal = Schema.Struct({
  basis: SpendBasis,
  tokens: NonNegativeInt,
  listMicros: NonNegativeInt,
  unpricedTokens: NonNegativeInt,
});

export type BasisTotal = typeof BasisTotal.Type;

export const ThreadSpend = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.OptionFromNullOr(Title),
  budget: Budget,
  spent: Spent,
});

export type ThreadSpend = typeof ThreadSpend.Type;

export const WorkflowSpend = Schema.Struct({
  workflowId: WorkflowId,
  threadId: ThreadId,
  name: Title,
  status: WorkflowStatus,
  budget: Budget,
  spent: Spent,
});

export type WorkflowSpend = typeof WorkflowSpend.Type;

export const ProviderUsage = Schema.Struct({
  accountId: AccountId,
  provider: ProviderKind,
  label: Title,
  connected: Schema.Boolean,
  usageReading: UsageReading,
  planWindows: Schema.Array(PlanWindow),
});

export type ProviderUsage = typeof ProviderUsage.Type;

export const UsagePage = Schema.Struct({
  ledger: Schema.Array(BasisTotal),
  threads: Schema.Array(ThreadSpend),
  workflows: Schema.Array(WorkflowSpend),
  providers: Schema.Array(ProviderUsage),
  defaultBudget: Budget,
});

export type UsagePage = typeof UsagePage.Type;

const hasSpend = (spent: Spent): boolean =>
  spent.tokens > 0 || spent.listMicros > 0 || spent.unpricedTokens > 0;

const recordReceipt = (
  ledger: ReadonlyArray<BasisTotal>,
  receipt: SpendReceipt
): ReadonlyArray<BasisTotal> => {
  const current = ledger.find((total) => total.basis === receipt.basis) ?? {
    basis: receipt.basis,
    tokens: 0,
    listMicros: 0,
    unpricedTokens: 0,
  };

  return replaceOrAppend(ledger, (total) => total.basis === receipt.basis, {
    basis: receipt.basis,
    tokens: current.tokens + receipt.tokens,
    listMicros: current.listMicros + receipt.listMicros,
    unpricedTokens: current.unpricedTokens + receipt.unpricedTokens,
  });
};

const withProvider = (
  page: UsagePage,
  accountId: AccountId,
  change: (provider: ProviderUsage) => ProviderUsage
): UsagePage => ({
  ...page,
  providers: page.providers.map((provider) =>
    provider.accountId === accountId ? change(provider) : provider
  ),
});

export class UsagePageView extends Domain.View(
  "UsagePageView",
  {
    from: [ThreadIndexView, WorkflowIndexView, ProviderAccount, Settings],
    key: BrainSingletonKey,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: UsagePage,
    initial: {
      ledger: [],
      threads: [],
      workflows: [],
      providers: [],
      defaultBudget: NO_LIMIT_BUDGET,
    },
    keyOf: {
      ThreadIndexView: () => BRAIN_KEY,
      WorkflowIndexView: () => BRAIN_KEY,
      ProviderConnected: () => BRAIN_KEY,
      PlanWindowUpdated: () => BRAIN_KEY,
      ProviderDisconnected: () => BRAIN_KEY,
      SettingsUpdated: () => BRAIN_KEY,
    },
    evolve: {
      ThreadIndexView: (page, event, { source, state }) => {
        const ledger =
          event._tag === "RunSettled"
            ? recordReceipt(page.ledger, event.receipt)
            : page.ledger;

        if (
          state === null ||
          state._tag !== "Thread" ||
          !hasSpend(state.spent)
        ) {
          return { ...page, ledger };
        }

        return {
          ...page,
          ledger,
          threads: replaceOrAppend(
            page.threads,
            (thread) => thread.threadId === source.id,
            {
              threadId: source.id,
              projectId: state.projectId,
              title: state.title,
              budget: state.budget,
              spent: state.spent,
            }
          ),
        };
      },
      WorkflowIndexView: (page, _event, { source, state }) =>
        state !== null && state._tag === "Workflow"
          ? {
              ...page,
              workflows: replaceOrAppend(
                page.workflows,
                (workflow) => workflow.workflowId === source.id,
                {
                  workflowId: source.id,
                  threadId: state.threadId,
                  name: state.name,
                  status: state.status,
                  budget: state.budget,
                  spent: state.spent,
                }
              ),
            }
          : page,
      ProviderConnected: (page, event, { source }) => ({
        ...page,
        providers: replaceOrAppend(
          page.providers,
          (provider) => provider.accountId === source.id,
          {
            accountId: source.id,
            provider: event.provider,
            label: event.label,
            connected: true,
            usageReading: "unsupported" as const,
            planWindows: [],
          }
        ),
      }),
      PlanWindowUpdated: (page, event, { source }) =>
        withProvider(page, source.id, (provider) => ({
          ...provider,
          usageReading: event.usageReading,
          planWindows: event.planWindows,
        })),
      ProviderDisconnected: (page, _event, { source }) =>
        withProvider(page, source.id, (provider) => ({
          ...provider,
          connected: false,
          planWindows: [],
        })),
      SettingsUpdated: (page, event) => ({
        ...page,
        defaultBudget: event.settings.defaultBudget,
      }),
    },
  },
  {
    description:
      "This brain's usage page: spend by basis, each thread's spend and budget, each workflow's spend against its budget, each provider's plan windows, and the default budget.",
  }
) {}

export const UsagePageViewLive = UsagePageView.toLayer(
  Effect.succeed(() => readBrainWide())
);
