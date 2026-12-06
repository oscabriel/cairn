import type {
  Entry,
  HistoryPage,
  Op,
  ThreadStreamItem,
} from "@cairn/protocol/Thread";
import { ConversationView } from "@cairn/protocol/Thread";
import { applyImmutable } from "@earendil-works/chord/delta";
import type { Op as ChordOp } from "@earendil-works/chord/delta";
import { Match, Option, Predicate, Result, Schema } from "effect";

export class ThreadViewError extends Schema.TaggedError<ThreadViewError>()(
  "ThreadViewError",
  {
    message: Schema.String,
    reason: Schema.Literals([
      "no_snapshot",
      "out_of_order",
      "unsafe_path",
      "malformed_view",
    ]),
  }
) {}

export interface ThreadViewState {
  readonly seq: number;
  readonly view: ConversationView;
  readonly entriesOffset: number;
  readonly hasMoreHistory: boolean;
  readonly older: ReadonlyArray<Entry>;
}

const isConversationView = Schema.is(ConversationView);

const refuse = (reason: ThreadViewError["reason"], message: string) =>
  Result.fail(new ThreadViewError({ reason, message }));

const resolve = (
  root: ConversationView,
  path: ReadonlyArray<string | number>
) => {
  let current: Option.Option<unknown> = Option.some(root);

  for (const segment of path) {
    current = Option.flatMap(current, (value) => {
      if (Array.isArray(value) && Predicate.isNumber(segment)) {
        return Option.fromUndefinedOr(value[segment]);
      }

      if (
        Predicate.isString(segment) &&
        Predicate.hasProperty(value, segment) &&
        Object.hasOwn(value, segment)
      ) {
        return Option.some(value[segment]);
      }

      return Option.none();
    });
  }

  return current;
};

const indicesFit = (view: ConversationView, op: Op): boolean => {
  if (op[0] === "p") {
    const [, path, at, remove] = op;

    return Option.exists(
      resolve(view, path),
      (target) => Array.isArray(target) && at + remove <= target.length
    );
  }

  if (op[0] === "m") {
    const [, path, permutation] = op;

    return Option.exists(
      resolve(view, path),
      (target) =>
        Array.isArray(target) &&
        permutation.length === target.length &&
        new Set(permutation).size === permutation.length &&
        permutation.every((index) => index < target.length)
    );
  }

  return true;
};

const applyOp = (
  current: ConversationView,
  op: Op
): Result.Result<ConversationView, ThreadViewError> => {
  if (!indicesFit(current, op)) {
    return refuse(
      "unsafe_path",
      `An op indexed past the array at its path: ${JSON.stringify(op.slice(0, 2))}.`
    );
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const chordOp = op as ChordOp;

  const next = Result.try({
    try: () => applyImmutable<unknown>(current, [chordOp]),
    catch: (cause) =>
      new ThreadViewError({
        reason: "unsafe_path",
        message: `An op was refused by the applier: ${Predicate.hasProperty(cause, "message") ? String(cause.message) : "unknown reason"}.`,
      }),
  });

  if (Result.isFailure(next)) {
    return Result.fail(next.failure);
  }

  const reachesTopLevel =
    op[0] === "r" || (op[0] !== "p" && op[0] !== "m" && op[1].length <= 1);

  if (reachesTopLevel && !isConversationView(next.success)) {
    return refuse(
      "malformed_view",
      "The ops left a value that is not a conversation view."
    );
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return Result.succeed(next.success as ConversationView);
};

const applyOps = (
  view: ConversationView,
  ops: ReadonlyArray<Op>
): Result.Result<ConversationView, ThreadViewError> => {
  let current = view;

  for (const op of ops) {
    const next = applyOp(current, op);

    if (Result.isFailure(next)) {
      return next;
    }

    current = next.success;
  }

  return Result.succeed(current);
};

const windowStart = (view: ConversationView): Option.Option<Entry["id"]> =>
  Option.map(Option.fromUndefinedOr(view.entries[0]), (entry) => entry.id);

const fromSnapshot = (
  state: Option.Option<ThreadViewState>,
  snapshot: Extract<ThreadStreamItem, { readonly _tag: "Snapshot" }>
): ThreadViewState => {
  const { entriesOffset, hasMoreHistory, seq, view } = snapshot;

  const kept = Option.filter(
    state,
    (previous) =>
      previous.older.length > 0 &&
      hasMoreHistory &&
      previous.view.conversation.id === view.conversation.id &&
      Option.isSome(windowStart(view)) &&
      Option.getOrUndefined(windowStart(previous.view)) ===
        Option.getOrUndefined(windowStart(view))
  );

  return Option.match(kept, {
    onNone: () => ({ seq, view, entriesOffset, hasMoreHistory, older: [] }),
    onSome: (previous) => ({
      seq,
      view,
      entriesOffset: Math.max(0, entriesOffset - previous.older.length),
      hasMoreHistory: previous.hasMoreHistory,
      older: previous.older,
    }),
  });
};

export const applyThreadStreamItem = (
  state: Option.Option<ThreadViewState>,
  item: ThreadStreamItem
): Result.Result<ThreadViewState, ThreadViewError> =>
  Match.valueTags(item, {
    Snapshot: (snapshot) => Result.succeed(fromSnapshot(state, snapshot)),
    Ops: ({ ops, seq }) => {
      if (Option.isNone(state)) {
        return refuse("no_snapshot", "Ops arrived before the first snapshot.");
      }

      if (seq <= state.value.seq) {
        return refuse(
          "out_of_order",
          `Ops seq ${seq} did not move past ${state.value.seq}.`
        );
      }

      return Result.map(applyOps(state.value.view, ops), (view) => ({
        ...state.value,
        seq,
        view,
      }));
    },
  });

export const prependHistory = (
  state: ThreadViewState,
  page: HistoryPage
): ThreadViewState => ({
  ...state,
  older: [...page.entries, ...state.older],
  entriesOffset: Math.max(0, state.entriesOffset - page.entries.length),
  hasMoreHistory: page.hasMore,
});

export const threadEntries = (state: ThreadViewState): ReadonlyArray<Entry> => [
  ...state.older,
  ...state.view.entries,
];

export const historyCursor = (
  state: ThreadViewState
): Option.Option<Entry["id"]> =>
  Option.map(
    Option.fromUndefinedOr(threadEntries(state)[0]),
    (entry) => entry.id
  );

export const prependHistoryAt = (
  state: ThreadViewState,
  before: Entry["id"],
  page: HistoryPage
): Option.Option<ThreadViewState> =>
  Option.contains(historyCursor(state), before)
    ? Option.some(prependHistory(state, page))
    : Option.none();
