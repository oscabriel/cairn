import type { ConversationId, EntryDraft } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Stream } from "effect";

import { durable } from "../src/pi/Durable.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { WINDOW_POLICY } from "../src/transcript/TranscriptProjection.ts";
import type { TranscriptItem } from "../src/transcript/TranscriptProjection.ts";
import { missedSince } from "../src/transcript/TranscriptStream.ts";
import type {
  ResumePoint,
  TranscriptEvent,
  TranscriptStream,
} from "../src/transcript/TranscriptStream.ts";
import { runTurn, specOf, startKit, textTurn, thread } from "./PiTestKit.ts";

const appendRaw = (
  pi: PiHarness["Service"],
  conversationId: ConversationId,
  entries: ReadonlyArray<EntryDraft>
) =>
  Effect.forEach(
    entries,
    (entry) =>
      durable("append", async (context) => {
        await pi.harness.commit(
          async (tx) => await tx.appendEntry(conversationId, entry),
          context
        );
      }),
    { discard: true }
  );

const listen = Effect.fnUntraced(function* (
  transcript: TranscriptStream["Service"],
  conversationId: ConversationId,
  from: Option.Option<ResumePoint>
) {
  const events = yield* Queue.unbounded<TranscriptEvent>();

  yield* transcript.resume(conversationId, from).pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.forkScoped
  );

  return events;
});

const pointAfter = (item: TranscriptItem | undefined): ResumePoint => ({
  afterEntryId: item?.entryId ?? -1,
  afterOffset: item?.offset ?? -1,
});

const entryIdsOf = (items: ReadonlyArray<TranscriptItem>) =>
  items.map((item) => [item.offset, item.entryId]);

describe("resuming a transcript socket", () => {
  it.effect(
    "sends one Batch of the entries after the client's last one, then follows commits",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, transcript } = yield* kit.current;
        const threadId = thread("thr_resume");
        const conversationId = yield* pi.createConversation(
          specOf(threadId, kit.dir)
        );

        kit.faux.setResponses([textTurn("one"), textTurn("two")]);
        yield* runTurn(pi, threadId, "req_1", "first");

        const held = yield* transcript.window(conversationId);
        const last = held.items.at(-1);

        yield* runTurn(pi, threadId, "req_2", "second");
        yield* appendRaw(pi, conversationId, [
          { kind: "cairn.notice", data: { text: "while away" } },
        ]);

        const now = yield* transcript.window(conversationId);
        const events = yield* listen(
          transcript,
          conversationId,
          Option.some(pointAfter(last))
        );
        const opening = yield* Queue.take(events);

        assert.strictEqual(opening._tag, "Batch");

        if (opening._tag !== "Batch") {
          return;
        }

        assert.strictEqual(opening.activeEntries, now.activeEntries);
        assert.deepStrictEqual(
          entryIdsOf(opening.items),
          entryIdsOf(
            now.items.filter((item) => item.offset > (last?.offset ?? 0))
          )
        );
        assert.deepStrictEqual(
          opening.items.map((item) => item.role),
          ["user", "assistant", "notice"]
        );

        yield* appendRaw(pi, conversationId, [
          { kind: "cairn.notice", data: { text: "after the resume" } },
        ]);

        const next = yield* Queue.take(events);

        assert.strictEqual(next._tag, "Appended");
        assert.strictEqual(
          next._tag === "Appended" ? next.item.offset : -1,
          now.activeEntries
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "sends a Snapshot when the head changed after the client's last entry",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, transcript } = yield* kit.current;
        const threadId = thread("thr_resume_head");
        const conversationId = yield* pi.createConversation(
          specOf(threadId, kit.dir)
        );

        kit.faux.setResponses([textTurn("one")]);

        const entries = yield* runTurn(pi, threadId, "req_1", "first");
        const held = yield* transcript.window(conversationId);
        const [first] = entries;

        assert.isDefined(first);

        if (first === undefined) {
          return;
        }

        yield* appendRaw(pi, conversationId, [
          {
            kind: "cairn.notice",
            data: { text: "same start" },
            head: first.id,
          },
        ]);

        const last = held.items.at(-1);
        const after = yield* pi.readEntries(threadId);

        assert.isTrue(after.some((entry) => entry.id === last?.entryId));

        const events = yield* listen(
          transcript,
          conversationId,
          Option.some(pointAfter(last))
        );

        assert.strictEqual((yield* Queue.take(events))._tag, "Snapshot");
      }).pipe(Effect.scoped)
  );

  it.effect(
    "sends a Snapshot when a compaction ran after the client's last entry",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({
          settings: { compaction: { keepRecentTokens: 1 } },
        });
        const { pi, transcript } = yield* kit.current;
        const threadId = thread("thr_resume_compact");
        const conversationId = yield* pi.createConversation(
          specOf(threadId, kit.dir)
        );

        kit.faux.setResponses([
          textTurn("first"),
          textTurn("second"),
          textTurn("The user said hello twice."),
        ]);
        yield* runTurn(pi, threadId, "req_1", "hello");
        yield* runTurn(pi, threadId, "req_2", "hello again");

        const held = yield* transcript.window(conversationId);

        yield* pi.compact(threadId, Option.none());

        const events = yield* listen(
          transcript,
          conversationId,
          Option.some(pointAfter(held.items.at(-1)))
        );
        const opening = yield* Queue.take(events);

        assert.strictEqual(opening._tag, "Snapshot");
        assert.isTrue(
          opening._tag === "Snapshot" &&
            opening.window.items.some((item) => item.role === "compaction")
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "sends a Snapshot to a client that names no entry or one at another offset",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi, transcript } = yield* kit.current;
        const threadId = thread("thr_resume_stray");
        const conversationId = yield* pi.createConversation(
          specOf(threadId, kit.dir)
        );

        kit.faux.setResponses([textTurn("one")]);
        yield* runTurn(pi, threadId, "req_1", "first");

        const held = yield* transcript.window(conversationId);
        const last = pointAfter(held.items.at(-1));
        const fresh = yield* listen(transcript, conversationId, Option.none());
        const shifted = yield* listen(
          transcript,
          conversationId,
          Option.some({ ...last, afterOffset: last.afterOffset - 1 })
        );
        const current = yield* listen(
          transcript,
          conversationId,
          Option.some(last)
        );

        assert.deepStrictEqual(
          [
            (yield* Queue.take(fresh))._tag,
            (yield* Queue.take(shifted))._tag,
            yield* Queue.take(current),
          ],
          [
            "Snapshot",
            "Snapshot",
            { _tag: "Batch", activeEntries: held.activeEntries, items: [] },
          ]
        );
      }).pipe(Effect.scoped)
  );

  it.effect("leaves a gap longer than the window to a Snapshot", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi, transcript } = yield* kit.current;
      const threadId = thread("thr_resume_long");
      const conversationId = yield* pi.createConversation(
        specOf(threadId, kit.dir)
      );

      kit.faux.setResponses([textTurn("one")]);
      yield* runTurn(pi, threadId, "req_1", "first");

      const held = yield* transcript.window(conversationId);
      const point = pointAfter(held.items.at(-1));

      yield* appendRaw(
        pi,
        conversationId,
        Array.from({ length: 4 }, (_, index) => ({
          kind: "cairn.notice",
          data: { text: `missed ${String(index)}` },
        }))
      );

      const entries = yield* pi.readEntries(threadId);
      const [start, kept] = entries;
      const compacted = Option.match(Option.fromUndefinedOr(entries.at(-1)), {
        onNone: () => entries,
        onSome: (latest) => [
          { ...latest, id: latest.id + 1, head: kept?.id ?? latest.id },
          ...entries.slice(1),
        ],
      });

      assert.isAbove(point.afterOffset, 0);
      assert.strictEqual(compacted[point.afterOffset]?.id, point.afterEntryId);
      assert.notStrictEqual(compacted[0]?.id, start?.id);
      assert.isTrue(Option.isNone(missedSince(compacted, point)));
      assert.deepStrictEqual(
        [
          Option.map(
            missedSince(entries, point, { ...WINDOW_POLICY, maxEntries: 4 }),
            (items) => items.length
          ),
          missedSince(entries, point, { ...WINDOW_POLICY, maxEntries: 3 }),
          missedSince(entries, point, { ...WINDOW_POLICY, maxBytes: 100 }),
        ],
        [Option.some(4), Option.none(), Option.none()]
      );
    }).pipe(Effect.scoped)
  );
});
