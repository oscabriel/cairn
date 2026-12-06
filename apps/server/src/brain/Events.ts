import { ConversationId, EntryId } from "@cairn/protocol/Ids";
import type { DocumentState } from "@cairn/protocol/Thread";
import {
  EventEnvelope,
  EventName,
  EVENTS_DOCUMENT,
} from "@cairn/protocol/Workflows";
import type { EventsDocument } from "@cairn/protocol/Workflows";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  Cursor,
  EntryRecord,
  ConversationId as PiConversationId,
  Tx,
} from "@earendil-works/pi-durable";
import { defineDoc, defineEntry } from "@earendil-works/pi-durable";
import { DateTime, Option, Predicate, Schema } from "effect";

import { piConversationId, piEntryId } from "./PiIds.ts";

export type EventsState = DocumentState<typeof EventsDocument>;

export type EventCursorState = EventsState["cursors"][string];

export const EventsDoc = defineDoc<EventsState>({
  kind: EVENTS_DOCUMENT,
  version: 1,
  scope: "session",
  initial: () => ({ logConversationId: null, logMonth: null, cursors: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export type RotatedData = Readonly<{ next: number; month: string }>;

export const RotatedEntry = defineEntry<RotatedData>("cairn.events-rotated");

export const EVENT_KIND_PREFIX = "event.";

export const eventKind = (name: EventName) => `${EVENT_KIND_PREFIX}${name}`;

export const EVENT_VERSIONS: Readonly<Record<EventName, number>> = {
  "approval.answered": 1,
  "brief.approved": 1,
  "workflow.proposed": 1,
  "workflow.started": 1,
  "workflow.finished": 1,
  "workflow.node.settled": 1,
  "workflow.node.refused": 1,
  "workflow.node.stopped": 1,
  "workflow.budget.soft": 1,
  "workflow.budget.spent": 1,
  "subagent.result": 1,
};

export interface EventRecord {
  readonly id: EntryId;
  readonly name: EventName;
  readonly v: number;
  readonly at: number;
  readonly data: JsonValue;
  readonly context: Option.Option<JsonValue>;
}

export interface EventDraft {
  readonly name: EventName;
  readonly data: JsonValue;
  readonly at: number;
  readonly context: Option.Option<JsonValue>;
}

export type ReactorStart = "now" | "start";

export interface Reactor {
  readonly name: string;
  readonly events: ReadonlyArray<EventName>;
  readonly from: ReactorStart;
  handle(tx: Tx, event: EventRecord): Promise<void>;
}

export const reactor = (
  name: string,
  options: {
    readonly events: ReadonlyArray<EventName>;
    readonly from: ReactorStart;
  },
  handle: (tx: Tx, event: EventRecord) => Promise<void>
): Reactor => ({ name, events: options.events, from: options.from, handle });

export const isEventObject = (
  value: JsonValue | undefined
): value is { readonly [key: string]: JsonValue } =>
  Predicate.isObject(value) && !Array.isArray(value);

const decodeEventName = Schema.decodeUnknownOption(EventName);

const decodeEnvelope = Schema.decodeUnknownOption(EventEnvelope);

const decodeRotated = Schema.decodeUnknownOption(
  Schema.Struct({ next: Schema.Int, month: Schema.String })
);

const nextLogOf = (entry: EntryRecord): number =>
  Option.getOrThrowWith(
    Option.map(decodeRotated(entry.data), (data) => data.next),
    () =>
      new Error(
        `Rotation marker ${entry.id} names no next log. Every reactor stops here; repair the entry.`
      )
  );

export const monthOf = (at: number): string => {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(at));

  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}`;
};

const logId = (id: number): PiConversationId =>
  piConversationId(ConversationId.make(id));

const eventOf = (entry: EntryRecord): Option.Option<EventRecord> => {
  if (!entry.kind.startsWith(EVENT_KIND_PREFIX)) {
    return Option.none();
  }

  const { data } = entry;
  const name = decodeEventName(entry.kind.slice(EVENT_KIND_PREFIX.length));
  const envelope = decodeEnvelope(data);

  if (
    Option.isNone(name) ||
    Option.isNone(envelope) ||
    !isEventObject(data) ||
    data.data === undefined ||
    data.context === undefined
  ) {
    return Option.none();
  }

  return Option.some({
    id: EntryId.make(entry.id),
    name: name.value,
    v: envelope.value.v,
    at: envelope.value.at,
    data: data.data,
    context: Option.fromNullOr(data.context),
  });
};

export class UnreadableEvent extends Schema.TaggedError<UnreadableEvent>()(
  "UnreadableEvent",
  {
    message: Schema.String,
    eventId: EntryId,
    kind: Schema.String,
  }
) {}

const readEvent = (entry: EntryRecord): EventRecord =>
  Option.getOrThrowWith(
    eventOf(entry),
    () =>
      new UnreadableEvent({
        message: `Event entry ${String(entry.id)} (${entry.kind}) is not a well-formed event, so no reactor can read it.`,
        eventId: EntryId.make(entry.id),
        kind: entry.kind,
      })
  );

const logFor = async (tx: Tx, at: number): Promise<PiConversationId> => {
  const state = await tx.doc(EventsDoc);
  const month = monthOf(at);

  if (state.logConversationId !== null && state.logMonth === null) {
    state.logMonth = month;
  }

  if (
    state.logConversationId !== null &&
    state.logMonth !== null &&
    month <= state.logMonth
  ) {
    return logId(state.logConversationId);
  }

  const created = await tx.createConversation({
    ownership: { kind: "ownerless" },
  });

  if (state.logConversationId !== null) {
    await tx.appendEntry(RotatedEntry, logId(state.logConversationId), {
      data: { next: created.id, month },
    });
  }

  state.logConversationId = created.id;
  state.logMonth = month;

  return created.id;
};

const tailOf = async (tx: Tx, log: number): Promise<number | null> => {
  const read = await tx.scanEntries(
    { conversationId: logId(log), order: "descending" },
    1
  );

  return read.items[0]?.id ?? null;
};

const newCursor = async (
  tx: Tx,
  target: Pick<Reactor, "from">,
  log: number
): Promise<EventCursorState> => ({
  logConversationId: log,
  entryId: target.from === "now" ? await tailOf(tx, log) : null,
});

export const registerCursors = async (
  tx: Tx,
  targets: ReadonlyArray<Pick<Reactor, "name" | "from">>,
  at: number
): Promise<void> => {
  if (targets.length === 0) {
    return;
  }

  const state = await tx.doc(EventsDoc);

  const unregistered = targets.filter(
    (target) => state.cursors[target.name] === undefined
  );

  if (unregistered.length === 0) {
    return;
  }

  const tail =
    state.logConversationId === null
      ? null
      : await tailOf(tx, state.logConversationId);

  if (state.logConversationId === null) {
    const created = await tx.createConversation({
      ownership: { kind: "ownerless" },
    });

    state.logConversationId = created.id;
    state.logMonth = monthOf(at);
  }

  for (const target of unregistered) {
    state.cursors[target.name] = {
      logConversationId: state.logConversationId,
      entryId: target.from === "now" ? tail : null,
    };
  }
};

export const emit = async (tx: Tx, draft: EventDraft): Promise<EventRecord> => {
  const log = await logFor(tx, draft.at);
  const v = EVENT_VERSIONS[draft.name];

  const envelope = {
    v,
    at: draft.at,
    data: draft.data,
    context: Option.getOrNull(draft.context),
  } satisfies typeof EventEnvelope.Encoded;

  const entry = await tx.appendEntry(log, {
    kind: eventKind(draft.name),
    data: envelope,
  });

  return {
    id: EntryId.make(entry.id),
    name: draft.name,
    v,
    at: draft.at,
    data: draft.data,
    context: draft.context,
  };
};

const PAGE = 256;

interface ScanResult {
  readonly cursor: EventCursorState;
  readonly found: Option.Option<EntryRecord>;
  readonly count: number;
}

const walk = async (
  tx: Tx,
  from: EventCursorState,
  kinds: ReadonlySet<string>,
  options: { readonly count: boolean; readonly limit: number }
): Promise<ScanResult> => {
  let log = from.logConversationId;
  let after = from.entryId ?? 0;
  let count = 0;

  for (;;) {
    let next: Option.Option<number> = Option.none();
    let page: Cursor | undefined;

    do {
      // oxlint-disable-next-line no-await-in-loop
      const read = await tx.scanEntries(
        {
          conversationId: logId(log),
          minEntryId: piEntryId(EntryId.make(after + 1)),
          order: "ascending",
        },
        PAGE,
        page
      );

      for (const entry of read.items) {
        after = entry.id;

        if (entry.kind === RotatedEntry.kind) {
          next = Option.some(nextLogOf(entry));
          break;
        }

        if (kinds.has(entry.kind)) {
          if (!options.count) {
            return {
              cursor: { logConversationId: log, entryId: entry.id },
              found: Option.some(entry),
              count,
            };
          }

          count += 1;

          if (count >= options.limit) {
            return {
              cursor: { logConversationId: log, entryId: entry.id },
              found: Option.none(),
              count,
            };
          }
        }
      }

      page = Option.isSome(next) ? undefined : read.next;
    } while (page !== undefined);

    if (Option.isNone(next)) {
      return {
        cursor: { logConversationId: log, entryId: after === 0 ? null : after },
        found: Option.none(),
        count,
      };
    }

    log = next.value;
    after = 0;
  }
};

const storedCursor = (
  state: EventsState,
  name: string
): Option.Option<EventCursorState> =>
  Option.map(Option.fromUndefinedOr(state.cursors[name]), (stored) => ({
    logConversationId: stored.logConversationId,
    entryId: stored.entryId,
  }));

const sameCursor = (a: EventCursorState, b: EventCursorState) =>
  a.logConversationId === b.logConversationId && a.entryId === b.entryId;

export const reactorKinds = (target: Reactor): ReadonlySet<string> =>
  new Set(target.events.map(eventKind));

export const nextPending = async (
  tx: Tx,
  from: EventCursorState,
  kinds: ReadonlySet<string>
): Promise<{
  readonly event: Option.Option<EventRecord>;
  readonly cursor: EventCursorState;
}> => {
  const result = await walk(tx, from, kinds, { count: false, limit: 0 });

  return {
    event: Option.map(result.found, readEvent),
    cursor: result.cursor,
  };
};

export const reactOnce = async (
  tx: Tx,
  target: Reactor,
  kinds: ReadonlySet<string>,
  attempt: (event: EventRecord) => void
): Promise<Option.Option<EventRecord>> => {
  const state = await tx.doc(EventsDoc);
  const from = storedCursor(state, target.name);

  if (Option.isNone(from)) {
    if (state.logConversationId !== null) {
      state.cursors[target.name] = await newCursor(
        tx,
        target,
        state.logConversationId
      );
    }

    return Option.none();
  }

  const pending = await nextPending(tx, from.value, kinds);

  if (Option.isSome(pending.event)) {
    attempt(pending.event.value);
    await target.handle(tx, pending.event.value);
  }

  if (!sameCursor(from.value, pending.cursor)) {
    state.cursors[target.name] = { ...pending.cursor };
  }

  return pending.event;
};

export interface DeadLetterState {
  [key: string]: JsonValue;
  reactor: string;
  eventId: number;
  logConversationId: number;
  kind: string;
  error: string;
  failures: number;
  at: number;
}

export const DEAD_LETTERS_KEPT = 200;

export interface DeadLettersState {
  [key: string]: JsonValue;
  items: { [key: string]: DeadLetterState };
}

export const DeadLettersDoc = defineDoc<DeadLettersState>({
  kind: "cairn.event-dead-letters",
  version: 1,
  scope: "session",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export const deadLetterKey = (reactorName: string, eventId: number) =>
  `${reactorName}/${String(eventId)}`;

export interface DeadLetterCause {
  readonly eventId: EntryId;
  readonly error: string;
  readonly failures: number;
  readonly at: number;
}

export const deadLetter = async (
  tx: Tx,
  target: Reactor,
  kinds: ReadonlySet<string>,
  cause: DeadLetterCause
): Promise<Option.Option<DeadLetterState>> => {
  const state = await tx.doc(EventsDoc);
  const from = storedCursor(state, target.name);

  if (Option.isNone(from)) {
    return Option.none();
  }

  const next = await walk(tx, from.value, kinds, { count: false, limit: 0 });

  if (
    Option.isNone(next.found) ||
    next.found.value.id !== Number(cause.eventId)
  ) {
    return Option.none();
  }

  const letter: DeadLetterState = {
    reactor: target.name,
    eventId: next.found.value.id,
    logConversationId: next.cursor.logConversationId,
    kind: next.found.value.kind,
    error: cause.error,
    failures: cause.failures,
    at: cause.at,
  };

  const letters = await tx.doc(DeadLettersDoc);

  letters.items[deadLetterKey(target.name, letter.eventId)] = { ...letter };

  const held = Object.entries(letters.items).toSorted(
    ([, a], [, b]) => a.at - b.at || a.eventId - b.eventId
  );

  for (const [key] of held.slice(
    0,
    Math.max(held.length - DEAD_LETTERS_KEPT, 0)
  )) {
    Reflect.deleteProperty(letters.items, key);
  }

  state.cursors[target.name] = { ...next.cursor };

  return Option.some(letter);
};

export const lagOf = async (
  tx: Tx,
  target: Reactor,
  kinds: ReadonlySet<string>,
  limit: number
): Promise<number> => {
  const state = await tx.doc(EventsDoc);
  const stored = storedCursor(state, target.name);

  let from: EventCursorState;

  if (Option.isSome(stored)) {
    from = stored.value;
  } else if (state.logConversationId === null) {
    return 0;
  } else {
    from = await newCursor(tx, target, state.logConversationId);
  }

  const result = await walk(tx, from, kinds, { count: true, limit });

  return result.count;
};

export const wakesFor = (kind: string, kinds: ReadonlySet<string>) =>
  kinds.has(kind) || kind === RotatedEntry.kind;

export const isLogEntryKind = (kind: string) =>
  kind.startsWith(EVENT_KIND_PREFIX) || kind === RotatedEntry.kind;
