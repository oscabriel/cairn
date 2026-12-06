// The root update: routing, the connection's state machine (Reconnect.ts), the shell, and the
// outbox, as one pure function of the root Model and a Message (`update`), which the root component
// (`View.ts`) runs. The page components keep their own state; what they report arrives as Messages
// (`FrameEvents`), and what the root asks of the composer and the shell goes out as numbered
// requests in their props (`ComposerRequest`, `ShellRequest`), each handled once.

import { applyShellStreamItem } from "@cairn/client-logic/ShellReducer";
import { userPromptsAfter } from "@cairn/client-logic/TimelineEntries";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ConversationView, TurnInput } from "@cairn/protocol/Thread";
import { Array, Equal, Option, Predicate, Record } from "effect";
import { UiStruct } from "effect/ui";

import {
  CheckServerBuild,
  DetectPlatform,
  NavigateInternal,
  SaveOutbox,
  SayHello,
  SendOutboxItem,
  WaitForBackoff,
  WaitToResend,
} from "./Command.ts";
import type { RootCommand } from "./Command.ts";
import { burnBusyBudget } from "./composer/Busy.ts";
import { SCRATCH_DRAFT_KEY } from "./composer/Drafts.ts";
import { ComposerEvents } from "./composer/Message.ts";
import {
  appendAttachmentEvent,
  appendRequest,
  ComposerRequest,
} from "./composer/Model.ts";
import { queuedInputs } from "./composer/Queue.ts";
import { retryDraftId } from "./composer/Update.ts";
import {
  enqueue,
  enqueueDispatch,
  OutboxItem,
  outboxAttachments,
  outboxKey,
  readyToSend,
  remove,
  rebaseOutbox,
  withAttachments,
} from "./connection/Outbox.ts";
import {
  acquired,
  checksBuild,
  elapsed,
  initialConnection,
  isLive,
  lost,
  synchronized,
  woke,
} from "./connection/Reconnect.ts";
import { Message } from "./Message.ts";
import type { AppProps, Model, SentTurn, ShownThread } from "./Model.ts";
import { noThread } from "./Model.ts";
import { WarmChunks } from "./page/Chunks.ts";
import { AppRoute, draftHref } from "./Route.ts";
import { Events as ShellEvents } from "./shell/Message.ts";
import { ShellRequest } from "./shell/Model.ts";
import type { QueuedShellRequest } from "./shell/Model.ts";
import { isCurrent } from "./shell/ShellStore.ts";
import { clearedSince, laterRead } from "./storage/TabChanges.ts";
import type { QueuedSend } from "./timeline/Model.ts";
import { promptKey } from "./timeline/Model.ts";

/** What the root does for one Message: its next Model and the Commands to run. */
export interface Step {
  readonly model: Model;
  readonly commands: ReadonlyArray<RootCommand>;
}

/** One part of an update, run on the Model the parts before it left. */
type Stepper = (model: Model) => Step;

const stay = (model: Model): Step => ({ model, commands: [] });

/** Runs `steppers` in order from `model`, gathering their Commands. */
const combine = (model: Model, steppers: ReadonlyArray<Stepper>): Step =>
  Array.reduce(steppers, stay(model), (done, stepper) => {
    const next = stepper(done.model);

    return next.commands.length === 0
      ? { model: next.model, commands: done.commands }
      : {
          model: next.model,
          commands: [...done.commands, ...next.commands],
        };
  });

const issue =
  (...commands: ReadonlyArray<RootCommand>): Stepper =>
  (model) => ({ model, commands });

/** The thread the route names. */
export const routedThreadId = (route: AppRoute): Option.Option<ThreadId> =>
  AppRoute.match(route, {
    Hero: () => Option.none(),
    Thread: ({ params }) => Option.some(params.threadId),
    Draft: () => Option.none(),
    Settings: () => Option.none(),
    Usage: () => Option.none(),
    NotFound: () => Option.none(),
  });

/** The thread the scratch overlay shows: its scratch thread while open, none while hidden. */
export const scratchThreadId = (model: Model): Option.Option<ThreadId> =>
  model.scratch.isOpen ? model.scratch.threadId : Option.none();

/**
 * The outbox items this tab still sends: every queued item except those it was refused and left
 * for the tab that queued them.
 */
const outboxSent = (model: Model): ReadonlyArray<OutboxItem> =>
  model.outbox.filter((item) => !model.outboxLeft.includes(outboxKey(item)));

/** Whether `threadId`'s launch is on its way: queued in the outbox, or its shell row is preparing. */
export const isLaunching = (model: Model, threadId: ThreadId): boolean =>
  outboxSent(model).some(
    (item) =>
      Predicate.isTagged(item, "Launch") && item.input.threadId === threadId
  ) ||
  Option.exists(model.shell, (shell) =>
    shell.threads.some(
      (thread) => thread.id === threadId && thread.activity === "preparing"
    )
  );

/** The turn an outbox item sends to `threadId`: a send's, or a launch's first message. */
const turnTo = (
  item: OutboxItem,
  threadId: ThreadId
): Option.Option<TurnInput> => {
  if (Predicate.isTagged(item, "Send") && item.input.threadId === threadId) {
    return Option.some(item.input.input);
  }

  return Predicate.isTagged(item, "Launch") && item.input.threadId === threadId
    ? Option.some(item.input.initialMessage)
    : Option.none();
};

/** The thread an outbox item sends a turn to, with that turn; none for a shell command. */
const turnOf = (
  item: OutboxItem
): Option.Option<{ readonly threadId: ThreadId; readonly turn: TurnInput }> =>
  OutboxItem.match(item, {
    Send: ({ input }) =>
      Option.some({ threadId: input.threadId, turn: input.input }),
    Launch: ({ input }) =>
      Option.some({ threadId: input.threadId, turn: input.initialMessage }),
    Dispatch: () => Option.none(),
  });

/** A turn as the transcript draws it, with the names of the attachments this tab knows. */
const queuedSendOf = (
  item: OutboxItem,
  turn: TurnInput,
  sent: boolean
): QueuedSend => {
  const refs = outboxAttachments(item);

  return {
    requestId: outboxKey(item),
    text: turn.text,
    attachments: turn.attachments,
    attachmentNames: turn.attachments.map(
      (attachmentId) =>
        refs.find((ref) => ref.id === attachmentId)?.name ?? "Attachment"
    ),
    skillRefs: turn.skillRefs,
    sent,
  };
};

/**
 * Where a queued turn's own row will come after: a launch's anywhere in its new thread, a send's
 * past the newest entry its thread showed when this tab first saw it queued (`outboxSince`); none
 * for a send this page did not queue, or queued while no page showed its thread's view.
 */
const sinceOf = (model: Model, item: OutboxItem): Option.Option<number> =>
  Predicate.isTagged(item, "Launch")
    ? Option.some(0)
    : Option.flatten(Record.get(model.outboxSince, outboxKey(item)));

/**
 * `since` with the items this page did not queue (read from storage at start, or adopted from
 * another tab) noted as having no entry to come after: the brain may already hold their rows.
 */
const notQueuedHere = (
  since: Model["outboxSince"],
  keys: ReadonlyArray<string>
): Model["outboxSince"] =>
  Array.reduce(keys, since, (noted, key) =>
    Record.set(noted, key, Option.none())
  );

/** The view `page` shows of `threadId`, when it shows that thread and its view arrived. */
const shownView = (
  page: ShownThread,
  threadId: string
): Option.Option<ConversationView> =>
  Option.exists(page.threadId, (id) => id === threadId)
    ? page.view
    : Option.none();

/**
 * Whether `send`'s own row has come in `view`: a user row past `since` with its words,
 * attachments and skills, or, once the brain acknowledged it, its words in the brain's queue
 * (`pi.inbox`), which the composer lists from then on. A send first seen before its thread's view
 * arrived, or one this page did not queue, has no `since`: it is matched only once acknowledged,
 * then against any row, so it never waits for a row that came before it was seen.
 */
const hasCome = (
  view: ConversationView,
  send: QueuedSend,
  since: Option.Option<number>
): boolean => {
  if (Option.isNone(since) && !send.sent) {
    return false;
  }

  const key = promptKey(send.text, send.attachments, send.skillRefs);

  return (
    userPromptsAfter(
      view.entries,
      Option.getOrElse(since, () => -1)
    ).some(
      (prompt) =>
        promptKey(prompt.text, prompt.attachments, prompt.skills) === key
    ) ||
    (send.sent &&
      queuedInputs(Record.get(view.docs, "pi.inbox")).some(
        (input) => input.text === send.text.trim()
      ))
  );
};

/**
 * The sends to `threadId` whose own row `page` does not show yet: those the brain acknowledged
 * (`outboxEchoes`), then those still in the outbox.
 */
export const queuedSendsFor = (
  model: Model,
  page: ShownThread,
  threadId: Option.Option<ThreadId>
): ReadonlyArray<QueuedSend> =>
  Option.match(threadId, {
    onNone: () => [],
    onSome: (id) => {
      const state = shownView(page, id);

      const pending = (send: QueuedSend, since: Option.Option<number>) =>
        !Option.exists(state, (shown) => hasCome(shown, send, since));

      const echoes = model.outboxEchoes.flatMap((awaited) =>
        awaited.threadId === id && pending(awaited.send, awaited.since)
          ? [awaited.send]
          : []
      );

      const queued = outboxSent(model).flatMap((item) =>
        Option.match(turnTo(item, id), {
          onNone: () => [],
          onSome: (turn) => {
            const send = queuedSendOf(item, turn, false);

            return pending(send, sinceOf(model, item)) ? [send] : [];
          },
        })
      );

      return [...echoes, ...queued];
    },
  });

/** The newest entry of `threadId`'s view as a page of `model` shows it, when one does. */
const newestShown = (model: Model, threadId: string): Option.Option<number> =>
  Array.findFirst([model.thread, model.scratchThread], (page) =>
    Option.flatMap(shownView(page, threadId), (view) =>
      Option.fromUndefinedOr(view.entries.at(-1)?.id)
    )
  );

/** The thread `page` shows while its route or the overlay names another: the page is leaving it. */
const leaving = (
  page: ShownThread,
  target: Option.Option<ThreadId>
): Option.Option<ThreadId> =>
  Option.filter(page.threadId, (id) => !Option.contains(target, id));

/**
 * Keeps the pending rows' bookkeeping: notes where each send this page queued starts
 * (`outboxSince`) in the update that first sees it, as none for good when no page showed its
 * thread's view then (a view that comes later may already hold its row), forgets the records of
 * items gone from the outbox, and drops the acknowledged sends whose row came or whose launch
 * failed. A thread a page is leaving (it reports one thread while its route or the overlay names
 * another) has its acknowledged sends dropped: their rows show as the brain's once the page is back.
 */
const trackSends: Stepper = (model) => {
  const left = new Set<string>([
    ...Option.toArray(leaving(model.thread, routedThreadId(model.route))),
    ...Option.toArray(leaving(model.scratchThread, scratchThreadId(model))),
  ]);

  const noted: { [key: string]: Option.Option<number> } = Record.filter(
    model.outboxSince,
    (_, key) => model.outbox.some((item) => outboxKey(item) === key)
  );

  for (const item of model.outbox) {
    if (
      Predicate.isTagged(item, "Send") &&
      !Record.has(noted, outboxKey(item))
    ) {
      noted[outboxKey(item)] = newestShown(model, item.input.threadId);
    }
  }

  const failed = (threadId: string): boolean =>
    Option.exists(model.shell, (shell) =>
      shell.threads.some(
        (thread) => thread.id === threadId && thread.activity === "failed"
      )
    );

  const came = (awaited: Model["outboxEchoes"][number]) =>
    [model.thread, model.scratchThread].some((page) =>
      Option.exists(shownView(page, awaited.threadId), (view) =>
        hasCome(view, awaited.send, awaited.since)
      )
    );

  const echoes = model.outboxEchoes.filter(
    (awaited) =>
      !left.has(awaited.threadId) &&
      !(awaited.launch && failed(awaited.threadId)) &&
      !came(awaited)
  );

  const sameSince =
    Record.size(noted) === Record.size(model.outboxSince) &&
    Record.every(noted, (value, key) => model.outboxSince[key] === value);

  return stay(
    sameSince && echoes.length === model.outboxEchoes.length
      ? model
      : UiStruct.evolve(model, {
          outboxSince: () => (sameSince ? model.outboxSince : noted),
          outboxEchoes: () => echoes,
        })
  );
};

/**
 * Keeps an acknowledged send (or launch) to a thread a page shows as a pending row, marked sent,
 * until its own row comes (`hasCome`): the acknowledgement and the row reach the page in either
 * order, and a launch's first message waits behind its workspace for as long as that takes.
 */
const awaitEcho = (model: Model, key: string): Model["outboxEchoes"] => {
  const awaited = Option.flatMap(
    Array.findFirst(model.outbox, (item) => outboxKey(item) === key),
    (item) =>
      Option.map(
        Option.filter(turnOf(item), ({ threadId }) =>
          [model.thread, model.scratchThread].some((page) =>
            Option.contains(page.threadId, threadId)
          )
        ),
        ({ threadId, turn }) => ({
          threadId,
          send: queuedSendOf(item, turn, true),
          since: sinceOf(model, item),
          launch: Predicate.isTagged(item, "Launch"),
        })
      )
  );

  return Option.isSome(awaited) &&
    !model.outboxEchoes.some(({ send }) => send.requestId === key)
    ? [...model.outboxEchoes, awaited.value]
    : model.outboxEchoes;
};

/** Saves what this tab changed in the outbox since it last read or wrote it. */
const persist: Stepper = (model) => ({
  model,
  commands: [
    SaveOutbox.make({
      base: model.outboxStored,
      read: model.outboxRead,
      outbox: model.outbox,
    }),
  ],
});

/**
 * Sends each lane's head when the connection is live, unless that lane has an item in flight or
 * waiting out its resend backoff (`readyToSend`).
 */
const sendNext: Stepper = (model) => {
  const ready = readyToSend(
    outboxSent(model),
    model.outboxInFlight,
    model.outboxResend,
    isLive(model.connection)
  );

  return ready.length === 0
    ? stay(model)
    : {
        model: UiStruct.evolve(model, {
          outboxInFlight: (inFlight) => [...inFlight, ...ready.map(outboxKey)],
        }),
        commands: ready.map((item) =>
          SendOutboxItem.make({ epoch: model.connection.epoch, item })
        ),
      };
};

/** `keys` without `key`. */
const without = (
  keys: ReadonlyArray<string>,
  key: string
): ReadonlyArray<string> => Array.filter(keys, (other) => other !== key);

/** Queues `item` in the outbox, saves it and sends what is ready. */
const queue =
  (item: OutboxItem): Stepper =>
  (model) =>
    combine(
      UiStruct.evolve(model, { outbox: (outbox) => enqueue(outbox, item) }),
      [persist, sendNext]
    );

/** Opens `url` inside the app, when there is one. */
const navigateTo =
  (url: Option.Option<string>): Stepper =>
  (model) => ({
    model,
    commands: Option.match(url, {
      onNone: () => [],
      onSome: (path) => [NavigateInternal.make({ url: path })],
    }),
  });

/** The current epoch failed: back off, and forget what was in flight on it. */
const enterBackoff: Stepper = (model) => {
  const next = lost(model.connection);

  return {
    model: UiStruct.evolve(model, {
      connection: () => next.connection,
      hello: () => Option.none(),
      outboxInFlight: () => [],
      // The next connection sends each lane's head at once.
      outboxResend: () => [],
    }),
    commands: Option.match(next.wait, {
      onNone: () => [],
      // Dials refused a few times in a row may be a server that moved to another protocol.
      onSome: (wait) =>
        checksBuild(wait.attempt)
          ? [WaitForBackoff.make(wait), CheckServerBuild.make()]
          : [WaitForBackoff.make(wait)],
    }),
  };
};

const isCurrentEpoch = (model: Model, epoch: number): boolean =>
  model.connection.epoch === epoch;

/** Asks the composer for `request`, once. */
const askComposer =
  (request: ComposerRequest): Stepper =>
  (model) =>
    stay(
      UiStruct.evolve(model, {
        composerRequests: (requests) => appendRequest(requests, request),
      })
    );

/** The number of the newest shell request, or 0 for none. */
const lastShellSeq = (requests: ReadonlyArray<QueuedShellRequest>): number =>
  Math.max(0, ...requests.map(({ seq }) => seq));

/** How many numbered shell requests the root keeps: more than one render's worth. */
const SHELL_REQUESTS_KEPT = 32;

/** Asks the shell for `request`, once. */
const askShell =
  (request: ShellRequest): Stepper =>
  (model) =>
    stay(
      UiStruct.evolve(model, {
        shellRequests: (requests) => [
          ...requests.slice(-(SHELL_REQUESTS_KEPT - 1)),
          { seq: lastShellSeq(requests) + 1, request },
        ],
      })
    );

/**
 * The notice raised when storage holds drafts or outbox items this build cannot decode (another
 * build saved them), once for each (`readShared` in `storage/TabChanges.ts`).
 */
export const UNREAD_STORED_NOTICE =
  "Some drafts or unsent changes were saved by another version of Cairn and cannot be used here. They stay on this device, though writing in one of those threads replaces its old draft.";

/** The text of the notice raised when the outbox cannot be saved; it clears once a save works. */
const UNSAVED_NOTICE =
  "Unsent changes could not be saved on this device. Keep this page open until they are sent.";

/**
 * The notice raised when site data was cleared before the brain acknowledged a turn this tab held:
 * the clear stands, and the turn goes back to the composer. One sent on a connection that dropped
 * before its answer may have reached the brain, and the tab cannot tell.
 */
export const CLEARED_NOTICE =
  "Site data was cleared, so your message may not have been sent. It is back in the composer: check the thread before sending it again.";

/** The thread a sent launch makes, when `sent` is a launch. */
const launchedThread = (sent: SentTurn): Option.Option<ThreadId> =>
  Predicate.isTagged(sent.item, "Launch")
    ? Option.some(sent.item.input.threadId)
    : Option.none();

/** The thread a turn goes to; none for a shell command. */
const turnThread = (item: SentTurn["item"]): Option.Option<ThreadId> =>
  OutboxItem.match(item, {
    Send: ({ input }) => Option.some(input.threadId),
    Launch: ({ input }) => Option.some(input.threadId),
    Dispatch: () => Option.none(),
  });

/** True when `threadId` is the scratch overlay's thread. */
const isScratchThread = (model: Model, threadId: ThreadId): boolean =>
  Option.contains(model.scratch.threadId, threadId);

/**
 * Restores the turn `key` names and forgets it. A refused launch the user is waiting on, on its
 * thread's page, opens its draft again. A turn with no record (the page reloaded since it was
 * queued, and records live in memory) comes back from `refused`, the outbox item itself, which
 * keeps its words, settings and attachments' refs.
 */
const restoreSent =
  (key: string, refused: Option.Option<SentTurn["item"]>): Stepper =>
  (model) =>
    Option.match(
      Option.orElse(Record.get(model.sentTurns, key), () =>
        Option.map(refused, (item): SentTurn => ({
          item,
          acknowledged: false,
          // With no record the origin is unknown; the scratch thread's turns go back to the overlay.
          fromScratch: Option.exists(turnThread(item), (threadId) =>
            isScratchThread(model, threadId)
          ),
        }))
      ),
      {
        onNone: () => stay(model),
        onSome: (sent) => {
          const forgotten = UiStruct.evolve(model, {
            sentTurns: (turns) => Record.remove(turns, key),
          });

          const attachments = outboxAttachments(sent.item);

          if (sent.fromScratch) {
            return combine(forgotten, [
              askComposer(
                ComposerRequest.RestoreScratchTurn({
                  item: sent.item,
                  attachments,
                })
              ),
              ...Option.toArray(
                Option.map(launchedThread(sent), (threadId) =>
                  askShell(ShellRequest.ForgetScratchLaunch({ threadId }))
                )
              ),
            ]);
          }

          const reopen = Option.filter(launchedThread(sent), (threadId) =>
            Option.contains(routedThreadId(model.route), threadId)
          );

          return combine(forgotten, [
            askComposer(
              ComposerRequest.RestoreTurn({ item: sent.item, attachments })
            ),
            navigateTo(
              Option.map(reopen, (threadId) =>
                draftHref(retryDraftId(threadId))
              )
            ),
          ]);
        },
      }
    );

/**
 * The record of the turn `key` once the brain acknowledged it, here or in the tab whose answer
 * removed it from the outbox (a tab leaves another's refused turn queued): a launch waits for its
 * shell row, and a send is done.
 */
const settleAcknowledged = (
  turns: Model["sentTurns"],
  key: string
): Model["sentTurns"] =>
  Option.match(Record.get(turns, key), {
    onNone: () => turns,
    onSome: (sent) =>
      Option.isSome(launchedThread(sent))
        ? Record.set(turns, key, { ...sent, acknowledged: true })
        : Record.remove(turns, key),
  });

/**
 * Follows acknowledged launches in the shell: a thread that started forgets its launch, and one
 * whose row failed puts its first message back in a new draft (the thread page links to it).
 */
const followLaunches: Stepper = (model) =>
  Option.match(model.shell, {
    onNone: () => stay(model),
    onSome: (shell) => {
      const settled = Record.toEntries(model.sentTurns).flatMap(
        ([key, sent]) => {
          if (!sent.acknowledged) {
            return [];
          }

          return Option.match(
            Option.flatMap(launchedThread(sent), (threadId) =>
              Array.findFirst(shell.threads, (row) => row.id === threadId)
            ),
            {
              onNone: () => [],
              onSome: (row) =>
                row.activity === "preparing"
                  ? []
                  : [{ key, failed: row.activity === "failed" }],
            }
          );
        }
      );

      return combine(
        model,
        settled.map(({ failed, key }): Stepper =>
          failed
            ? restoreSent(key, Option.none())
            : (current) =>
                stay(
                  UiStruct.evolve(current, {
                    sentTurns: (turns) => Record.remove(turns, key),
                  })
                )
        )
      );
    },
  });

/**
 * A turn the composer submitted: into the outbox with its attachments' refs, kept until the brain
 * has it, and the page opened where the composer asked. A scratch turn (by the draft it was sent
 * from, whether the overlay still shows or not) goes back to the overlay if refused, and the thread
 * its first message launches is the overlay's from now on (U-16).
 */
const submitted =
  (
    draftKey: string,
    turn: OutboxItem,
    attachments: Parameters<typeof withAttachments>[1],
    url: Option.Option<string>
  ): Stepper =>
  (model) => {
    const fromScratch = draftKey === SCRATCH_DRAFT_KEY;
    const item = withAttachments(turn, attachments);

    return combine(
      UiStruct.evolve(model, {
        outbox: (outbox) => enqueue(outbox, item),
        sentTurns: (sent) =>
          Predicate.isTagged(item, "Dispatch")
            ? sent
            : Record.set(sent, outboxKey(item), {
                item,
                acknowledged: false,
                fromScratch,
              }),
        composerActivity: (activity) => ({
          ...activity,
          sends: activity.sends + 1,
        }),
      }),
      [
        persist,
        sendNext,
        (next) =>
          fromScratch && Predicate.isTagged(item, "Launch")
            ? askShell(
                ShellRequest.AdoptScratchThread({
                  threadId: item.input.threadId,
                })
              )(next)
            : stay(next),
        navigateTo(url),
      ]
    );
  };

/** Whether a thread is open, so the request card's typing guard hears keystrokes even before a request lands. */
const cardWatchesTyping = (model: Model): boolean =>
  Predicate.isTagged(model.route, "Thread");

/** What the composer reports: a turn to send, and what the shell, the card and the notice follow. */
const composerStep = (
  reported: Extract<Message, { _tag: "GotComposerEvent" }>["event"]
): Stepper =>
  ComposerEvents.match(reported, {
    Submitted: (event) =>
      submitted(
        event.draftKey,
        event.item,
        event.attachments,
        event.navigateTo
      ),
    // The shell owns the add-project picker, and its rail follows the draft's project.
    RequestedAddProject: () => askShell(ShellRequest.OpenAddProject()),
    ChoseDraftProject: ({ projectId }) =>
      askShell(ShellRequest.FollowDraftProject({ projectId })),
    FoundUnreadDrafts: () => (model: Model) =>
      stay(
        UiStruct.evolve(model, {
          notice: () => Option.some(UNREAD_STORED_NOTICE),
        })
      ),
    Focused: () => (model: Model) =>
      stay(
        model.composerActivity.focused
          ? model
          : UiStruct.evolve(model, {
              composerActivity: (activity) => ({ ...activity, focused: true }),
            })
      ),
    Blurred: () => (model: Model) =>
      stay(
        model.composerActivity.focused
          ? UiStruct.evolve(model, {
              composerActivity: (activity) => ({
                ...activity,
                focused: false,
              }),
            })
          : model
      ),
    // A keystroke reaches the request card only while the thread has decision records to hold
    // back, so typing elsewhere changes nothing the card or the page reads.
    Typed: () => (model: Model) =>
      stay(
        cardWatchesTyping(model)
          ? UiStruct.evolve(model, {
              composerActivity: (activity) => ({
                ...activity,
                keystrokes: activity.keystrokes + 1,
              }),
            })
          : model
      ),
    ChangedDraftKey:
      ({ draftKey }) =>
      (model: Model) =>
        stay(UiStruct.evolve(model, { composerDraftKey: () => draftKey })),
    ReportedDrafts:
      ({ projectId, retryDraftIds }) =>
      (model: Model) =>
        stay(
          UiStruct.evolve(model, {
            draftProjectId: () => projectId,
            retryDrafts: () => retryDraftIds,
          })
        ),
  });

/** A thread page's report: what it shows, or a Retry from its transcript for the outbox. */
const threadStep =
  (
    event: Extract<Message, { _tag: "GotThreadEvent" }>["event"],
    page: "thread" | "scratchThread"
  ): Stepper =>
  (model) => {
    if (Predicate.isTagged(event, "RequestedSend")) {
      return queue(event.item)(model);
    }

    const shown: ShownThread = {
      threadId: event.threadId,
      view: event.view,
      older: event.older,
      diffOpen: event.diffOpen,
    };

    return stay(
      page === "thread"
        ? UiStruct.evolve(model, { thread: () => shown })
        : UiStruct.evolve(model, { scratchThread: () => shown })
    );
  };

/** What the shell asks of the root. */
const shellStep = (
  asked: Extract<Message, { _tag: "GotShellEvent" }>["event"]
): Stepper =>
  ShellEvents.match(asked, {
    RequestedOutbox: (event) => (model: Model) =>
      combine(model, [queue(event.item), navigateTo(event.navigateTo)]),
    RequestedNavigate: ({ url }) => issue(NavigateInternal.make({ url })),
    RequestedDispatch:
      ({ command }) =>
      (model: Model) =>
        combine(
          UiStruct.evolve(model, {
            outbox: (outbox) =>
              enqueueDispatch(outbox, command, model.outboxInFlight),
          }),
          [persist, sendNext]
        ),
    // The draft holds its project before its page opens, so the hero launches where the rail says.
    RequestedProjectDraft:
      ({ draftId, projectId }) =>
      (model: Model) =>
        combine(model, [
          askComposer(ComposerRequest.PickDraftProject({ draftId, projectId })),
          issue(NavigateInternal.make({ url: draftHref(draftId) })),
        ]),
    ChangedScratch:
      ({ isOpen, threadId }) =>
      (model: Model) =>
        stay(UiStruct.evolve(model, { scratch: () => ({ isOpen, threadId }) })),
  });

/** The answer to a save of the outbox: rebase on what storage holds now (`rebaseOutbox`). */
const savedOutbox = (
  written: ReadonlyArray<OutboxItem>,
  stored: Option.Option<ReadonlyArray<OutboxItem>>,
  read: Extract<Message, { _tag: "CompletedSaveOutbox" }>["read"]
): Stepper => {
  const onSaved =
    (saved: ReadonlyArray<OutboxItem>): Stepper =>
    (model) => {
      const cleared = clearedSince(model.outboxRead, read);
      const rebased = rebaseOutbox(written, model.outbox, saved);

      // Storage was cleared under this tab. An item in flight has left the browser: it stays,
      // the head of its lane, for its own answer to settle or resend it with the same id (a
      // turn sent again from its draft would get new ids, and the brain would admit it twice).
      const inFlight = cleared
        ? Array.filter(
            model.outbox,
            (item) =>
              model.outboxInFlight.includes(outboxKey(item)) &&
              !rebased.some((other) => outboxKey(other) === outboxKey(item))
          )
        : [];

      const outbox = [...inFlight, ...rebased];
      const keys = outbox.map(outboxKey);
      const held = model.outbox.map(outboxKey);
      const gone = Array.filter(held, (key) => !keys.includes(key));
      const adopting = Array.filter(keys, (key) => !held.includes(key));

      // Every other turn this tab holds and the brain has not acknowledged was taken by the
      // clear, not settled by another tab, so it goes back to its draft, unsent: from its
      // record, or from the item itself when the page reloaded since (records live in memory).
      // Another tab's turn is that tab's to put back.
      const taken = cleared
        ? Array.filter(
            model.outbox,
            (item) =>
              gone.includes(outboxKey(item)) &&
              !Predicate.isTagged(item, "Dispatch") &&
              !model.outboxAdopted.includes(outboxKey(item)) &&
              !Option.exists(
                Record.get(model.sentTurns, outboxKey(item)),
                (sent) => sent.acknowledged
              )
          )
        : [];

      const takenKeys = new Set(taken.map(outboxKey));

      const settled = Array.filter(gone, (key) => !takenKeys.has(key));

      return combine(
        UiStruct.evolve(model, {
          outbox: () => outbox,
          outboxStored: () => saved,
          outboxRead: (last) => laterRead(read, last),
          outboxAdopted: (adopted) => [
            ...Array.filter(adopted, (key) => keys.includes(key)),
            ...adopting,
          ],
          outboxSince: (since) => notQueuedHere(since, adopting),
          outboxLeft: (left) => Array.filter(left, (key) => keys.includes(key)),
          sentTurns: (turns) =>
            Array.reduce(settled, turns, settleAcknowledged),
          notice: (notice) =>
            taken.length > 0
              ? Option.some(CLEARED_NOTICE)
              : Option.filter(notice, (text) => text !== UNSAVED_NOTICE),
        }),
        [
          ...taken.map((item) =>
            restoreSent(outboxKey(item), Option.some(item))
          ),
          sendNext,
          followLaunches,
        ]
      );
    };

  return Option.match(stored, {
    onNone: () => (model: Model) =>
      stay(
        UiStruct.evolve(model, { notice: () => Option.some(UNSAVED_NOTICE) })
      ),
    onSome: onSaved,
  });
};

/** A send that failed: kept for a resend, left to the tab that queued it, or put back. */
const failedItem =
  (failure: Extract<Message, { _tag: "FailedOutboxItem" }>): Stepper =>
  (model) => {
    const { epoch, key, message, retryable, transport } = failure;

    if (!isCurrentEpoch(model, epoch)) {
      return stay(model);
    }

    if (retryable && transport) {
      // Left at its lane's head; the connection reports the loss and the next live one sends it.
      return stay(
        UiStruct.evolve(model, {
          outboxInFlight: (inFlight) => without(inFlight, key),
        })
      );
    }

    if (retryable) {
      // The brain answered "not now" on a socket that stays up: sent again after a backoff
      // (or by the next connection, if this one drops first); its lane waits, the others go on.
      const attempt = (model.outboxAttempt[key] ?? 0) + 1;

      return {
        model: UiStruct.evolve(model, {
          outboxInFlight: (inFlight) => without(inFlight, key),
          outboxAttempt: (attempts) => Record.set(attempts, key, attempt),
          outboxResend: (waiting) => [...without(waiting, key), key],
        }),
        commands: [WaitToResend.make({ epoch, key, attempt })],
      };
    }

    const refused = Array.findFirst(
      model.outbox,
      (item) => outboxKey(item) === key
    );

    // Another tab's turn stays queued for that tab, to put back in the tab it was written in.
    if (
      model.outboxAdopted.includes(key) &&
      Option.exists(refused, (item) => !Predicate.isTagged(item, "Dispatch"))
    ) {
      return sendNext(
        UiStruct.evolve(model, {
          outboxInFlight: (inFlight) => without(inFlight, key),
          outboxAttempt: (attempts) => Record.remove(attempts, key),
          outboxLeft: (left) => [...left, key],
          notice: () => Option.some(message),
        })
      );
    }

    return combine(
      UiStruct.evolve(model, {
        outbox: (outbox) => remove(outbox, key),
        outboxInFlight: (inFlight) => without(inFlight, key),
        outboxAttempt: (attempts) => Record.remove(attempts, key),
        notice: () => Option.some(message),
      }),
      [
        restoreSent(
          key,
          model.outboxAdopted.includes(key) ? Option.none() : refused
        ),
        persist,
        sendNext,
      ]
    );
  };

const step = (received: Message): Stepper =>
  Message.match(received, {
    ChangedRoute:
      ({ route }) =>
      (model: Model) =>
        stay(
          Equal.equals(route, model.route)
            ? model
            : UiStruct.evolve(model, { route: () => route })
        ),

    AcquiredConnection:
      ({ epoch }) =>
      (model: Model) => {
        if (!isCurrentEpoch(model, epoch)) {
          return stay(model);
        }

        const connection = acquired(model.connection);

        return Equal.equals(connection, model.connection)
          ? stay(model)
          : {
              model: UiStruct.evolve(model, { connection: () => connection }),
              commands: [SayHello.make({ epoch: connection.epoch })],
            };
      },
    FailedAcquireConnection:
      ({ epoch }) =>
      (model: Model) =>
        isCurrentEpoch(model, epoch) ? enterBackoff(model) : stay(model),
    LostConnection:
      ({ epoch }) =>
      (model: Model) =>
        isCurrentEpoch(model, epoch) ? enterBackoff(model) : stay(model),
    ElapsedBackoff:
      ({ attempt, epoch }) =>
      (model: Model) =>
        stay(
          UiStruct.evolve(model, {
            connection: (connection) => elapsed(connection, epoch, attempt),
          })
        ),
    WokeUp: () => (model: Model) =>
      stay(UiStruct.evolve(model, { connection: woke })),

    SucceededHello:
      ({ epoch, hello }) =>
      (model: Model) =>
        stay(
          isCurrentEpoch(model, epoch)
            ? UiStruct.evolve(model, { hello: () => Option.some(hello) })
            : model
        ),
    ReceivedShellItem:
      ({ epoch, item }) =>
      (model: Model) => {
        if (!isCurrentEpoch(model, epoch)) {
          return stay(model);
        }

        const shell = applyShellStreamItem(model.shell, item);

        // Live needs both: the stream says the replay is done, and there is a shell to be current.
        const next = UiStruct.evolve(model, {
          shell: () => shell,
          connection: (connection) =>
            isCurrent(item) && Option.isSome(shell)
              ? synchronized(connection)
              : connection,
        });

        return combine(next, [sendNext, followLaunches]);
      },

    QueuedOutboxItem: ({ item }) => queue(item),
    AcknowledgedOutboxItem:
      ({ epoch, key }) =>
      (model: Model) =>
        // An acknowledgement from an earlier epoch still means the brain has the item.
        combine(
          UiStruct.evolve(model, {
            outbox: (outbox) => remove(outbox, key),
            outboxInFlight: (inFlight) =>
              isCurrentEpoch(model, epoch) ? without(inFlight, key) : inFlight,
            outboxAttempt: (attempts) => Record.remove(attempts, key),
            outboxResend: (waiting) => without(waiting, key),
            sentTurns: (turns) => settleAcknowledged(turns, key),
            // Its pending row stays until its own row comes, not only until this answer.
            outboxEchoes: () => awaitEcho(model, key),
          }),
          [persist, sendNext, followLaunches]
        ),
    FailedOutboxItem: (failure) => failedItem(failure),
    ElapsedResend:
      ({ epoch, key }) =>
      (model: Model) =>
        // A timer from an earlier epoch, or for an item no longer waiting, sends nothing; the wait
        // over, the head goes (this item, unless another tab's answer removed it meanwhile).
        isCurrentEpoch(model, epoch) && model.outboxResend.includes(key)
          ? sendNext(
              UiStruct.evolve(model, {
                outboxResend: (waiting) => without(waiting, key),
              })
            )
          : stay(model),
    // Saving merges into what the other tab wrote, and its answer brings those items here.
    ChangedStoredOutbox: () => persist,
    CompletedSaveOutbox: ({ read, stored, written }) =>
      savedOutbox(written, stored, read),
    DetectedPlatform:
      ({ isMac }) =>
      (model: Model) =>
        stay(
          model.isMac === isMac
            ? model
            : UiStruct.evolve(model, { isMac: () => isMac })
        ),

    GotPushEvent: ({ event }) =>
      issue(NavigateInternal.make({ url: event.path })),
    GotAttachmentsEvent:
      ({ event }) =>
      (model: Model) =>
        stay(
          UiStruct.evolve(model, {
            attachmentEvents: (events) => appendAttachmentEvent(events, event),
          })
        ),

    GotComposerEvent: ({ event }) => composerStep(event),
    GotThreadEvent: ({ event }) => threadStep(event, "thread"),
    GotScratchThreadEvent: ({ event }) => threadStep(event, "scratchThread"),
    GotShellEvent: ({ event }) => shellStep(event),
    // The words typed on a request that closed under them go into the thread's draft (look L7).
    GotRequestCardEvent: ({ event }) =>
      askComposer(
        ComposerRequest.CarryIntoDraft({
          threadId: event.threadId,
          text: event.text,
        })
      ),
    ClickedDiffToggle: () => (model: Model) =>
      stay(UiStruct.evolve(model, { toggleDiffSeq: (seq) => seq + 1 })),
    DismissedNotice: () => (model: Model) =>
      stay(
        Option.isNone(model.notice)
          ? model
          : UiStruct.evolve(model, { notice: () => Option.none() })
      ),
  });

/** The root update: the Message's own step, then the pending rows' bookkeeping. */
export const update = (model: Model, message: Message): Step => {
  burnBusyBudget();

  return combine(model, [step(message), trackSends]);
};

/** The first Model: the route, the boot shell and the saved outbox; the connection starts now. */
export const init = ({ flags, route }: AppProps): Step => ({
  model: {
    route,
    connection: initialConnection,
    hello: Option.none(),
    shell: Option.map(flags.boot, (boot) => boot.shell),
    isMac: false,
    outbox: flags.outbox,
    outboxStored: flags.outbox,
    outboxRead: flags.outboxRead,
    outboxInFlight: [],
    outboxAttempt: {},
    outboxResend: [],
    sentTurns: {},
    outboxSince: notQueuedHere({}, flags.outbox.map(outboxKey)),
    outboxEchoes: [],
    outboxAdopted: [],
    outboxLeft: [],
    notice: flags.outboxUnread
      ? Option.some(UNREAD_STORED_NOTICE)
      : Option.none(),
    thread: noThread,
    scratchThread: noThread,
    scratch: { isOpen: false, threadId: Option.none() },
    composerDraftKey: Option.none(),
    draftProjectId: Option.none(),
    retryDrafts: [],
    attachmentEvents: [],
    composerRequests: [],
    shellRequests: [],
    composerActivity: { focused: false, keystrokes: 0, sends: 0 },
    toggleDiffSeq: 0,
  },
  commands: [DetectPlatform.make(), WarmChunks.make()],
});
