import type { ThreadId } from "@cairn/domain/Ids";
import type { TurnInputKind } from "@cairn/domain/Ports";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Queue, Stream } from "effect";

import type { PiHarness } from "../src/pi/PiHarness.ts";
import type { QueueState } from "../src/transcript/QueueState.ts";
import { TranscriptHub } from "../src/transcript/TranscriptHub.ts";
import { TranscriptSource } from "../src/transcript/TranscriptSource.ts";
import { TranscriptStream } from "../src/transcript/TranscriptStream.ts";
import type { TranscriptEvent } from "../src/transcript/TranscriptStream.ts";
import {
  request,
  runTurn,
  settle,
  specOf,
  startKit,
  textTurn,
  thread,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const QUEUE_LIMIT = testLimit(30_000);

const SPARE_TURNS = 6;

type QueueEvent = Extract<TranscriptEvent, { readonly _tag: "Queue" }>;

interface HeldModel {
  readonly asked: () => number;
  readonly release: () => void;
  readonly steps: Array<FauxResponseStep>;
}

const abortOf = async (signal: AbortSignal | undefined): Promise<void> => {
  const aborted = Promise.withResolvers<undefined>();

  signal?.addEventListener("abort", () => {
    aborted.resolve(undefined);
  });

  await aborted.promise;
};

const heldModel = (): HeldModel => {
  const gate = Promise.withResolvers<undefined>();
  const asked = { count: 0 };
  const held: FauxResponseStep = async (_context, options) => {
    asked.count += 1;
    await Promise.race([gate.promise, abortOf(options?.signal)]);

    return textTurn("First answer.");
  };

  return {
    asked: () => asked.count,
    release: () => {
      gate.resolve(undefined);
    },
    steps: [
      held,
      ...Array.from({ length: SPARE_TURNS }, () => textTurn("spare")),
    ],
  };
};

const send = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  requestId: string,
  text: string,
  inputKind: TurnInputKind = "user"
) =>
  pi.submitTurn({
    threadId,
    requestId: request(requestId),
    kind: "follow_up",
    inputKind,
    text: Option.some(text),
    attachments: [],
  });

const listen = Effect.fnUntraced(function* (
  transcript: TranscriptStream["Service"],
  conversationId: ConversationId
) {
  const events = yield* Queue.unbounded<TranscriptEvent>();

  yield* transcript.stream(conversationId).pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.forkScoped
  );

  return events;
});

const nextQueue = Effect.fnUntraced(function* (
  events: Queue.Queue<TranscriptEvent>,
  done: (event: QueueEvent) => boolean
) {
  while (true) {
    const event = yield* Queue.take(events);

    if (event._tag === "Queue" && done(event)) {
      return event;
    }
  }
});

const shown = (event: QueueEvent) => ({
  held: event.held,
  items: event.items.map((row) => ({
    from: row.from,
    mode: row.mode,
    text: row.text,
    requestId: row.requestId,
  })),
});

const tagged = (seen: ReadonlyArray<TranscriptEvent>) =>
  seen.map((event) => (event._tag === "Queue" ? event : event._tag));

const QUEUED = [
  {
    from: "user",
    mode: "followUp",
    text: "follow-up a",
    requestId: Option.some("req_tq_a"),
  },
  {
    from: "brain",
    mode: "followUp",
    text: "the brain says",
    requestId: Option.none(),
  },
  {
    from: "user",
    mode: "followUp",
    text: "follow-up b",
    requestId: Option.some("req_tq_b"),
  },
] as const;

describe("the transcript stream's queue", () => {
  it.effect(
    "lists queued inputs in order to an early and a late subscriber, and empties once the run places them",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, transcript } = yield* kit.current;
        const threadId = thread("thr_tq_list");
        const model = heldModel();
        const conversationId = yield* pi.createConversation(
          specOf(threadId, kit.dir)
        );
        const early = yield* listen(transcript, conversationId);

        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_tq_first", "first");
        yield* send(pi, threadId, "req_tq_a", "follow-up a");
        yield* send(pi, threadId, "req_tq_brief", "the brain says", "brain");
        yield* send(pi, threadId, "req_tq_b", "follow-up b");

        const seenEarly = yield* nextQueue(
          early,
          (event) => event.items.length === 3
        );
        const late = yield* listen(transcript, conversationId);
        const seenLate = yield* nextQueue(late, () => true);

        model.release();

        const emptied = yield* nextQueue(
          early,
          (event) => event.items.length === 0
        );

        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(shown(seenEarly), {
          held: false,
          items: [...QUEUED],
        });
        assert.deepStrictEqual(shown(seenLate), shown(seenEarly));
        assert.deepStrictEqual(shown(emptied), { held: false, items: [] });
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.effect(
    "marks the queue held after a Stop, for a late subscriber too, until the user's next message releases it",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, transcript } = yield* kit.current;
        const threadId = thread("thr_tq_held");
        const model = heldModel();
        const conversationId = yield* pi.createConversation(
          specOf(threadId, kit.dir)
        );
        const early = yield* listen(transcript, conversationId);

        kit.faux.setResponses(model.steps);
        yield* send(pi, threadId, "req_tq_first", "first");
        yield* send(pi, threadId, "req_tq_a", "follow-up a");
        yield* send(pi, threadId, "req_tq_b", "follow-up b");
        yield* settle(
          Effect.sync(() => model.asked()),
          (asked) => asked > 0
        );
        yield* pi.abortConversation(threadId, true);
        model.release();

        const held = yield* nextQueue(early, (event) => event.held);
        const late = yield* listen(transcript, conversationId);
        const heldLate = yield* nextQueue(late, () => true);

        yield* send(pi, threadId, "req_tq_next", "go on");

        const released = yield* nextQueue(
          early,
          (event) => event.items.length === 0
        );

        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(shown(held), {
          held: true,
          items: [QUEUED[0], QUEUED[2]],
        });
        assert.deepStrictEqual(shown(heldLate), shown(held));
        assert.isFalse(released.held);
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );

  it.effect(
    "sends a non-empty queue after every snapshot, the one a compaction sends mid-stream too",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_tq_snapshot");
        const conversationId = yield* pi.createConversation(
          specOf(threadId, kit.dir)
        );

        kit.faux.setResponses([textTurn("an answer")]);

        const entries = yield* runTurn(pi, threadId, "req_tq_one", "one");
        const [opening] = entries;
        const last = entries.at(-1);

        assert.isDefined(opening);
        assert.isDefined(last);

        const compacted: EntryRecord = { ...last, head: opening.id };
        const commits = yield* Queue.unbounded<EntryRecord>();
        const queued: QueueState = {
          items: [
            {
              submissionId: 7,
              requestId: Option.some("req_tq_waiting"),
              mode: "followUp",
              from: "user",
              text: "still waiting",
              attachments: [],
            },
          ],
          held: true,
        };
        const source = Layer.succeed(
          TranscriptSource,
          TranscriptSource.of({
            activeEntries: () => Effect.succeed(entries.slice(0, -1)),
            appended: () => Effect.succeed(Stream.fromQueue(commits)),
            liveTokens: () =>
              Effect.succeed({ caughtUp: [], deltas: Stream.never }),
            queue: () =>
              Effect.succeed(
                Stream.concat(Stream.succeed(queued), Stream.never)
              ),
          })
        );
        const built = yield* Layer.build(
          TranscriptStream.layerNoDeps.pipe(
            Layer.provide(Layer.mergeAll(TranscriptHub.layer, source))
          )
        );
        const events = yield* listen(
          Context.get(built, TranscriptStream),
          conversationId
        );
        const joined = [yield* Queue.take(events), yield* Queue.take(events)];

        yield* Queue.offer(commits, compacted);

        const again = [yield* Queue.take(events), yield* Queue.take(events)];
        const expected = [
          "Snapshot",
          { _tag: "Queue", items: queued.items, held: true },
        ];

        assert.deepStrictEqual(tagged(joined), expected);
        assert.deepStrictEqual(tagged(again), expected);
      }).pipe(Effect.scoped),
    QUEUE_LIMIT
  );
});
