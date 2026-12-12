import type { ConversationId, EntryDraft } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Stream } from "effect";

import { durable } from "../src/pi/Durable.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  bindingOf,
  FAIL_CLOSED_PERMISSIONS,
  migrateThreadDoc,
  THREAD_DOC_VERSION,
} from "../src/pi/ThreadDoc.ts";
import {
  CLAUDE_STAMP,
  HISTORY_MAX_LIMIT,
  historyOf,
  isTurnEntry,
  projectEntry,
  TRUNCATION_MARKER,
  windowOf,
} from "../src/transcript/TranscriptProjection.ts";
import type { TranscriptEvent } from "../src/transcript/TranscriptStream.ts";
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

describe("history windows and thread bindings", () => {
  it.effect("clamps a history page's offset and limit", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_clamp");

      yield* pi.createConversation(specOf(threadId, kit.dir));
      kit.faux.setResponses([textTurn("one"), textTurn("two")]);
      yield* runTurn(pi, threadId, "req_1", "first");

      const entries = yield* runTurn(pi, threadId, "req_2", "second");
      const total = entries.length;

      for (const [beforeOffset, limit, offset] of [
        [Number.NaN, Number.NaN, total - 1],
        [-5, 2, 0],
        [total + 100, -3, total - 1],
        [total, Number.POSITIVE_INFINITY, total - 1],
        [2.9, 1.9, 1],
        [total, Number.MAX_SAFE_INTEGER, 0],
      ] as const) {
        const page = historyOf(entries, beforeOffset, limit);

        assert.strictEqual(
          page.entriesOffset,
          offset,
          `${beforeOffset}/${limit}`
        );
        assert.isAtMost(page.items.length, HISTORY_MAX_LIMIT);
      }
    }).pipe(Effect.scoped)
  );

  it.effect(
    "reaches back through an offset in one page, past the page limit",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_through");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([textTurn("one")]);

        const entries = yield* runTurn(pi, threadId, "req_1", "first");
        const length = HISTORY_MAX_LIMIT * 3;
        const many = Array.from(
          { length },
          (_, index) => entries[index % entries.length] ?? entries[0]
        ).flatMap((entry) => (entry === undefined ? [] : [entry]));
        const through = historyOf(many, length, 50, Option.some(10));
        const near = historyOf(many, length, 50, Option.some(length - 10));

        assert.strictEqual(through.entriesOffset, 10);
        assert.deepStrictEqual(
          through.items.map((item) => item.offset),
          many.flatMap((entry, offset) =>
            offset >= 10
              ? Option.toArray(projectEntry(entry, offset)).map(
                  (item) => item.offset
                )
              : []
          )
        );
        assert.isAbove(through.items.length, HISTORY_MAX_LIMIT);
        assert.strictEqual(near.entriesOffset, length - 50);
      }).pipe(Effect.scoped)
  );

  it("fails closed when stored permissions do not decode", () => {
    assert.deepStrictEqual(
      bindingOf({
        threadId: "thr_bad",
        permissions: { mode: "everything", allow: [] },
        role: null,
        origin: null,
        projectTitle: null,
        interaction: "default",
        disabledSkills: [],
      }).permissions,
      FAIL_CLOSED_PERMISSIONS
    );
    assert.deepStrictEqual(
      bindingOf({
        threadId: "thr_ok",
        permissions: { mode: "auto", allow: ["bash"] },
        role: null,
        origin: null,
        projectTitle: null,
        interaction: "default",
        disabledSkills: [],
      }).permissions,
      { mode: "auto", allow: ["bash"] }
    );
  });

  it("reads a version 1 thread doc as one with no role, origin or project title", () => {
    const kept = {
      threadId: "thr_kept",
      permissions: { mode: "auto", allow: ["bash"] },
    };
    const migrated = migrateThreadDoc(kept, 1);

    assert.deepStrictEqual(migrated, {
      threadId: "thr_kept",
      permissions: { mode: "auto", allow: ["bash"] },
      role: null,
      origin: null,
      projectTitle: null,
      interaction: "default",
      disabledSkills: [],
    });
    assert.deepStrictEqual(
      migrateThreadDoc({ threadId: "thr_kept", permissions: "garbled" }, 1)
        .permissions,
      { mode: FAIL_CLOSED_PERMISSIONS.mode, allow: [] }
    );

    const binding = bindingOf(migrated);

    assert.deepStrictEqual(
      [binding.role, binding.origin, binding.projectTitle],
      [Option.none(), Option.none(), Option.none()]
    );
  });

  it("binds the role, origin and project title a thread doc keeps, and none it cannot read", () => {
    const binding = bindingOf(
      migrateThreadDoc(
        {
          threadId: "thr_child",
          permissions: { mode: "auto", allow: [] },
          role: "subagent",
          origin: "brain-peer",
          projectTitle: "Cairn",
        },
        THREAD_DOC_VERSION
      )
    );
    const unreadable = bindingOf({
      threadId: "thr_child",
      permissions: { mode: "auto", allow: [] },
      role: "overlord",
      origin: "",
      projectTitle: "   ",
      interaction: "default",
      disabledSkills: [],
    });

    assert.deepStrictEqual(
      [binding.role, binding.origin, binding.projectTitle],
      [Option.some("subagent"), Option.some("brain-peer"), Option.some("Cairn")]
    );
    assert.deepStrictEqual(
      [unreadable.role, unreadable.origin, unreadable.projectTitle],
      [Option.none(), Option.none(), Option.none()]
    );
  });
});

describe("TranscriptStream", () => {
  it.effect("windows the last ten user turns and pages history back", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi, transcript } = yield* kit.current;
      const threadId = thread("thr_window");
      const conversationId = yield* pi.createConversation(
        specOf(threadId, kit.dir)
      );

      kit.faux.setResponses(
        Array.from({ length: 12 }, (_, turn) => textTurn(`answer ${turn}`))
      );

      for (let turn = 0; turn < 12; turn += 1) {
        yield* runTurn(pi, threadId, `req_${turn}`, `question ${turn}`);
      }

      const window = yield* transcript.window(conversationId);
      const users = window.items.filter((item) => item.role === "user");
      const history = yield* transcript.history(conversationId, {
        beforeOffset: window.entriesOffset,
        limit: 3,
        through: Option.none(),
      });

      assert.strictEqual(users.length, 10);
      assert.strictEqual(users[0]?.from, "user");
      assert.isAbove(window.entriesOffset, 0);
      assert.strictEqual(window.items[0]?.offset, window.entriesOffset);
      assert.strictEqual(window.activeEntries, 12 * 2 + 1);
      assert.strictEqual(history.entriesOffset, window.entriesOffset - 3);
      assert.isTrue(
        history.items.every((item) => item.offset < window.entriesOffset)
      );
      assert.deepStrictEqual(
        history.items.map((item) => item.role),
        ["assistant", "user", "assistant"]
      );
    }).pipe(Effect.scoped)
  );

  it.effect("caps the window by entries and by bytes", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_caps");

      yield* pi.createConversation(specOf(threadId, kit.dir));
      kit.faux.setResponses(
        Array.from({ length: 4 }, (_, turn) =>
          textTurn(`${"x".repeat(2000)} ${turn}`)
        )
      );

      for (let turn = 0; turn < 4; turn += 1) {
        yield* runTurn(pi, threadId, `req_${turn}`, `question ${turn}`);
      }

      const entries = yield* pi.readEntries(threadId);
      const byEntries = windowOf(entries, {
        maxUserTurns: 10,
        maxEntries: 3,
        maxBytes: 1_048_576,
      });
      const byBytes = windowOf(entries, {
        maxUserTurns: 10,
        maxEntries: 75,
        maxBytes: 5000,
      });

      assert.strictEqual(byEntries.entriesOffset, entries.length - 3);
      assert.isBelow(byBytes.items.length, entries.length);
      assert.isAtLeast(byBytes.items.length, 1);
      assert.isBelow(JSON.stringify(byBytes.items).length, 5000 + 2000);
      assert.isTrue(entries.filter(isTurnEntry).length === 4);
    }).pipe(Effect.scoped)
  );

  it.effect("strips stamps, refers to images and tells roles apart", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi, transcript } = yield* kit.current;
      const threadId = thread("thr_project");
      const conversationId = yield* pi.createConversation(
        specOf(threadId, kit.dir)
      );
      const long = "y".repeat(70 * 1024);

      yield* appendRaw(pi, conversationId, [
        {
          kind: "cairn.user",
          data: { from: "user", [CLAUDE_STAMP]: { session: "s1" } },
          model: [
            {
              role: "user",
              content: [
                { type: "text", text: "look at this" },
                {
                  type: "image",
                  data: "aGVsbG8gd29ybGQ=",
                  mimeType: "image/png",
                },
              ],
              timestamp: 0,
            },
          ],
        },
        { kind: "cairn.notice", data: { text: "heads up" } },
        { kind: "cairn.notice", data: { text: long } },
        { kind: CLAUDE_STAMP, data: { hidden: true } },
      ]);

      kit.faux.setResponses([textTurn("brain heard")]);

      const handle = yield* durable(
        "conversation",
        async (context) =>
          await pi.harness.conversation(conversationId, context)
      );

      yield* durable("brain-input", async (context) => {
        await handle?.submit(
          { type: "input", requestId: "brain_1", content: "brain input" },
          context
        );
      });
      yield* pi.waitForIdle(threadId);

      const window = yield* transcript.window(conversationId);
      const roles = window.items.map((item) => item.role);
      const [user] = window.items;
      const notices = window.items.filter((item) => item.role === "notice");
      const text = JSON.stringify(window.items);

      assert.deepStrictEqual(roles, [
        "user",
        "notice",
        "notice",
        "brain_input",
        "assistant",
      ]);
      assert.strictEqual(user?.from, "user");
      assert.notInclude(text, CLAUDE_STAMP);
      assert.notInclude(text, "aGVsbG8gd29ybGQ=");
      assert.include(text, '"_tag":"ImageRef"');
      assert.include(text, '"mimeType":"image/png"');
      assert.isTrue(notices[1]?.truncated);
      assert.include(JSON.stringify(notices[1]?.data), TRUNCATION_MARKER);
      assert.isFalse(notices[0]?.truncated);
    }).pipe(Effect.scoped)
  );

  it.effect("merges live deltas into the stream without storing them", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi, transcript, hub } = yield* kit.current;
      const threadId = thread("thr_stream");
      const conversationId = yield* pi.createConversation(
        specOf(threadId, kit.dir)
      );
      const events = yield* Queue.unbounded<TranscriptEvent>();

      yield* transcript.stream(conversationId).pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped
      );

      const snapshot = yield* Queue.take(events);

      yield* hub.publish(conversationId, {
        _tag: "ToolOutput",
        callId: "call_live",
        chunk: "live-only-marker",
      });

      const live = yield* Queue.take(events);

      kit.faux.setResponses([textTurn("durable answer")]);
      yield* runTurn(pi, threadId, "req_1", "hello");

      const appended: Array<TranscriptEvent> = [];

      while (
        !appended.some(
          (event) =>
            event._tag === "Appended" && event.item.role === "assistant"
        )
      ) {
        appended.push(yield* Queue.take(events));
      }

      const stored = JSON.stringify(yield* pi.readEntries(threadId));

      assert.strictEqual(snapshot._tag, "Snapshot");
      assert.deepStrictEqual(live, {
        _tag: "Live",
        delta: {
          _tag: "ToolOutput",
          callId: "call_live",
          chunk: "live-only-marker",
        },
      });
      assert.deepStrictEqual(
        appended.flatMap((event) =>
          event._tag === "Appended" ? [event.item.role] : []
        ),
        ["user", "assistant"]
      );
      assert.notInclude(stored, "live-only-marker");
    }).pipe(Effect.scoped)
  );
});
