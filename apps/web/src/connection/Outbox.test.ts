import { AttachmentId, CommandId, ThreadId } from "@cairn/protocol/Ids";
import { ShellSynchronizedItem } from "@cairn/protocol/Shell";
import {
  SHELL_COMMAND_RESEND_WINDOW,
  ThreadVisit,
} from "@cairn/protocol/ShellCommands";
import {
  Array,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { describe, expect, it } from "vitest";

import {
  rootCommandLayers,
  SaveOutbox,
  SayHello,
  SendOutboxItem,
  WaitForBackoff,
  WaitToResend,
} from "../Command.ts";
import { ComposerEvents } from "../composer/Message.ts";
import { ComposerRequest } from "../composer/Model.ts";
import { composerPropsOf } from "../Frame.ts";
import { Message } from "../Message.ts";
import type { Model } from "../Model.ts";
import {
  Command,
  given,
  message,
  model,
  nameOf,
  names,
  story,
} from "../RootStory.ts";
import { AppRoute } from "../Route.ts";
import { REMOVAL_MEMORY_MS } from "../storage/TabChanges.ts";
import {
  connectingModel,
  hello,
  launchItem,
  liveModel,
  sendItem,
} from "../TestFixtures.ts";
import {
  CLEARED_NOTICE,
  init,
  queuedSendsFor,
  routedThreadId,
  UNREAD_STORED_NOTICE,
  update,
} from "../Update.ts";
import type { Step } from "../Update.ts";
import { CairnConnection } from "./Connection.ts";
import {
  enqueue,
  enqueueDispatch,
  OUTBOX_STORAGE_KEY,
  OutboxItem,
  outboxKey,
  readOutbox,
  saveOutbox,
} from "./Outbox.ts";

const storedOutbox = Effect.map(readOutbox, ({ value }) => value);

const readTold = Effect.map(readOutbox, ({ tell, value }) => ({ value, tell }));

const first = sendItem("request-1");

const second = sendItem("request-2");

const synchronizedItem = ShellSynchronizedItem.make({});

const savedAs = (outbox: ReadonlyArray<OutboxItem>) =>
  Message.CompletedSaveOutbox({
    written: outbox,
    stored: Option.some(outbox),
    read: Option.none(),
  });

const turnText = (item: OutboxItem): string =>
  OutboxItem.match(item, {
    Send: ({ input }) => input.input.text,
    Launch: ({ input }) => input.initialMessage.text,
    Dispatch: () => "",
  });

const restored = (current: Model) =>
  current.composerRequests.flatMap(({ request }) =>
    ComposerRequest.match(request, {
      RestoreTurn: ({ attachments, item }) => [
        {
          to: "draft",
          text: turnText(item),
          attachments: attachments.map(({ id }) => id),
        },
      ],
      RestoreScratchTurn: ({ attachments, item }) => [
        {
          to: "scratch",
          text: turnText(item),
          attachments: attachments.map(({ id }) => id),
        },
      ],
      CarryIntoDraft: () => [],
      PickDraftProject: () => [],
    })
  );

const failure = (answer: Message) =>
  Predicate.isTagged(answer, "FailedOutboxItem")
    ? Option.some({
        key: answer.key,
        retryable: answer.retryable,
        transport: answer.transport,
      })
    : Option.none();

const visit = (commandId: string, at: string) =>
  ThreadVisit.make({
    commandId: CommandId.make(commandId),
    threadId: ThreadId.make("01890a5d-ac96-774b-bcce-b302099a8057"),
    at: DateTime.makeUnsafe(at),
  });

const fromNewerBuild = (item: OutboxItem) =>
  Effect.map(
    Schema.encodeEffect(Schema.toCodecJson(OutboxItem))(item),
    (json) =>
      JSON.stringify(json).replace(
        '"whenBusy":"followUp"',
        '"whenBusy":"sideways"'
      )
  );

const THREAD = "01890a5d-ac96-774b-bcce-b302099a8057";

const OTHER_THREAD = "01890a5d-ac96-774b-bcce-b302099a9999";

const sendTo = (threadId: string, requestId: string): OutboxItem =>
  OutboxItem.match(sendItem(requestId), {
    Send: ({ input }) =>
      OutboxItem.Send({
        input: { ...input, threadId: ThreadId.make(threadId) },
      }),
    Dispatch: (item) => OutboxItem.Dispatch(item),
    Launch: (item) => OutboxItem.Launch(item),
  });

const notice = (outboxUnread: boolean) =>
  init({
    route: AppRoute.Hero(),
    flags: {
      boot: Option.none(),
      outbox: [first],
      outboxRead: Option.none(),
      outboxUnread,
    },
  }).model.notice;

const draftOf = (current: Model) => ({
  outbox: current.outbox.map(outboxKey),
  restored: restored(current),
  notice: current.notice,
});

describe("the outbox's lanes", () => {
  const held = launchItem(OTHER_THREAD);

  const heldKey = outboxKey(held);

  it("sends to another thread while a launch is held, and keeps one item in flight per thread", () => {
    const later = sendTo(OTHER_THREAD, "request-9");

    const queued = update(
      {
        ...liveModel(0),
        outbox: [held],
        outboxStored: [held],
        outboxInFlight: [heldKey],
      },
      Message.QueuedOutboxItem({ item: first })
    );

    const behind = update(
      queued.model,
      Message.QueuedOutboxItem({ item: later })
    );

    const acknowledged = update(
      behind.model,
      Message.AcknowledgedOutboxItem({ epoch: 0, key: heldKey })
    );

    expect({
      queued: names(queued),
      queuedInFlight: queued.model.outboxInFlight,
      behind: names(behind),
      acknowledged: names(acknowledged),
      acknowledgedInFlight: acknowledged.model.outboxInFlight,
    }).toStrictEqual({
      queued: [nameOf(SaveOutbox), nameOf(SendOutboxItem)],
      queuedInFlight: [heldKey, "request-1"],
      behind: [nameOf(SaveOutbox)],
      acknowledged: [nameOf(SaveOutbox), nameOf(SendOutboxItem)],
      acknowledgedInFlight: ["request-1", "request-9"],
    });
  });

  it("sends a shell command beside a thread's send, and holds one naming a launching thread behind its launch", () => {
    const launching = launchItem(THREAD);

    const visitIt = OutboxItem.Dispatch({
      command: visit(
        "01890a5d-ac96-774b-bcce-b302099a0000",
        "2026-10-24T10:00:00Z"
      ),
    });

    const elsewhere = OutboxItem.Dispatch({
      command: ThreadVisit.make({
        commandId: CommandId.make("01890a5d-ac96-774b-bcce-b302099a0001"),
        threadId: ThreadId.make(OTHER_THREAD),
        at: DateTime.makeUnsafe("2026-10-24T10:00:01Z"),
      }),
    });

    const woken = update(
      {
        ...liveModel(0),
        outbox: [launching, visitIt, elsewhere],
        outboxStored: [launching, visitIt, elsewhere],
        outboxInFlight: [outboxKey(launching)],
      },
      Message.ReceivedShellItem({ epoch: 0, item: synchronizedItem })
    );

    expect(woken.model.outboxInFlight).toStrictEqual([
      outboxKey(launching),
      outboxKey(elsewhere),
    ]);

    const acknowledged = update(
      woken.model,
      Message.AcknowledgedOutboxItem({ epoch: 0, key: outboxKey(launching) })
    );

    expect(acknowledged.model.outboxInFlight).toStrictEqual([
      outboxKey(elsewhere),
    ]);

    const next = update(
      acknowledged.model,
      Message.AcknowledgedOutboxItem({ epoch: 0, key: outboxKey(elsewhere) })
    );

    expect(next.model.outboxInFlight).toStrictEqual([outboxKey(visitIt)]);
  });

  it("holds only the lane the brain answered 'not now' in, while its resend waits", () => {
    const failed = update(
      {
        ...liveModel(0),
        outbox: [first],
        outboxStored: [first],
        outboxInFlight: ["request-1"],
      },
      Message.FailedOutboxItem({
        epoch: 0,
        key: "request-1",
        retryable: true,
        transport: false,
        message: "The brain is starting.",
      })
    );

    const other = sendTo(OTHER_THREAD, "request-9");

    const queued = update(
      failed.model,
      Message.QueuedOutboxItem({ item: other })
    );

    const same = update(
      queued.model,
      Message.QueuedOutboxItem({ item: second })
    );

    expect({
      failed: names(failed),
      queued: names(queued),
      same: names(same),
      inFlight: same.model.outboxInFlight,
      resend: same.model.outboxResend,
    }).toStrictEqual({
      failed: [nameOf(WaitToResend)],
      queued: [nameOf(SaveOutbox), nameOf(SendOutboxItem)],
      same: [nameOf(SaveOutbox)],
      inFlight: ["request-9"],
      resend: ["request-1"],
    });
  });
});

describe("the outbox", () => {
  it("sends a queued item while live, and drops it when the brain acknowledges it", () => {
    story(
      update,
      given(liveModel(0)),
      message(Message.QueuedOutboxItem({ item: first })),
      model((current) => {
        expect(current.outbox).toStrictEqual([first]);
        expect(current.outboxInFlight).toStrictEqual(["request-1"]);
      }),
      Command.expectExact(
        SaveOutbox.make({ base: [], read: Option.none(), outbox: [first] }),
        SendOutboxItem.make({ epoch: 0, item: first })
      ),
      Command.resolve(SaveOutbox, savedAs([first])),
      Command.resolve(
        SendOutboxItem,
        Message.AcknowledgedOutboxItem({ epoch: 0, key: "request-1" })
      ),
      model((current) => {
        expect(current.outbox).toStrictEqual([]);
        expect(current.outboxInFlight).toStrictEqual([]);
      }),
      Command.expectExact(
        SaveOutbox.make({ base: [first], read: Option.none(), outbox: [] })
      ),
      Command.resolve(SaveOutbox, savedAs([]))
    );
  });

  it("sends one item at a time, in order", () => {
    story(
      update,
      given({
        ...liveModel(0),
        outbox: [first],
        outboxStored: [first],
        outboxInFlight: ["request-1"],
      }),
      message(Message.QueuedOutboxItem({ item: second })),
      Command.expectExact(
        SaveOutbox.make({
          base: [first],
          read: Option.none(),
          outbox: [first, second],
        })
      ),
      Command.resolve(SaveOutbox, savedAs([first, second])),
      message(Message.AcknowledgedOutboxItem({ epoch: 0, key: "request-1" })),
      Command.expectExact(
        SaveOutbox.make({
          base: [first, second],
          read: Option.none(),
          outbox: [second],
        }),
        SendOutboxItem.make({ epoch: 0, item: second })
      ),
      Command.resolve(SaveOutbox, savedAs([second])),
      Command.resolve(
        SendOutboxItem,
        Message.AcknowledgedOutboxItem({ epoch: 0, key: "request-2" })
      ),
      Command.resolve(SaveOutbox, savedAs([])),
      model((current) => {
        expect(current.outbox).toStrictEqual([]);
      })
    );
  });

  it("keeps an item queued while offline, and sends it once the next connection is live", () => {
    story(
      update,
      given(connectingModel),
      message(Message.QueuedOutboxItem({ item: first })),
      Command.expectExact(
        SaveOutbox.make({ base: [], read: Option.none(), outbox: [first] })
      ),
      Command.resolve(SaveOutbox, savedAs([first])),
      message(Message.AcquiredConnection({ epoch: 0 })),
      Command.resolve(SayHello, Message.SucceededHello({ epoch: 0, hello })),
      model((current) => {
        expect(current.outboxInFlight).toStrictEqual([]);
      })
    );
  });

  it("resends the unanswered item after a reconnect", () => {
    story(
      update,
      given(liveModel(0)),
      message(Message.QueuedOutboxItem({ item: first })),
      Command.resolve(SaveOutbox, savedAs([first])),
      Command.resolve(
        SendOutboxItem,
        Message.FailedOutboxItem({
          epoch: 0,
          key: "request-1",
          retryable: true,
          transport: true,
          message: "The socket closed.",
        })
      ),
      message(Message.LostConnection({ epoch: 0, reason: "closed" })),
      Command.resolve(
        WaitForBackoff,
        Message.ElapsedBackoff({ epoch: 0, attempt: 1 })
      ),
      model((current) => {
        expect(current.outbox).toStrictEqual([first]);
        expect(current.outboxInFlight).toStrictEqual([]);
      }),
      message(Message.AcquiredConnection({ epoch: 1 })),
      Command.resolve(SayHello, Message.SucceededHello({ epoch: 1, hello })),
      Command.expectNone(),
      message(Message.ReceivedShellItem({ epoch: 1, item: synchronizedItem })),
      Command.expectExact(SendOutboxItem.make({ epoch: 1, item: first })),
      Command.resolve(
        SendOutboxItem,
        Message.AcknowledgedOutboxItem({ epoch: 1, key: "request-1" })
      ),
      Command.resolve(SaveOutbox, savedAs([])),
      model((current) => {
        expect(current.outbox).toStrictEqual([]);
      })
    );
  });

  it("drops an item the brain refused for good and says why; keeps one it may retry and sends it again after a wait", () => {
    story(
      update,
      given({
        ...liveModel(0),
        outbox: [first, second],
        outboxStored: [first, second],
        outboxInFlight: ["request-1"],
      }),
      message(
        Message.FailedOutboxItem({
          epoch: 0,
          key: "request-1",
          retryable: false,
          transport: false,
          message: "The thread does not exist.",
        })
      ),
      model((current) => {
        expect(current.outbox).toStrictEqual([second]);
        expect(current.notice).toStrictEqual(
          Option.some("The thread does not exist.")
        );
      }),
      Command.expectExact(
        SaveOutbox.make({
          base: [first, second],
          read: Option.none(),
          outbox: [second],
        }),
        SendOutboxItem.make({ epoch: 0, item: second })
      ),
      Command.resolve(SaveOutbox, savedAs([second])),
      Command.resolve(
        SendOutboxItem,
        Message.FailedOutboxItem({
          epoch: 0,
          key: "request-2",
          retryable: true,
          transport: false,
          message: "The brain is starting.",
        })
      ),
      model((current) => {
        expect(current.outbox).toStrictEqual([second]);
        expect(current.outboxInFlight).toStrictEqual([]);
      }),
      Command.expectExact(
        WaitToResend.make({ epoch: 0, key: "request-2", attempt: 1 })
      ),
      Command.resolve(
        WaitToResend,
        Message.ElapsedResend({ epoch: 0, key: "request-2" })
      ),
      Command.expectExact(SendOutboxItem.make({ epoch: 0, item: second })),
      Command.resolve(
        SendOutboxItem,
        Message.AcknowledgedOutboxItem({ epoch: 0, key: "request-2" })
      ),
      model((current) => {
        expect([current.outbox, current.outboxAttempt]).toStrictEqual([[], {}]);
      }),
      Command.resolve(SaveOutbox, savedAs([]))
    );
  });

  it("waits out the resend backoff after a 'not now', whatever else the brain streams", () => {
    const failed = update(
      {
        ...liveModel(0),
        outbox: [first],
        outboxStored: [first],
        outboxInFlight: ["request-1"],
      },
      Message.FailedOutboxItem({
        epoch: 0,
        key: "request-1",
        retryable: true,
        transport: false,
        message: "The brain is starting.",
      })
    );

    const streamed = update(
      failed.model,
      Message.ReceivedShellItem({ epoch: 0, item: synchronizedItem })
    );

    const elapsed = update(
      streamed.model,
      Message.ElapsedResend({ epoch: 0, key: "request-1" })
    );

    expect({
      failed: names(failed),
      streamed: names(streamed),
      elapsed: names(elapsed),
    }).toStrictEqual({
      failed: [nameOf(WaitToResend)],
      streamed: [],
      elapsed: [nameOf(SendOutboxItem)],
    });
  });

  it("sends nothing when a resend timer fires for an item already answered", () => {
    story(
      update,
      given({
        ...liveModel(0),
        outbox: [second],
        outboxInFlight: ["request-2"],
      }),
      message(Message.ElapsedResend({ epoch: 0, key: "request-1" })),
      Command.expectNone(),
      message(Message.ElapsedResend({ epoch: 0, key: "request-2" })),
      Command.expectNone(),
      model((current) => {
        expect(current.outboxInFlight).toStrictEqual(["request-2"]);
      })
    );
  });

  it("keeps only the latest queued visit to a thread, and never the one in flight", () => {
    const sent = visit(
      "01890a5d-ac96-774b-bcce-b302099a0000",
      "2026-10-24T10:00:00Z"
    );

    const stale = visit(
      "01890a5d-ac96-774b-bcce-b302099a0004",
      "2026-10-24T10:00:04Z"
    );

    const latest = visit(
      "01890a5d-ac96-774b-bcce-b302099a0008",
      "2026-10-24T10:00:08Z"
    );

    const inFlight: ReadonlyArray<string> = [sent.commandId];

    const queued = enqueueDispatch(
      enqueueDispatch([first], sent, []),
      stale,
      inFlight
    );

    expect(
      enqueueDispatch(queued, latest, inFlight).map(outboxKey)
    ).toStrictEqual(["request-1", sent.commandId, latest.commandId]);
  });

  it("drops a shell command past its resend window unsent, and sends one inside it", async () => {
    const minted = 0x01_89_0a_5d_ac_96;

    const item = OutboxItem.Dispatch({
      command: visit(
        "01890a5d-ac96-774b-bcce-b302099a0000",
        "2023-06-14T00:24:31Z"
      ),
    });

    const sendAt = (millis: number) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(millis);

        return yield* SendOutboxItem.make({ epoch: 3, item }).effect;
      }).pipe(
        Effect.provide(
          Layer.mergeAll(SendOutboxItem.layer, TestClock.layer()).pipe(
            Layer.provideMerge(CairnConnection.layerDisconnected)
          )
        )
      );

    const late = await Effect.runPromise(
      sendAt(minted + Duration.toMillis(SHELL_COMMAND_RESEND_WINDOW) + 1)
    );

    expect(failure(late)).toStrictEqual(
      Option.some({ key: outboxKey(item), retryable: false, transport: false })
    );

    const inTime = await Effect.runPromise(
      sendAt(minted + Duration.toMillis(SHELL_COMMAND_RESEND_WINDOW))
    );

    expect(failure(inTime)).toStrictEqual(
      Option.some({ key: outboxKey(item), retryable: true, transport: true })
    );
  });

  it("acknowledges an item answered on an earlier epoch", () => {
    story(
      update,
      given({
        ...liveModel(2),
        outbox: [first, second],
        outboxStored: [first, second],
      }),
      message(Message.AcknowledgedOutboxItem({ epoch: 1, key: "request-1" })),
      model((current) => {
        expect(current.outbox).toStrictEqual([second]);
      }),
      Command.resolve(SaveOutbox, savedAs([second])),
      Command.resolve(
        SendOutboxItem,
        Message.AcknowledgedOutboxItem({ epoch: 2, key: "request-2" })
      ),
      Command.resolve(SaveOutbox, savedAs([]))
    );
  });

  it("keeps one item per key", () => {
    expect(enqueue(enqueue([], first), sendItem("request-1"))).toStrictEqual([
      first,
    ]);
    expect(outboxKey(second)).toBe("request-2");
  });

  it("survives a reload through storage, and reads unreadable storage as empty", async () => {
    const roundTrip = Effect.gen(function* () {
      const saved = yield* saveOutbox([], Option.none(), [first, second]);
      const loaded = yield* storedOutbox;
      const store = yield* KeyValueStore.KeyValueStore;

      yield* store.set(OUTBOX_STORAGE_KEY, "{not json");

      const broken = yield* storedOutbox;

      return { saved, loaded, broken };
    }).pipe(Effect.provide(KeyValueStore.layerMemory));

    const { broken, loaded, saved } = await Effect.runPromise(roundTrip);

    expect(Option.isSome(saved)).toBeTruthy();
    expect(loaded).toStrictEqual([first, second]);
    expect(broken).toStrictEqual([]);
  });

  it("keeps an item it cannot read beside the ones it can, and writes it back on the next save", async () => {
    const { after, loaded, stored } = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        yield* saveOutbox([], Option.none(), [first]);

        const newer = JSON.stringify(
          yield* Schema.encodeEffect(Schema.toCodecJson(OutboxItem))(second)
        ).replace('"whenBusy":"followUp"', '"whenBusy":"sideways"');

        const text = yield* store.get(OUTBOX_STORAGE_KEY);

        yield* store.set(
          OUTBOX_STORAGE_KEY,
          `${(text ?? "[]").slice(0, -1)},${newer}]`
        );

        const read = yield* readOutbox;
        const third = sendItem("request-3");

        yield* saveOutbox(read.value, read.read, [...read.value, third]);

        return {
          loaded: { value: read.value, tell: read.tell },
          after: yield* storedOutbox,
          stored: yield* store.get(OUTBOX_STORAGE_KEY),
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(loaded).toStrictEqual({ value: [first], tell: true });
    expect(after.map(outboxKey)).toStrictEqual(["request-1", "request-3"]);
    expect(stored).toContain('"whenBusy":"sideways"');
  });

  it("says once that storage holds an item it cannot read, and again only for another such item", async () => {
    const loads = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        const append = (json: string) =>
          Effect.flatMap(store.get(OUTBOX_STORAGE_KEY), (text) =>
            store.set(
              OUTBOX_STORAGE_KEY,
              text === undefined || text === "[]"
                ? `[${json}]`
                : `${text.slice(0, -1)},${json}]`
            )
          );

        yield* saveOutbox([], Option.none(), [first]);
        yield* append(yield* fromNewerBuild(second));

        const told = yield* readOutbox;
        const third = sendItem("request-3");

        yield* saveOutbox(told.value, told.read, [...told.value, third]);
        yield* saveOutbox([...told.value, third], told.read, told.value);

        const again = yield* readTold;

        yield* append(yield* fromNewerBuild(sendItem("request-4")));

        const another = yield* readTold;

        return { told: { value: told.value, tell: told.tell }, again, another };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(loads).toStrictEqual({
      told: { value: [first], tell: true },
      again: { value: [first], tell: false },
      another: { value: [first], tell: true },
    });
  });

  it("says so when the copy it kept while storage was unreadable is left behind", async () => {
    const loaded = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        yield* store.set(OUTBOX_STORAGE_KEY, "{not json");
        yield* saveOutbox([], Option.none(), [first]);

        yield* store.set(OUTBOX_STORAGE_KEY, "[]");

        return yield* readTold;
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(loaded).toStrictEqual({ value: [], tell: true });
  });

  it("says at start that storage holds sends this build cannot read", () => {
    expect(notice(true)).toStrictEqual(Option.some(UNREAD_STORED_NOTICE));
    expect(notice(false)).toStrictEqual(Option.none());
  });

  it("never writes over an outbox it cannot read at all", async () => {
    const { kept, loaded, saved } = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        yield* store.set(OUTBOX_STORAGE_KEY, "{not json");

        const read = yield* readOutbox;
        const stored = yield* saveOutbox(read.value, read.read, [first]);

        return {
          loaded: { value: read.value, tell: read.tell },
          saved: {
            stored: Option.map(stored, ({ value }) => value),
            reread: yield* storedOutbox,
          },
          kept: yield* store.get(OUTBOX_STORAGE_KEY),
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(loaded).toStrictEqual({ value: [], tell: true });
    expect(saved).toStrictEqual({
      stored: Option.some([first]),
      reread: [first],
    });
    expect(kept).toBe("{not json");
  });
});

const runSaves = (result: Step) =>
  Effect.forEach(
    result.commands.filter(({ name }) => name === nameOf(SaveOutbox)),
    (command) =>
      Predicate.isTagged(command, "Effect")
        ? command.effect
        : Effect.die("A save is an Effect Command.")
  ).pipe(
    Effect.map((answers) =>
      answers.filter((answer): answer is Message =>
        Predicate.hasProperty(answer, "_tag")
      )
    ),
    Effect.provide(
      Layer.provide(
        rootCommandLayers,
        Layer.mergeAll(
          CairnConnection.layerDisconnected,
          Router.memory({ routes: AppRoute })
        )
      )
    )
  );

const hearOutbox = (tab: Model) =>
  Effect.gen(function* () {
    const told = update(tab, Message.ChangedStoredOutbox());
    const [answer] = yield* runSaves(told);

    return answer === undefined ? told : update(told.model, answer);
  });

const THREAD_DRAFT = `thread:${THREAD}`;

const attachedRef = {
  id: AttachmentId.make("att_1"),
  name: "notes.pdf",
  mimeType: "application/pdf",
  sizeBytes: 12,
  kind: "pdf" as const,
  sha256: "0".repeat(64),
};

const attachedTurn = OutboxItem.match(first, {
  Send: ({ input }) =>
    OutboxItem.Send({
      input: {
        ...input,
        input: {
          ...input.input,
          text: "message request-1 $review",
          attachments: [attachedRef.id],
          skillRefs: ["review"],
        },
      },
    }),
  Dispatch: (item) => OutboxItem.Dispatch(item),
  Launch: (item) => OutboxItem.Launch(item),
});

describe("the outbox in two tabs", () => {
  it("keeps each tab's queued items in storage", async () => {
    const stored = await Effect.runPromise(
      Effect.gen(function* () {
        yield* runSaves(
          update(connectingModel, Message.QueuedOutboxItem({ item: first }))
        );
        yield* runSaves(
          update(connectingModel, Message.QueuedOutboxItem({ item: second }))
        );

        return yield* storedOutbox;
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(stored.map(outboxKey)).toStrictEqual(["request-1", "request-2"]);
  });

  it("sends an item another tab queued, and forgets it once that tab has its answer", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const hear = (tab: Model) =>
          Effect.gen(function* () {
            const told = update(tab, Message.ChangedStoredOutbox());
            const [answer] = yield* runSaves(told);

            return answer === undefined
              ? { model: told.model, commands: [] }
              : update(told.model, answer);
          });

        const queued = update(
          connectingModel,
          Message.QueuedOutboxItem({ item: first })
        );

        const [savedA] = yield* runSaves(queued);

        const tabA =
          savedA === undefined
            ? queued.model
            : update(queued.model, savedA).model;

        const heard = yield* hear(liveModel(0));

        yield* runSaves(
          update(
            tabA,
            Message.AcknowledgedOutboxItem({ epoch: 0, key: "request-1" })
          )
        );

        const heardAgain = yield* hear({
          ...heard.model,
          outboxInFlight: [],
        });

        return {
          heard: heard.model.outbox.map(outboxKey),
          sent: (heard.commands ?? []).map(({ name }) => name),
          heardAgain: heardAgain.model.outbox.map(outboxKey),
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(result).toStrictEqual({
      heard: ["request-1"],
      sent: [nameOf(SendOutboxItem)],
      heardAgain: [],
    });
  });

  it("keeps an item another tab's write dropped because it read storage before the item was saved", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        const queued = update(
          connectingModel,
          Message.QueuedOutboxItem({ item: first })
        );

        const [savedA] = yield* runSaves(queued);

        const tabA =
          savedA === undefined
            ? queued.model
            : update(queued.model, savedA).model;

        yield* store.remove(OUTBOX_STORAGE_KEY);
        yield* runSaves(
          update(connectingModel, Message.QueuedOutboxItem({ item: second }))
        );

        const told = update(tabA, Message.ChangedStoredOutbox());
        const [answer] = yield* runSaves(told);

        const heard =
          answer === undefined ? told.model : update(told.model, answer).model;

        return {
          outbox: heard.outbox.map(outboxKey),
          stored: (yield* storedOutbox).map(outboxKey),
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(result).toStrictEqual({
      outbox: ["request-2", "request-1"],
      stored: ["request-2", "request-1"],
    });
  });

  it("drops what it held once site data was cleared under it, and puts a turn it queued back in its draft with a notice", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        const queued = update(
          connectingModel,
          Message.GotComposerEvent({
            event: ComposerEvents.Submitted({
              draftKey: THREAD_DRAFT,
              item: attachedTurn,
              navigateTo: Option.none(),
              attachments: [attachedRef],
            }),
          })
        );

        const [saved] = yield* runSaves(queued);

        const tab =
          saved === undefined
            ? queued.model
            : update(queued.model, saved).model;

        yield* store.clear;

        const heard = yield* hearOutbox(tab);

        return {
          outbox: heard.model.outbox.map(outboxKey),
          stored: (yield* storedOutbox).map(outboxKey),
          sent: names(heard).filter((name) => name === nameOf(SendOutboxItem)),
          restored: restored(heard.model),
          sentTurns: heard.model.sentTurns,
          notice: heard.model.notice,
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(result).toStrictEqual({
      outbox: [],
      stored: [],
      sent: [],
      restored: [
        {
          to: "draft",
          text: "message request-1 $review",
          attachments: [attachedRef.id],
        },
      ],
      sentTurns: {},
      notice: Option.some(CLEARED_NOTICE),
    });
  });

  it("settles a turn it queued once another tab's answer removes it, with no notice, while site data stays", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const queued = update(
          connectingModel,
          Message.GotComposerEvent({
            event: ComposerEvents.Submitted({
              draftKey: THREAD_DRAFT,
              item: attachedTurn,
              navigateTo: Option.none(),
              attachments: [attachedRef],
            }),
          })
        );

        const [saved] = yield* runSaves(queued);

        const tabA =
          saved === undefined
            ? queued.model
            : update(queued.model, saved).model;

        const tabB = (yield* hearOutbox(liveModel(0))).model;

        yield* runSaves(
          update(
            tabB,
            Message.AcknowledgedOutboxItem({ epoch: 0, key: "request-1" })
          )
        );

        const heard = yield* hearOutbox(tabA);

        return {
          outbox: heard.model.outbox.map(outboxKey),
          stored: (yield* storedOutbox).map(outboxKey),
          restored: restored(heard.model),
          sentTurns: heard.model.sentTurns,
          notice: heard.model.notice,
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(result).toStrictEqual({
      outbox: [],
      stored: [],
      restored: [],
      sentTurns: {},
      notice: Option.none(),
    });
  });

  it("puts a turn it read at start back in its draft with a notice once site data was cleared under it", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        yield* runSaves(
          update(
            connectingModel,
            Message.GotComposerEvent({
              event: ComposerEvents.Submitted({
                draftKey: THREAD_DRAFT,
                item: attachedTurn,
                navigateTo: Option.none(),
                attachments: [attachedRef],
              }),
            })
          )
        );

        const loaded = yield* readOutbox;

        const tab = init({
          route: AppRoute.Hero(),
          flags: {
            boot: Option.none(),
            outbox: loaded.value,
            outboxRead: loaded.read,
            outboxUnread: false,
          },
        }).model;

        yield* store.clear;

        const heard = yield* hearOutbox(tab);

        return {
          loaded: tab.outbox.map(outboxKey),
          outbox: heard.model.outbox.map(outboxKey),
          stored: (yield* storedOutbox).map(outboxKey),
          sent: names(heard).filter((name) => name === nameOf(SendOutboxItem)),
          restored: restored(heard.model),
          notice: heard.model.notice,
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(result).toStrictEqual({
      loaded: ["request-1"],
      outbox: [],
      stored: [],
      sent: [],
      restored: [
        {
          to: "draft",
          text: "message request-1 $review",
          attachments: [attachedRef.id],
        },
      ],
      notice: Option.some(CLEARED_NOTICE),
    });
  });

  it("leaves a turn another tab queued to that tab once site data was cleared under it", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        const tabA = (yield* hearOutbox(connectingModel)).model;

        yield* runSaves(
          update(
            connectingModel,
            Message.GotComposerEvent({
              event: ComposerEvents.Submitted({
                draftKey: THREAD_DRAFT,
                item: attachedTurn,
                navigateTo: Option.none(),
                attachments: [attachedRef],
              }),
            })
          )
        );

        const adopted = (yield* hearOutbox(tabA)).model;

        yield* store.clear;

        const heard = yield* hearOutbox(adopted);

        return {
          adopted: adopted.outboxAdopted,
          outbox: heard.model.outbox.map(outboxKey),
          restored: restored(heard.model),
          notice: heard.model.notice,
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(result).toStrictEqual({
      adopted: ["request-1"],
      outbox: [],
      restored: [],
      notice: Option.none(),
    });
  });

  it("keeps a turn in flight when site data was cleared under it, for its own answer to settle", async () => {
    const { acknowledged, atClear, queued, refused, resent } =
      await Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* KeyValueStore.KeyValueStore;

          const sent = update(
            liveModel(0),
            Message.GotComposerEvent({
              event: ComposerEvents.Submitted({
                draftKey: THREAD_DRAFT,
                item: attachedTurn,
                navigateTo: Option.none(),
                attachments: [attachedRef],
              }),
            })
          );

          const [saved] = yield* runSaves(sent);

          const tab =
            saved === undefined ? sent.model : update(sent.model, saved).model;

          yield* store.clear;

          const heard = (yield* hearOutbox(tab)).model;

          const reconnected = Array.reduce(
            [
              Message.ElapsedBackoff({ epoch: 0, attempt: 1 }),
              Message.AcquiredConnection({ epoch: 1 }),
              Message.SucceededHello({ epoch: 1, hello }),
              Message.ReceivedShellItem({ epoch: 1, item: synchronizedItem }),
            ],
            update(
              heard,
              Message.LostConnection({ epoch: 0, reason: "closed" })
            ),
            (result, next) => update(result.model, next)
          );

          return {
            queued: tab.outbox,
            atClear: {
              ...draftOf(heard),
              inFlight: heard.outboxInFlight,
              sent: tab.outboxInFlight,
            },
            acknowledged: draftOf(
              update(
                heard,
                Message.AcknowledgedOutboxItem({ epoch: 0, key: "request-1" })
              ).model
            ),
            refused: draftOf(
              update(
                heard,
                Message.FailedOutboxItem({
                  epoch: 0,
                  key: "request-1",
                  retryable: false,
                  transport: false,
                  message: "Thread 01890a5d is archived.",
                })
              ).model
            ),
            resent: reconnected.commands.flatMap((command) =>
              command.name === nameOf(SendOutboxItem) ? [command.args] : []
            ),
          };
        }).pipe(Effect.provide(KeyValueStore.layerMemory))
      );

    expect({ acknowledged, atClear, refused, resent }).toStrictEqual({
      atClear: {
        outbox: ["request-1"],
        restored: [],
        notice: Option.none(),
        inFlight: ["request-1"],
        sent: ["request-1"],
      },
      acknowledged: { outbox: [], restored: [], notice: Option.none() },
      refused: {
        outbox: [],
        restored: [
          {
            to: "draft",
            text: "message request-1 $review",
            attachments: [attachedRef.id],
          },
        ],
        notice: Option.some("Thread 01890a5d is archived."),
      },
      resent: queued.map((item) => ({ epoch: 1, item })),
    });
  });

  it("never writes back an item another tab removed while it slept longer than removals are kept", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(1_760_000_000_000);

        const queued = update(
          connectingModel,
          Message.QueuedOutboxItem({ item: first })
        );

        const [saved] = yield* runSaves(queued);

        const tabA =
          saved === undefined
            ? queued.model
            : update(queued.model, saved).model;

        const tabB = (yield* hearOutbox(connectingModel)).model;

        yield* runSaves(
          update(
            tabA,
            Message.AcknowledgedOutboxItem({ epoch: 0, key: "request-1" })
          )
        );

        yield* TestClock.adjust(
          Duration.millis(REMOVAL_MEMORY_MS + 60 * 60 * 1000)
        );

        const woke = update(tabB, Message.QueuedOutboxItem({ item: second }));
        const [answer] = yield* runSaves(woke);

        const after =
          answer === undefined ? woke.model : update(woke.model, answer).model;

        return {
          held: tabB.outbox.map(outboxKey),
          outbox: after.outbox.map(outboxKey),
          stored: (yield* storedOutbox).map(outboxKey),
        };
      }).pipe(
        Effect.provide(
          Layer.mergeAll(KeyValueStore.layerMemory, TestClock.layer())
        )
      )
    );

    expect(result).toStrictEqual({
      held: ["request-1"],
      outbox: ["request-2"],
      stored: ["request-2"],
    });
  });
});

describe("this tab's turns in two tabs", () => {
  const launch = launchItem("01890a5d-ac96-774b-bcce-b302099a80a1");
  const launchKey = outboxKey(launch);

  it("are settled here when another tab's answer removes them: a launch is followed, a send forgotten", async () => {
    const sentTurns = await Effect.runPromise(
      Effect.gen(function* () {
        yield* saveOutbox([], Option.none(), [first, launch]);

        const tabA: Model = {
          ...connectingModel,
          outbox: [first, launch],
          outboxStored: [first, launch],
          sentTurns: {
            "request-1": {
              item: first,
              acknowledged: false,
              fromScratch: false,
            },
            [launchKey]: {
              item: launch,
              acknowledged: false,
              fromScratch: false,
            },
          },
        };

        yield* saveOutbox([first, launch], Option.none(), []);

        return (yield* hearOutbox(tabA)).model.sentTurns;
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(sentTurns).toStrictEqual({
      [launchKey]: {
        item: launch,
        acknowledged: true,
        fromScratch: false,
      },
    });
  });

  it("leaves a turn another tab queued to that tab when the brain refuses it here", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        yield* saveOutbox([], Option.none(), [first]);

        const heard = yield* hearOutbox(liveModel(0));

        const refused = update(
          heard.model,
          Message.FailedOutboxItem({
            epoch: 0,
            key: "request-1",
            retryable: false,
            transport: false,
            message: "Thread 01890a5d is archived.",
          })
        );

        yield* runSaves(refused);

        return {
          sent: names(heard),
          restored: restored(refused.model),
          sentAgain: names(refused).filter(
            (name) => name === nameOf(SendOutboxItem)
          ),
          stored: (yield* storedOutbox).map(outboxKey),
        };
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(result).toStrictEqual({
      sent: [nameOf(SendOutboxItem)],
      restored: [],
      sentAgain: [],
      stored: ["request-1"],
    });
  });

  it("stops counting a turn it left to another tab as queued on the thread page", async () => {
    const queued = await Effect.runPromise(
      Effect.gen(function* () {
        yield* saveOutbox([], Option.none(), [first]);

        const onThread: Model = {
          ...liveModel(0),
          route: AppRoute.Thread({
            params: { threadId: ThreadId.make(THREAD) },
          }),
        };

        const heard = yield* hearOutbox(onThread);

        const refused = update(
          heard.model,
          Message.FailedOutboxItem({
            epoch: 0,
            key: "request-1",
            retryable: false,
            transport: false,
            message: "Thread 01890a5d is archived.",
          })
        );

        return queuedSendsFor(
          refused.model,
          refused.model.thread,
          routedThreadId(refused.model.route)
        );
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(queued).toStrictEqual([]);
  });
});

describe("a turn the brain refuses", () => {
  const threadKey = "thread:01890a5d-ac96-774b-bcce-b302099a8057";

  const ref = {
    id: AttachmentId.make("att_1"),
    name: "notes.pdf",
    mimeType: "application/pdf",
    sizeBytes: 12,
    kind: "pdf" as const,
    sha256: "0".repeat(64),
  };

  it("goes back into its thread's draft with its attachment, and the notice can be dismissed", () => {
    story(
      update,
      given(liveModel(0)),
      message(
        Message.GotComposerEvent({
          event: ComposerEvents.Submitted({
            draftKey: threadKey,
            item: first,
            navigateTo: Option.none(),
            attachments: [ref],
          }),
        })
      ),
      Command.resolve(SaveOutbox, savedAs([first])),
      Command.resolve(
        SendOutboxItem,
        Message.FailedOutboxItem({
          epoch: 0,
          key: "request-1",
          retryable: false,
          transport: false,
          message: "Thread 01890a5d does not exist.",
        })
      ),
      Command.resolve(SaveOutbox, savedAs([])),
      model((current) => {
        expect({
          restored: restored(current),
          sent: current.sentTurns,
          notice: current.notice,
        }).toStrictEqual({
          restored: [
            { to: "draft", text: "message request-1", attachments: [ref.id] },
          ],
          sent: {},
          notice: Option.some("Thread 01890a5d does not exist."),
        });
      }),
      message(Message.DismissedNotice()),
      model((current) => {
        expect(current.notice).toStrictEqual(Option.none());
      })
    );
  });

  it("goes back into the composer with its attachment when sent from the composer on the scratch thread's page", () => {
    story(
      update,
      given({
        ...liveModel(0),
        scratch: {
          isOpen: false,
          threadId: Option.some(ThreadId.make(THREAD)),
        },
      }),
      message(
        Message.GotComposerEvent({
          event: ComposerEvents.Submitted({
            draftKey: threadKey,
            item: first,
            navigateTo: Option.none(),
            attachments: [ref],
          }),
        })
      ),
      Command.resolve(SaveOutbox, savedAs([first])),
      Command.resolve(
        SendOutboxItem,
        Message.FailedOutboxItem({
          epoch: 0,
          key: "request-1",
          retryable: false,
          transport: false,
          message: "Thread 01890a5d does not exist.",
        })
      ),
      Command.resolve(SaveOutbox, savedAs([])),
      model((current) => {
        expect({
          restored: restored(current),
          sent: current.sentTurns,
          notice: current.notice,
        }).toStrictEqual({
          restored: [
            { to: "draft", text: "message request-1", attachments: [ref.id] },
          ],
          sent: {},
          notice: Option.some("Thread 01890a5d does not exist."),
        });
      })
    );
  });

  it("goes back into the scratch overlay's draft when the overlay's composer sent it (U-16)", () => {
    const scratchId = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a8057");
    const live = liveModel(0);

    const shown: Model = {
      ...live,
      scratch: { isOpen: true, threadId: Option.some(scratchId) },
    };

    const sent = update(
      shown,
      Message.GotComposerEvent({
        event: ComposerEvents.Submitted({
          draftKey: "scratch",
          item: first,
          navigateTo: Option.none(),
          attachments: [],
        }),
      })
    ).model;

    const refused = update(
      sent,
      Message.FailedOutboxItem({
        epoch: 0,
        key: "request-1",
        retryable: false,
        transport: false,
        message: "Thread 01890a5d is archived.",
      })
    ).model;

    expect({
      target: composerPropsOf(shown).context.target._tag,
      recorded: Object.values(sent.sentTurns).map((turn) => turn.fromScratch),
      restored: restored(refused),
      sent: refused.sentTurns,
    }).toStrictEqual({
      target: "Scratch",
      recorded: [true],
      restored: [{ to: "scratch", text: "message request-1", attachments: [] }],
      sent: {},
    });
  });

  it("goes back into its thread's draft after a reload, when only the outbox kept it", () => {
    story(
      update,
      given({
        ...liveModel(0),
        outbox: [first],
        outboxStored: [first],
        outboxInFlight: ["request-1"],
      }),
      message(
        Message.FailedOutboxItem({
          epoch: 0,
          key: "request-1",
          retryable: false,
          transport: false,
          message: "Thread 01890a5d is archived.",
        })
      ),
      model((current) => {
        expect({
          restored: restored(current),
          notice: current.notice,
        }).toStrictEqual({
          restored: [
            { to: "draft", text: "message request-1", attachments: [] },
          ],
          notice: Option.some("Thread 01890a5d is archived."),
        });
      }),
      Command.resolve(SaveOutbox, savedAs([]))
    );
  });

  it("goes back into its thread's draft with its attachments after a reload, when only the outbox kept it", async () => {
    const turn = OutboxItem.match(first, {
      Send: ({ input }) =>
        OutboxItem.Send({
          input: {
            ...input,
            input: {
              ...input.input,
              text: "message request-1 $review",
              attachments: [ref.id],
              skillRefs: ["review"],
            },
          },
        }),
      Dispatch: (item) => OutboxItem.Dispatch(item),
      Launch: (item) => OutboxItem.Launch(item),
    });

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const sent = update(
          liveModel(0),
          Message.GotComposerEvent({
            event: ComposerEvents.Submitted({
              draftKey: threadKey,
              item: turn,
              navigateTo: Option.none(),
              attachments: [ref],
            }),
          })
        );

        yield* runSaves(sent);

        const saved = yield* storedOutbox;

        const refused = update(
          {
            ...liveModel(0),
            outbox: saved,
            outboxStored: saved,
            outboxInFlight: ["request-1"],
          },
          Message.FailedOutboxItem({
            epoch: 0,
            key: "request-1",
            retryable: false,
            transport: false,
            message: "Thread 01890a5d is archived.",
          })
        ).model;

        return restored(refused);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    expect(result).toStrictEqual([
      { to: "draft", text: "message request-1 $review", attachments: [ref.id] },
    ]);
  });
});
