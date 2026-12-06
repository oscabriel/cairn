import { needsYouCount } from "@cairn/client-logic/Badge";
import { onlyIf } from "@cairn/client-logic/OnlyIf";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Array, DateTime, Option, Predicate } from "effect";
import { UiStruct } from "effect/ui";

import { MintVisit, SetBadge } from "./Command.ts";
import type { ShellCommand } from "./Command.ts";
import { PENDING_VISIT_TTL_MS } from "./Model.ts";
import type { Model, PendingVisit } from "./Model.ts";
import { planVisit } from "./Visited.ts";

export interface Synced {
  readonly model: Model;
  readonly commands?: ReadonlyArray<ShellCommand> | undefined;
}

export const routedThreadIdOf = (model: Model): Option.Option<ThreadId> =>
  Predicate.isTagged(model.context.route, "Thread")
    ? Option.some(model.context.route.params.threadId)
    : Option.none();

const rowsOf = (model: Model): ReadonlyArray<ThreadShell> =>
  Option.match(model.context.shell, {
    onNone: () => [],
    onSome: (shell) => shell.threads,
  });

const isShown = (rows: ReadonlyArray<ThreadShell>, visit: PendingVisit) =>
  rows.some(
    (row) =>
      row.id === visit.threadId &&
      Option.exists(row.lastVisitedAt, (visitedAt) =>
        DateTime.isGreaterThanOrEqualTo(visitedAt, visit.at)
      )
  );

const stillWaiting = (model: Model): ReadonlyArray<PendingVisit> => {
  const rows = rowsOf(model);

  return model.pendingVisits.filter(
    (visit) =>
      rows.some((row) => row.id === visit.threadId) &&
      !isShown(rows, visit) &&
      model.nowMs - visit.sentAtMs < PENDING_VISIT_TTL_MS
  );
};

const plannedVisit = (model: Model, waiting: ReadonlyArray<PendingVisit>) => {
  const open = routedThreadIdOf(model);

  const isWaiting = Option.exists(open, (threadId) =>
    waiting.some((visit) => visit.threadId === threadId)
  );

  return model.context.isLive && !isWaiting
    ? planVisit(
        model.visits,
        Option.flatMap(open, (threadId) =>
          Array.findFirst(rowsOf(model), (row) => row.id === threadId)
        ),
        DateTime.makeUnsafe(model.nowMs)
      )
    : { state: model.visits, visit: Option.none() };
};

const badgeOf = (model: Model): number =>
  Option.match(model.context.shell, {
    onNone: () => 0,
    onSome: (shell) =>
      needsYouCount(shell, {
        scratchThreadId: model.scratch.threadId,
        openThreadId: routedThreadIdOf(model),
      }),
  });

export const syncVisits = (model: Model): Synced => {
  const waiting = stillWaiting(model);

  if (model.nowMs === 0) {
    return {
      model:
        waiting.length === model.pendingVisits.length
          ? model
          : UiStruct.evolve(model, { pendingVisits: () => waiting }),
    };
  }

  const planned = plannedVisit(model, waiting);
  const count = badgeOf(model);

  const sent = Option.toArray(
    Option.map(planned.visit, ({ threadId, at }) => ({
      threadId,
      at,
      sentAtMs: model.nowMs,
    }))
  );

  return {
    model: UiStruct.evolve(model, {
      visits: () => planned.state,
      pendingVisits: () =>
        sent.length === 0 && waiting.length === model.pendingVisits.length
          ? model.pendingVisits
          : [...waiting, ...sent],
      badgeCount: () => count,
    }),
    commands: [
      ...sent.map(({ threadId, at }) => MintVisit.make({ threadId, at })),
      ...onlyIf(count !== model.badgeCount, SetBadge.make({ count })),
    ],
  };
};
