import { AttachmentRef } from "@cairn/protocol/Attachments";
import { commandMintedAtMillis } from "@cairn/protocol/Ids";
import { ThreadLaunchInput } from "@cairn/protocol/Launch";
import {
  SHELL_COMMAND_RESEND_WINDOW,
  ShellCommand,
} from "@cairn/protocol/ShellCommands";
import { SendInput } from "@cairn/protocol/Thread";
import {
  Array,
  Duration,
  Effect,
  Match,
  Option,
  Predicate,
  Schema,
} from "effect";
import { KeyValueStore } from "effect/persistence";
import { UiSchema } from "effect/ui";

import {
  applyListChanges,
  listChanges,
  persistedList,
  mergeList,
  mergeStored,
  readShared,
} from "../storage/TabChanges.ts";
import type { LastRead, Loaded, Synced } from "../storage/TabChanges.ts";

export const OutboxItem = UiSchema.TaggedEnum({
  Send: {
    input: SendInput,
    attachments: Schema.optionalKey(Schema.Array(AttachmentRef)),
  },
  Dispatch: { command: ShellCommand },
  Launch: {
    input: ThreadLaunchInput,
    attachments: Schema.optionalKey(Schema.Array(AttachmentRef)),
  },
});

export type OutboxItem = typeof OutboxItem.Type;

export const outboxAttachments = (
  item: OutboxItem
): ReadonlyArray<AttachmentRef> =>
  OutboxItem.match(item, {
    Send: ({ attachments }) => attachments ?? [],
    Launch: ({ attachments }) => attachments ?? [],
    Dispatch: () => [],
  });

export const withAttachments = (
  item: OutboxItem,
  attachments: ReadonlyArray<AttachmentRef>
): OutboxItem =>
  attachments.length === 0
    ? item
    : OutboxItem.match(item, {
        Send: ({ input }) => OutboxItem.Send({ input, attachments }),
        Launch: ({ input }) => OutboxItem.Launch({ input, attachments }),
        Dispatch: () => item,
      });

export const OUTBOX_STORAGE_KEY = "cairn:outbox:v1";

export const outboxKey = (item: OutboxItem): string =>
  OutboxItem.match(item, {
    Send: ({ input }) => input.input.requestId,
    Dispatch: ({ command }) => command.commandId,
    Launch: ({ input }) => input.commandId,
  });

export const enqueue = (
  outbox: ReadonlyArray<OutboxItem>,
  item: OutboxItem
): ReadonlyArray<OutboxItem> =>
  Array.some(outbox, (waiting) => outboxKey(waiting) === outboxKey(item))
    ? outbox
    : [...outbox, item];

const visitedThread = (item: OutboxItem): Option.Option<string> =>
  Predicate.isTagged(item, "Dispatch") &&
  Predicate.isTagged(item.command, "ThreadVisit")
    ? Option.some(item.command.threadId)
    : Option.none();

export const enqueueDispatch = (
  outbox: ReadonlyArray<OutboxItem>,
  command: ShellCommand,
  inFlight: ReadonlyArray<string>
): ReadonlyArray<OutboxItem> => {
  const item = OutboxItem.Dispatch({ command });

  return Option.match(visitedThread(item), {
    onNone: () => enqueue(outbox, item),
    onSome: (threadId) =>
      enqueue(
        Array.filter(
          outbox,
          (waiting) =>
            inFlight.includes(outboxKey(waiting)) ||
            !Option.contains(visitedThread(waiting), threadId)
        ),
        item
      ),
  });
};

export const outlivedResendWindow = (
  item: OutboxItem,
  nowMillis: number
): boolean =>
  Predicate.isTagged(item, "Dispatch") &&
  nowMillis - commandMintedAtMillis(item.command.commandId) >
    Duration.toMillis(SHELL_COMMAND_RESEND_WINDOW);

const SHELL_LANE = "shell";

const threadLane = (threadId: string): string => `thread:${threadId}`;

const commandThread = (command: ShellCommand): Option.Option<string> =>
  Predicate.hasProperty(command, "threadId") &&
  Predicate.isString(command.threadId)
    ? Option.some(command.threadId)
    : Option.none();

export const outboxLane = (
  item: OutboxItem,
  outbox: ReadonlyArray<OutboxItem>
): string =>
  OutboxItem.match(item, {
    Send: ({ input }) => threadLane(input.threadId),
    Launch: ({ input }) => threadLane(input.threadId),
    Dispatch: ({ command }) =>
      Option.match(
        Option.filter(commandThread(command), (threadId) =>
          Array.some(
            outbox,
            (waiting) =>
              Predicate.isTagged(waiting, "Launch") &&
              waiting.input.threadId === threadId
          )
        ),
        { onNone: () => SHELL_LANE, onSome: threadLane }
      ),
  });

export const remove = (
  outbox: ReadonlyArray<OutboxItem>,
  key: string
): ReadonlyArray<OutboxItem> =>
  Array.filter(outbox, (item) => outboxKey(item) !== key);

export const readyToSend = (
  outbox: ReadonlyArray<OutboxItem>,
  inFlight: ReadonlyArray<string>,
  waiting: ReadonlyArray<string>,
  live: boolean
): ReadonlyArray<OutboxItem> => {
  if (!live) {
    return [];
  }

  const busy = new Set(
    Array.filter(outbox, (item) => {
      const key = outboxKey(item);

      return inFlight.includes(key) || waiting.includes(key);
    }).map((item) => outboxLane(item, outbox))
  );

  const heads = new Map<string, OutboxItem>();

  for (const item of outbox) {
    const lane = outboxLane(item, outbox);

    if (!heads.has(lane)) {
      heads.set(lane, item);
    }
  }

  return [...heads].flatMap(([lane, item]) => (busy.has(lane) ? [] : [item]));
};

const OutboxItemKey = Schema.Union([
  Schema.TaggedStruct("Send", {
    input: Schema.Struct({
      input: Schema.Struct({ requestId: Schema.String }),
    }),
  }),
  Schema.TaggedStruct("Dispatch", {
    command: Schema.Struct({ commandId: Schema.String }),
  }),
  Schema.TaggedStruct("Launch", {
    input: Schema.Struct({ commandId: Schema.String }),
  }),
]);

const decodeOutboxItemKey = Schema.decodeUnknownOption(OutboxItemKey);

const unreadOutboxKey = (json: Schema.Json): Option.Option<string> =>
  Option.map(decodeOutboxItemKey(json), (item) =>
    Match.valueTags(item, {
      Send: ({ input }) => input.input.requestId,
      Dispatch: ({ command }) => command.commandId,
      Launch: ({ input }) => input.commandId,
    })
  );

const persistedOutbox = persistedList(
  Schema.toCodecJson(OutboxItem),
  outboxKey,
  unreadOutboxKey
);

export const readOutbox: Effect.Effect<
  Loaded<ReadonlyArray<OutboxItem>>,
  never,
  KeyValueStore.KeyValueStore
> = readShared(OUTBOX_STORAGE_KEY, persistedOutbox);

export const readOutboxFrom = (
  store: KeyValueStore.KeyValueStore
): Effect.Effect<Loaded<ReadonlyArray<OutboxItem>>> =>
  Effect.provideService(readOutbox, KeyValueStore.KeyValueStore, store);

const outboxChanges = listChanges(outboxKey);

const applyOutboxChanges = applyListChanges(outboxKey);

export const saveOutbox = (
  base: ReadonlyArray<OutboxItem>,
  read: Option.Option<LastRead>,
  outbox: ReadonlyArray<OutboxItem>
): Effect.Effect<
  Option.Option<Synced<ReadonlyArray<OutboxItem>>>,
  never,
  KeyValueStore.KeyValueStore
> =>
  mergeStored(
    OUTBOX_STORAGE_KEY,
    persistedOutbox,
    read,
    mergeList(outboxKey)(base, outbox)
  );

export const saveOutboxTo = (
  store: KeyValueStore.KeyValueStore,
  base: ReadonlyArray<OutboxItem>,
  read: Option.Option<LastRead>,
  outbox: ReadonlyArray<OutboxItem>
): Effect.Effect<Option.Option<Synced<ReadonlyArray<OutboxItem>>>> =>
  Effect.provideService(
    saveOutbox(base, read, outbox),
    KeyValueStore.KeyValueStore,
    store
  );

export const rebaseOutbox = (
  written: ReadonlyArray<OutboxItem>,
  mine: ReadonlyArray<OutboxItem>,
  stored: ReadonlyArray<OutboxItem>
): ReadonlyArray<OutboxItem> =>
  applyOutboxChanges(stored, outboxChanges(written, mine));
