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

export interface Step {
  readonly model: Model;
  readonly commands: ReadonlyArray<RootCommand>;
}

type Stepper = (model: Model) => Step;

const stay = (model: Model): Step => ({ model, commands: [] });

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

export const routedThreadId = (route: AppRoute): Option.Option<ThreadId> =>
  AppRoute.match(route, {
    Hero: () => Option.none(),
    Thread: ({ params }) => Option.some(params.threadId),
    Draft: () => Option.none(),
    Settings: () => Option.none(),
    Usage: () => Option.none(),
    NotFound: () => Option.none(),
  });

export const scratchThreadId = (model: Model): Option.Option<ThreadId> =>
  model.scratch.isOpen ? model.scratch.threadId : Option.none();

const outboxSent = (model: Model): ReadonlyArray<OutboxItem> =>
  model.outbox.filter((item) => !model.outboxLeft.includes(outboxKey(item)));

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

const sinceOf = (model: Model, item: OutboxItem): Option.Option<number> =>
  Predicate.isTagged(item, "Launch")
    ? Option.some(0)
    : Option.flatten(Record.get(model.outboxSince, outboxKey(item)));

const notQueuedHere = (
  since: Model["outboxSince"],
  keys: ReadonlyArray<string>
): Model["outboxSince"] =>
  Array.reduce(keys, since, (noted, key) =>
    Record.set(noted, key, Option.none())
  );

const shownView = (
  page: ShownThread,
  threadId: string
): Option.Option<ConversationView> =>
  Option.exists(page.threadId, (id) => id === threadId)
    ? page.view
    : Option.none();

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

const newestShown = (model: Model, threadId: string): Option.Option<number> =>
  Array.findFirst([model.thread, model.scratchThread], (page) =>
    Option.flatMap(shownView(page, threadId), (view) =>
      Option.fromUndefinedOr(view.entries.at(-1)?.id)
    )
  );

const leaving = (
  page: ShownThread,
  target: Option.Option<ThreadId>
): Option.Option<ThreadId> =>
  Option.filter(page.threadId, (id) => !Option.contains(target, id));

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

const without = (
  keys: ReadonlyArray<string>,
  key: string
): ReadonlyArray<string> => Array.filter(keys, (other) => other !== key);

const queue =
  (item: OutboxItem): Stepper =>
  (model) =>
    combine(
      UiStruct.evolve(model, { outbox: (outbox) => enqueue(outbox, item) }),
      [persist, sendNext]
    );

const navigateTo =
  (url: Option.Option<string>): Stepper =>
  (model) => ({
    model,
    commands: Option.match(url, {
      onNone: () => [],
      onSome: (path) => [NavigateInternal.make({ url: path })],
    }),
  });

const enterBackoff: Stepper = (model) => {
  const next = lost(model.connection);

  return {
    model: UiStruct.evolve(model, {
      connection: () => next.connection,
      hello: () => Option.none(),
      outboxInFlight: () => [],
      outboxResend: () => [],
    }),
    commands: Option.match(next.wait, {
      onNone: () => [],
      onSome: (wait) =>
        checksBuild(wait.attempt)
          ? [WaitForBackoff.make(wait), CheckServerBuild.make()]
          : [WaitForBackoff.make(wait)],
    }),
  };
};

const isCurrentEpoch = (model: Model, epoch: number): boolean =>
  model.connection.epoch === epoch;

const askComposer =
  (request: ComposerRequest): Stepper =>
  (model) =>
    stay(
      UiStruct.evolve(model, {
        composerRequests: (requests) => appendRequest(requests, request),
      })
    );

const lastShellSeq = (requests: ReadonlyArray<QueuedShellRequest>): number =>
  Math.max(0, ...requests.map(({ seq }) => seq));

const SHELL_REQUESTS_KEPT = 32;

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

export const UNREAD_STORED_NOTICE =
  "Some drafts or unsent changes were saved by another version of Cairn and cannot be used here. They stay on this device, though writing in one of those threads replaces its old draft.";

const UNSAVED_NOTICE =
  "Unsent changes could not be saved on this device. Keep this page open until they are sent.";

export const CLEARED_NOTICE =
  "Site data was cleared, so your message may not have been sent. It is back in the composer: check the thread before sending it again.";

const launchedThread = (sent: SentTurn): Option.Option<ThreadId> =>
  Predicate.isTagged(sent.item, "Launch")
    ? Option.some(sent.item.input.threadId)
    : Option.none();

const turnThread = (item: SentTurn["item"]): Option.Option<ThreadId> =>
  OutboxItem.match(item, {
    Send: ({ input }) => Option.some(input.threadId),
    Launch: ({ input }) => Option.some(input.threadId),
    Dispatch: () => Option.none(),
  });

const isScratchThread = (model: Model, threadId: ThreadId): boolean =>
  Option.contains(model.scratch.threadId, threadId);

const restoreSent =
  (key: string, refused: Option.Option<SentTurn["item"]>): Stepper =>
  (model) =>
    Option.match(
      Option.orElse(Record.get(model.sentTurns, key), () =>
        Option.map(refused, (item): SentTurn => ({
          item,
          acknowledged: false,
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

const cardWatchesTyping = (model: Model): boolean =>
  Predicate.isTagged(model.route, "Thread");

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

const failedItem =
  (failure: Extract<Message, { _tag: "FailedOutboxItem" }>): Stepper =>
  (model) => {
    const { epoch, key, message, retryable, transport } = failure;

    if (!isCurrentEpoch(model, epoch)) {
      return stay(model);
    }

    if (retryable && transport) {
      return stay(
        UiStruct.evolve(model, {
          outboxInFlight: (inFlight) => without(inFlight, key),
        })
      );
    }

    if (retryable) {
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
        combine(
          UiStruct.evolve(model, {
            outbox: (outbox) => remove(outbox, key),
            outboxInFlight: (inFlight) =>
              isCurrentEpoch(model, epoch) ? without(inFlight, key) : inFlight,
            outboxAttempt: (attempts) => Record.remove(attempts, key),
            outboxResend: (waiting) => without(waiting, key),
            sentTurns: (turns) => settleAcknowledged(turns, key),
            outboxEchoes: () => awaitEcho(model, key),
          }),
          [persist, sendNext, followLaunches]
        ),
    FailedOutboxItem: (failure) => failedItem(failure),
    ElapsedResend:
      ({ epoch, key }) =>
      (model: Model) =>
        isCurrentEpoch(model, epoch) && model.outboxResend.includes(key)
          ? sendNext(
              UiStruct.evolve(model, {
                outboxResend: (waiting) => without(waiting, key),
              })
            )
          : stay(model),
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

export const update = (model: Model, message: Message): Step => {
  burnBusyBudget();

  return combine(model, [step(message), trackSends]);
};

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
