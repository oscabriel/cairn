// The transcript's update, and the two calls the thread page makes into it: `switchThread` when the
// routed thread changes (the old thread's list and open folds are kept, the new one's restored)
// and `afterView` after the page's view changed shape (a first snapshot or a page of history: the
// list forgets the heights of rows that are gone; list/Place.ts keeps what is on screen still).
// Per-thread scroll memory follows t3code's `rememberTimelinePosition` (github.com/pingdotgg/t3code,
// apps/web/src/components/chat/timelineScrollAnchoring.ts at
// fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92) by keeping each thread's whole list Model.

import type { ThreadViewState } from "@cairn/client-logic/ThreadView";
import type { EntryId } from "@cairn/protocol/Ids";
import { ThreadId } from "@cairn/protocol/Ids";
import { Option, Record, Schema } from "effect";
import type { Command } from "effect/ui";
import { UiStruct } from "effect/ui";

import {
  CopyText,
  ExpireCopied,
  LoadEarlier,
  PrepareRetry,
} from "./Command.ts";
import type * as ListModel from "./list/Model.ts";
import * as List from "./list/Update.ts";
import { Events, Message } from "./Message.ts";
import type { Model, QueuedSend, ThreadUi } from "./Model.ts";
import {
  freshUi,
  isQueuedPrompt,
  promptKey,
  sameSends,
  SAVED_THREAD_LIMIT,
} from "./Model.ts";
import { itemKeys, transcriptForKeys } from "./Rows.ts";
import { subagentKeysOf } from "./Subagents.ts";

/** A Command the transcript's update issues; its services are `timelineCommandLayers`. */
export type TimelineCommand = Command.Command<Message, LoadEarlier | CopyText>;

/** What a call into the transcript returns: the next Model and the Commands it issues. */
export interface Return {
  readonly model: Model;
  readonly commands?: ReadonlyArray<TimelineCommand>;
}

/** What the transcript's update returns: a `Return`, and what it asks of the thread page. */
export interface UpdateReturn extends Return {
  readonly outMessage?: Events;
}

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const toggle = (
  ids: ReadonlyArray<string>,
  id: string
): ReadonlyArray<string> =>
  ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];

const modifyList = (
  model: Model,
  change: (list: ListModel.Model) => ListModel.Model
): Model =>
  UiStruct.evolve(model, { ui: (ui) => UiStruct.evolve(ui, { list: change }) });

const modifyUi = (
  model: Model,
  change: (ui: ThreadUi) => ThreadUi
): Return => ({
  model: UiStruct.evolve(model, { ui: change }),
});

const copy = (model: Model, rowId: string, text: string): Return => {
  const version = model.copyVersion + 1;

  return {
    model: UiStruct.evolve(model, { copyVersion: () => version }),
    commands: [CopyText.make({ rowId, text, version })],
  };
};

// A refused clipboard write shows no check (T33).
const completedCopy = (
  model: Model,
  rowId: string,
  version: number,
  copied: boolean
): Return =>
  copied && version === model.copyVersion
    ? {
        model: UiStruct.evolve(model, {
          copiedRowId: () => Option.some(rowId),
        }),
        commands: [ExpireCopied.make({ version })],
      }
    : { model };

const loadEarlier = (
  model: Model,
  threadId: string,
  before: EntryId
): Return => {
  if (model.history === "loading") {
    return { model };
  }

  const request = model.historyRequest + 1;

  return {
    model: UiStruct.evolve(model, {
      history: () => "loading" as const,
      historyRequest: () => request,
    }),
    commands: [LoadEarlier.make({ threadId, request, before })],
  };
};

const isCurrent = (model: Model, threadId: string): boolean =>
  Option.contains(model.threadId, threadId);

/** True for the answer to the latest page request of the thread shown. */
const answersLatest = (
  model: Model,
  threadId: string,
  request: number
): boolean => isCurrent(model, threadId) && request === model.historyRequest;

/** The transcript's update. */
export const update = (model: Model, message: Message): UpdateReturn =>
  Message.match(message, {
    GotListMessage: ({ message: listMessage }) => ({
      model: modifyList(model, (list) => List.update(list, listMessage)),
    }),
    ToggledTurnFold: ({ turnId }) =>
      modifyUi(model, (ui) =>
        UiStruct.evolve(ui, { expandedTurnIds: (ids) => toggle(ids, turnId) })
      ),
    ToggledWorkGroup: ({ groupId }) =>
      modifyUi(model, (ui) =>
        UiStruct.evolve(ui, {
          expandedWorkGroupIds: (ids) => toggle(ids, groupId),
        })
      ),
    ToggledUserMessage: ({ rowId }) =>
      modifyUi(model, (ui) =>
        UiStruct.evolve(ui, {
          expandedUserMessageIds: (ids) => toggle(ids, rowId),
        })
      ),
    ToggledChangedFiles: ({ rowId }) =>
      modifyUi(model, (ui) =>
        UiStruct.evolve(ui, {
          expandedChangedFilesIds: (ids) => toggle(ids, rowId),
        })
      ),
    ClickedScrollToEnd: () => ({ model: modifyList(model, List.scrollToEnd) }),
    ClickedLoadEarlier: ({ before, threadId }) =>
      loadEarlier(model, threadId, before),
    LoadedEarlier: ({ before, page, request, threadId }) =>
      answersLatest(model, threadId, request)
        ? {
            model: UiStruct.evolve(model, { history: () => "idle" as const }),
            outMessage: Events.ReceivedHistory({ before, page }),
          }
        : { model },
    FailedEarlier: ({ request, threadId }) =>
      answersLatest(model, threadId, request)
        ? {
            model: UiStruct.evolve(model, { history: () => "failed" as const }),
          }
        : { model },
    ClickedRetry: ({ attachments, skillRefs, text, threadId, turnId }) =>
      Option.match(decodeThreadId(threadId), {
        onNone: () => ({ model }),
        onSome: (id) =>
          !isCurrent(model, threadId) ||
          Option.contains(model.ui.retriedTurnId, turnId) ||
          isQueuedPrompt(
            model.queuedSends,
            promptKey(text, attachments, skillRefs)
          )
            ? { model }
            : {
                model: UiStruct.evolve(model, {
                  ui: (ui) =>
                    UiStruct.evolve(ui, {
                      retriedTurnId: () => Option.some(turnId),
                    }),
                }),
                commands: [
                  PrepareRetry.make({
                    threadId: id,
                    text,
                    attachments,
                    skillRefs,
                  }),
                ],
              },
      }),
    PreparedRetry: ({ item }) => ({
      model,
      outMessage: Events.RequestedSend({ item }),
    }),
    ClickedOpenDiff: ({ path, turn }) => ({
      model,
      outMessage: Events.RequestedDiff({ turn, path }),
    }),
    ClickedCopy: ({ rowId, text }) => copy(model, rowId, text),
    CompletedCopy: ({ copied, rowId, version }) =>
      completedCopy(model, rowId, version, copied),
    ExpiredCopied: ({ version }) =>
      version === model.copyVersion
        ? {
            model: UiStruct.evolve(model, { copiedRowId: () => Option.none() }),
          }
        : { model },
    LoadedLanguage: ({ language }) =>
      model.highlightedLanguages.includes(language)
        ? { model }
        : {
            model: UiStruct.evolve(model, {
              highlightedLanguages: (languages) => [...languages, language],
            }),
          },
    HighlightedCode: ({ language }) => ({
      model: UiStruct.evolve(model, {
        highlightedLanguages: (languages) =>
          languages.includes(language) ? languages : [...languages, language],
        highlightedCode: (count) => count + 1,
      }),
    }),
    FailedLanguage: () => ({ model }),
  });

const saveCurrent = (model: Model): Pick<Model, "saved" | "savedOrder"> => {
  const savedOrder = Option.match(model.threadId, {
    onNone: () => model.savedOrder,
    onSome: (id) => [...model.savedOrder.filter((other) => other !== id), id],
  }).slice(-SAVED_THREAD_LIMIT);

  const withCurrent = Option.match(model.threadId, {
    onNone: () => model.saved,
    onSome: (id) => Record.set(model.saved, id, model.ui),
  });

  return {
    saved: Record.filter(withCurrent, (_, id) => savedOrder.includes(id)),
    savedOrder,
  };
};

/** The transcript told which sends wait in the outbox for the shown thread. */
export const informQueued = (
  model: Model,
  queuedSends: ReadonlyArray<QueuedSend>
): Model =>
  sameSends(model.queuedSends, queuedSends)
    ? model
    : UiStruct.evolve(model, { queuedSends: () => queuedSends });

/**
 * Shows `threadId`: the current thread's list and open folds are saved, and the new thread's saved
 * ones come back (or a fresh list at its end). A no-op for the thread already shown.
 */
export const switchThread = (
  model: Model,
  threadId: Option.Option<string>
): Return => {
  if (
    Option.getOrUndefined(model.threadId) === Option.getOrUndefined(threadId)
  ) {
    return { model };
  }

  const { saved, savedOrder } = saveCurrent(model);
  const restored = Option.flatMap(threadId, (id) => Record.get(saved, id));

  return {
    model: UiStruct.evolve(model, {
      threadId: () => threadId,
      ui: () => Option.getOrElse(restored, () => freshUi(threadId)),
      saved: () => saved,
      savedOrder: () => savedOrder,
      history: () => "idle" as const,
      // A page still on its way for the thread left answers a request that is no longer latest.
      historyRequest: (request) => request + 1,
      copiedRowId: () => Option.none(),
    }),
  };
};

/**
 * The parts of the page's view whose change replaces rows: how many older entries are paged in
 * front, and whether more remain. None before the first snapshot.
 */
export const HistoryReach = Schema.Option(
  Schema.Struct({ older: Schema.Int, hasMoreHistory: Schema.Boolean })
);

export type HistoryReach = typeof HistoryReach.Type;

/** The shape of the page's view `state`. */
export const historyReachOf = (
  state: Option.Option<ThreadViewState>
): HistoryReach =>
  Option.map(state, (view) => ({
    older: view.older.length,
    hasMoreHistory: view.hasMoreHistory,
  }));

/** True when the view went from `before` to `after` by a snapshot or a page of history. */
export const rowsReplaced = (
  before: HistoryReach,
  after: HistoryReach
): boolean =>
  Option.exists(after, (next) =>
    Option.match(before, {
      onNone: () => true,
      onSome: (previous) =>
        previous.older !== next.older ||
        previous.hasMoreHistory !== next.hasMoreHistory,
    })
  );

/**
 * After the page's view changed shape (its first snapshot, or a page of history in front), the list
 * forgets the heights of rows that are gone. Streaming needs nothing: rows keep their keys.
 */
export const afterView = (
  model: Model,
  before: Option.Option<ThreadViewState>,
  after: Option.Option<ThreadViewState>
): Return => {
  if (
    !rowsReplaced(historyReachOf(before), historyReachOf(after)) ||
    Option.isNone(model.threadId)
  ) {
    return { model };
  }

  // The subagent items' keys too, so their rows keep their heights.
  const keys = new Set([
    ...itemKeys(transcriptForKeys(model.threadId.value, after, model.ui)),
    ...subagentKeysOf(after),
  ]);

  return { model: modifyList(model, (list) => List.keepRows(list, keys)) };
};
