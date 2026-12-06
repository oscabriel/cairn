import type { ThreadId } from "@cairn/protocol/Ids";
import type { Budget } from "@cairn/protocol/Spend";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Stream,
} from "effect";

import { HarnessSeam } from "../brain/HarnessSeam.ts";
import type { HarnessEvent } from "../brain/HarnessSeam.ts";
import { cutText, Notifier } from "../push/Notifier.ts";
import type { PushMessage } from "../push/Notifier.ts";
import { ThreadRows } from "../shell/ThreadRows.ts";
import { BudgetBook } from "./BudgetBook.ts";
import type {
  BudgetMode,
  Parents,
  ScopeLimit,
  ScopeStanding,
} from "./BudgetBook.ts";
import {
  Budgets,
  limitText,
  raisedBudget,
  stoppedText,
  warningText,
} from "./Budgets.ts";
import type { Transition } from "./Budgets.ts";
import { BudgetSources } from "./BudgetSources.ts";
import type { BudgetSourceError } from "./BudgetSources.ts";
import { SpendLedger } from "./SpendLedger.ts";
import type { SpendLedgerError } from "./SpendLedger.ts";

const RAISE_PREFIX = "budget-raise-";

const RETRY_AFTER = Duration.seconds(30);

const TITLE_LIMIT = 80;

const BODY_LIMIT = 240;

export const noticeIdOf = (reason: "warning" | "stopped", epoch: number) =>
  `budget-${reason}-${epoch}`;

export const membersOf = (
  root: ThreadId,
  parents: Parents
): ReadonlyArray<ThreadId> => {
  const children = new Map<ThreadId, Array<ThreadId>>();

  for (const [child, parent] of parents) {
    const list = children.get(parent) ?? [];

    list.push(child);
    children.set(parent, list);
  }

  const seen = new Set<ThreadId>([root]);
  const order = [root];

  for (const node of order) {
    for (const child of children.get(node) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        order.push(child);
      }
    }
  }

  return order;
};

export type Work =
  | { readonly kind: "evaluate"; readonly threads: ReadonlyArray<ThreadId> }
  | { readonly kind: "refresh"; readonly threadId: ThreadId };

export const coalesce = (batch: ReadonlyArray<Work>) => {
  const refresh = new Set<ThreadId>();
  const evaluate = new Set<ThreadId>();

  for (const work of batch) {
    if (work.kind === "refresh") {
      refresh.add(work.threadId);
    } else {
      for (const threadId of work.threads) {
        evaluate.add(threadId);
      }
    }
  }

  return { refresh: [...refresh], evaluate: [...evaluate] };
};

const workOf = (event: HarnessEvent): Option.Option<Work> => {
  if (
    Predicate.isTagged(event, "RuntimeRequestUpdated") &&
    event.id.startsWith(RAISE_PREFIX) &&
    event.status !== "pending"
  ) {
    return Option.some({ kind: "refresh", threadId: event.threadId });
  }

  return Predicate.isTagged(event, "SubagentUpdated") &&
    event.status === "working"
    ? Option.some({ kind: "refresh", threadId: event.child })
    : Option.none();
};

export class BudgetGuard extends Context.Service<
  BudgetGuard,
  {
    readonly boot: Effect.Effect<void>;
    act(
      transitions: ReadonlyArray<Transition>,
      live: boolean
    ): Effect.Effect<void>;
    declare(
      threadId: ThreadId,
      budget: Budget,
      mode: BudgetMode
    ): Effect.Effect<void, BudgetSourceError | SpendLedgerError>;
    line(
      threadId: ThreadId
    ): Effect.Effect<Option.Option<Budget>, BudgetSourceError>;
  }
>()("cairn/server/usage/BudgetGuard") {
  static readonly layerNoDeps = Layer.effect(
    BudgetGuard,
    Effect.gen(function* () {
      const budgets = yield* Budgets;
      const book = yield* BudgetBook;
      const sources = yield* BudgetSources;
      const ledger = yield* SpendLedger;
      const seam = yield* HarnessSeam;
      const notifier = yield* Notifier;
      const threadRows = yield* ThreadRows;
      const layerScope = yield* Effect.scope;

      const work = yield* Queue.unbounded<Work>();

      const unfinished = yield* Ref.make<ReadonlySet<ThreadId>>(new Set());

      const retryLater = Effect.fnUntraced(function* (threadId: ThreadId) {
        const waiting = yield* Ref.modify(unfinished, (current) => [
          current.size > 0,
          new Set(current).add(threadId),
        ]);

        if (!waiting) {
          yield* Queue.offer(work, { kind: "evaluate", threads: [] }).pipe(
            Effect.delay(RETRY_AFTER),
            Effect.forkIn(layerScope)
          );
        }
      });

      const { badge } = notifier;

      const push = Effect.fnUntraced(function* (
        threadId: ThreadId,
        body: string
      ) {
        const row = yield* threadRows
          .get(threadId)
          .pipe(Effect.orElseSucceed(() => Option.none()));

        const title = Option.match(row, {
          onNone: () => "Budget",
          onSome: (found) => found.shell.title,
        });

        const message: PushMessage = {
          title: cutText(title, TITLE_LIMIT),
          body: cutText(body, BODY_LIMIT),
          tag: `budget:${threadId}`,
          url: `/t/${threadId}`,
          badge: yield* badge,
        };

        yield* notifier.sendToAll(message);
      });

      const notify = Effect.fnUntraced(function* (
        limit: ScopeLimit,
        reason: "warning" | "stopped",
        text: string
      ) {
        const wrote = yield* sources.notice(
          limit.threadId,
          noticeIdOf(reason, limit.epoch),
          {
            reason: reason === "warning" ? "budget_warning" : "budget_stopped",
            text,
          }
        );

        if (wrote) {
          yield* push(limit.threadId, text);
        }
      });

      const stopAll = Effect.fnUntraced(function* (
        members: ReadonlyArray<ThreadId>
      ) {
        yield* Effect.forEach(
          members,
          (threadId) =>
            seam.stop(threadId, { clearQueue: true, subagents: "keep" }).pipe(
              Effect.catchTag("HarnessError", (failure) =>
                Effect.logWarning("budget stop did not reach a thread").pipe(
                  Effect.annotateLogs({
                    event: "budget_stop_failed",
                    threadId,
                    reason: failure.reason,
                  })
                )
              )
            ),
          { concurrency: "unbounded", discard: true }
        );
      });

      const reached = Effect.fnUntraced(function* (
        limit: ScopeLimit,
        standing: ScopeStanding,
        live: boolean
      ) {
        const members = membersOf(limit.threadId, yield* book.parents);

        yield* Effect.logInfo("budget reached").pipe(
          Effect.annotateLogs({
            event: "budget_reached",
            threadId: limit.threadId,
            mode: limit.mode,
            epoch: limit.epoch,
            members: members.length,
            listMicros: standing.spent.listMicros,
            tokens: standing.spent.tokens,
          })
        );

        if (limit.mode === "stop") {
          if (live) {
            yield* stopAll(members);
          } else {
            const marked = yield* sources.halt(members);

            yield* Effect.logInfo("budget scope halted at boot").pipe(
              Effect.annotateLogs({
                event: "budget_halted",
                threadId: limit.threadId,
                runs: marked,
              })
            );
          }
        }

        yield* notify(limit, "stopped", stoppedText(limit, standing));

        const to = raisedBudget(limit.budget, standing);

        const summary = `Raise the budget to ${limitText(
          to,
          Option.getOrElse(standing.reached, () => "tokens" as const)
        )}?`;

        const row = yield* threadRows
          .get(limit.threadId)
          .pipe(Effect.orElseSucceed(() => Option.none()));

        yield* sources.askRaise(limit, to, summary, {
          title: Option.map(row, (found) => found.shell.title),
          spent: standing.spent,
        });

        yield* book.markActed(limit.threadId, limit.epoch);
      });

      const step = Effect.fnUntraced(
        function* ({ limit, before, after }: Transition, live: boolean) {
          if (after.state === "exhausted") {
            yield* reached(limit, after, live);
          } else if (after.state === "warned") {
            if (before.state !== "exhausted") {
              yield* notify(limit, "warning", warningText(limit, after));
            }

            yield* book.markWarned(limit.threadId, limit.epoch);
          }
        },
        (effect, { limit }) =>
          effect.pipe(
            Effect.catchTag("BudgetSourceError", (failure) =>
              Effect.logWarning("budget guard step failed").pipe(
                Effect.annotateLogs({
                  event: "budget_guard_failed",
                  threadId: limit.threadId,
                  operation: failure.operation,
                  error: failure.message,
                }),
                Effect.andThen(retryLater(limit.threadId))
              )
            )
          )
      );

      const act = Effect.fn("BudgetGuard.act")(function* (
        transitions: ReadonlyArray<Transition>,
        live: boolean
      ) {
        for (const transition of transitions) {
          yield* step(transition, live);
        }
      });

      const pass = (batch: ReadonlyArray<Work>) =>
        Effect.gen(function* () {
          const { refresh, evaluate } = coalesce(batch);
          const retried = yield* Ref.getAndSet(unfinished, new Set());

          yield* Effect.gen(function* () {
            for (const threadId of refresh) {
              yield* act(yield* budgets.refresh(threadId), true);
            }

            const threads = [...new Set([...evaluate, ...retried])];

            if (threads.length > 0) {
              yield* act(yield* budgets.evaluate(threads), true);
            }
          }).pipe(
            Effect.onError(() =>
              Effect.gen(function* () {
                yield* Effect.forEach(
                  new Set([...retried, ...evaluate]),
                  retryLater,
                  { discard: true }
                );
                yield* Effect.forEach(
                  refresh,
                  (threadId) =>
                    Queue.offer(work, { kind: "refresh", threadId }).pipe(
                      Effect.delay(RETRY_AFTER),
                      Effect.forkIn(layerScope)
                    ),
                  { discard: true }
                );
              })
            )
          );
        }).pipe(
          Effect.catchTags({
            SpendLedgerError: (failure) =>
              Effect.logWarning("budget evaluation failed").pipe(
                Effect.annotateLogs({
                  event: "budget_evaluate_failed",
                  error: failure.message,
                })
              ),
            BudgetSourceError: (failure) =>
              Effect.logWarning("budget scope not read").pipe(
                Effect.annotateLogs({
                  event: "budget_refresh_failed",
                  error: failure.message,
                })
              ),
          })
        );

      yield* Stream.merge(
        ledger.changes.pipe(
          Stream.map((threads): Work => ({ kind: "evaluate", threads }))
        ),
        seam.events.pipe(
          Stream.map(workOf),
          Stream.filter(Option.isSome),
          Stream.map((found) => found.value)
        )
      ).pipe(
        Stream.runForEach((item) => Queue.offer(work, item)),
        Effect.forkScoped
      );

      yield* Queue.takeAll(work).pipe(
        Effect.flatMap(pass),
        Effect.forever,
        Effect.forkScoped
      );

      const declare = Effect.fn("BudgetGuard.declare")(function* (
        threadId: ThreadId,
        budget: Budget,
        mode: BudgetMode
      ) {
        yield* act(yield* budgets.declare(threadId, budget, mode), true);
      });

      const boot = Effect.gen(function* () {
        const transitions = yield* budgets.load;

        yield* act(transitions, false);
      }).pipe(
        Effect.catchTags({
          SpendLedgerError: (failure) =>
            Effect.logWarning("budgets not loaded at boot").pipe(
              Effect.annotateLogs({
                event: "budgets_boot_failed",
                error: failure.message,
              })
            ),
          BudgetSourceError: (failure) =>
            Effect.logWarning("budgets not loaded at boot").pipe(
              Effect.annotateLogs({
                event: "budgets_boot_failed",
                error: failure.message,
              })
            ),
        }),
        Effect.withSpan("BudgetGuard.boot")
      );

      const line = Effect.fn("BudgetGuard.line")(function* (
        threadId: ThreadId
      ) {
        return Option.map(
          yield* sources.scopeOf(threadId),
          (scope) => scope.budget
        );
      });

      return BudgetGuard.of({ boot, act, declare, line });
    })
  );
}

export const budgetBootRepair = BudgetGuard.use((guard) => guard.boot);
