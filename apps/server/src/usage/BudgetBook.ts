import type { ThreadId } from "@cairn/protocol/Ids";
import type { Budget, BudgetState } from "@cairn/protocol/Spend";
import { Context, Effect, Layer, Option, Ref, Schema } from "effect";

export const BudgetMode = Schema.Literals(["stop", "drain"]);

export type BudgetMode = typeof BudgetMode.Type;

export const BudgetLimit = Schema.Literals(["dollars", "tokens"]);

export type BudgetLimit = typeof BudgetLimit.Type;

export interface ScopeLimit {
  readonly threadId: ThreadId;
  readonly budget: Budget;
  readonly mode: BudgetMode;
  readonly epoch: number;
}

export interface ScopeSpent {
  readonly listMicros: number;
  readonly tokens: number;
  readonly unpricedTokens: number;
}

export interface ScopeStanding {
  readonly state: BudgetState;
  readonly spent: ScopeSpent;
  readonly reached: Option.Option<BudgetLimit>;
}

export interface Covering {
  readonly limit: ScopeLimit;
  readonly standing: ScopeStanding;
}

export const UNSPENT: ScopeStanding = {
  state: "within",
  spent: { listMicros: 0, tokens: 0, unpricedTokens: 0 },
  reached: Option.none(),
};

export const hasLimits = (budget: Budget): boolean =>
  budget.maxListMicros !== null || budget.maxTokens !== null;

export const DELEGATING_TOOLS: ReadonlySet<string> = new Set([
  "subagent_spawn",
  "subagent_send",
]);

export const WIND_DOWN_TOOLS: ReadonlySet<string> = new Set(["submit_result"]);

export type Parents = ReadonlyMap<ThreadId, ThreadId>;

export const lineOf = (
  threadId: ThreadId,
  parents: Parents
): ReadonlyArray<ThreadId> => {
  const line = [threadId];
  const seen = new Set<ThreadId>(line);
  let current = parents.get(threadId);

  while (current !== undefined && !seen.has(current)) {
    line.push(current);
    seen.add(current);
    current = parents.get(current);
  }

  return line;
};

interface BookState {
  readonly limits: ReadonlyMap<ThreadId, ScopeLimit>;
  readonly standings: ReadonlyMap<ThreadId, ScopeStanding>;
  readonly acted: ReadonlyMap<ThreadId, number>;
  readonly warned: ReadonlyMap<ThreadId, number>;
  readonly parents: Parents;
}

const EMPTY: BookState = {
  limits: new Map(),
  standings: new Map(),
  acted: new Map(),
  warned: new Map(),
  parents: new Map(),
};

export class BudgetBook extends Context.Service<
  BudgetBook,
  {
    set(limit: ScopeLimit): Effect.Effect<void>;
    remove(threadId: ThreadId): Effect.Effect<void>;
    markActed(threadId: ThreadId, epoch: number): Effect.Effect<void>;
    actedOf(threadId: ThreadId): Effect.Effect<Option.Option<number>>;
    markWarned(threadId: ThreadId, epoch: number): Effect.Effect<void>;
    warnedOf(threadId: ThreadId): Effect.Effect<Option.Option<number>>;
    readonly limits: Effect.Effect<ReadonlyArray<ScopeLimit>>;
    limitOf(threadId: ThreadId): Effect.Effect<Option.Option<ScopeLimit>>;
    stand(
      threadId: ThreadId,
      standing: ScopeStanding
    ): Effect.Effect<ScopeStanding>;
    setParents(parents: Parents): Effect.Effect<void>;
    readonly parents: Effect.Effect<Parents>;
    coveringOf(threadId: ThreadId): Effect.Effect<ReadonlyArray<Covering>>;
    rowState(threadId: ThreadId): Effect.Effect<BudgetState>;
  }
>()("cairn/server/usage/BudgetBook") {
  static readonly layer = Layer.effect(
    BudgetBook,
    Effect.gen(function* () {
      const state = yield* Ref.make<BookState>(EMPTY);

      const set = Effect.fn("BudgetBook.set")(function* (limit: ScopeLimit) {
        yield* Ref.update(state, (current) => ({
          ...current,
          limits: new Map(current.limits).set(limit.threadId, limit),
        }));
      });

      const remove = Effect.fn("BudgetBook.remove")(function* (
        threadId: ThreadId
      ) {
        yield* Ref.update(state, (current) => {
          const limits = new Map(current.limits);
          const standings = new Map(current.standings);
          const acted = new Map(current.acted);
          const warned = new Map(current.warned);

          limits.delete(threadId);
          standings.delete(threadId);
          acted.delete(threadId);
          warned.delete(threadId);

          return { ...current, limits, standings, acted, warned };
        });
      });

      const stand = Effect.fn("BudgetBook.stand")(function* (
        threadId: ThreadId,
        standing: ScopeStanding
      ) {
        return yield* Ref.modify(state, (current) => [
          current.standings.get(threadId) ?? UNSPENT,
          {
            ...current,
            standings: new Map(current.standings).set(threadId, standing),
          },
        ]);
      });

      const coveringIn = (current: BookState, threadId: ThreadId) =>
        lineOf(threadId, current.parents).flatMap((member) => {
          const limit = current.limits.get(member);

          return limit === undefined
            ? []
            : [
                {
                  limit,
                  standing: current.standings.get(member) ?? UNSPENT,
                },
              ];
        });

      return BudgetBook.of({
        set,
        remove,
        markActed: (threadId, epoch) =>
          Ref.update(state, (current) => ({
            ...current,
            acted: new Map(current.acted).set(threadId, epoch),
          })),
        actedOf: (threadId) =>
          Effect.map(Ref.get(state), (current) =>
            Option.fromUndefinedOr(current.acted.get(threadId))
          ),
        markWarned: (threadId, epoch) =>
          Ref.update(state, (current) => ({
            ...current,
            warned: new Map(current.warned).set(threadId, epoch),
          })),
        warnedOf: (threadId) =>
          Effect.map(Ref.get(state), (current) =>
            Option.fromUndefinedOr(current.warned.get(threadId))
          ),
        limits: Effect.map(Ref.get(state), (current) => [
          ...current.limits.values(),
        ]),
        limitOf: (threadId) =>
          Effect.map(Ref.get(state), (current) =>
            Option.fromUndefinedOr(current.limits.get(threadId))
          ),
        stand,
        setParents: (parents) =>
          Ref.update(state, (current) => ({ ...current, parents })),
        parents: Effect.map(Ref.get(state), (current) => current.parents),
        coveringOf: (threadId) =>
          Effect.map(Ref.get(state), (current) =>
            coveringIn(current, threadId)
          ),
        rowState: (threadId) =>
          Effect.map(Ref.get(state), (current) =>
            current.limits.has(threadId)
              ? (current.standings.get(threadId) ?? UNSPENT).state
              : "none"
          ),
      });
    })
  );
}
