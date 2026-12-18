import { writeFileSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import {
  THREAD_LIST_TOOL,
  THREAD_READ_TOOL,
  THREAD_READ_TOOLS,
  THREAD_SEARCH_TOOL,
} from "@cairn/domain/ThreadReadTools";
import { ModelSpec, Title } from "@cairn/domain/Types";
import type { ThreadRole } from "@cairn/domain/Types";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { FauxProviderHandle } from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type {
  Conversation,
  EntryRecord,
  Extension,
  JsonObject,
} from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Context, DateTime, Effect, Layer, Option, Ref, Schema } from "effect";

import { ThreadDoc } from "../src/pi/ThreadDoc.ts";
import { hiddenToolsOf } from "../src/tools/RoleGate.ts";
import {
  pageRequestOf,
  readingText,
  THREAD_READ_REFUSED_TEXT,
  ThreadReadArgs,
  ThreadReader,
  ThreadReadTools,
} from "../src/tools/ThreadReadTools.ts";
import type {
  ListedThread,
  ThreadListRequest,
  ThreadReadRequest,
  ThreadSearchRequest,
} from "../src/tools/ThreadReadTools.ts";
import {
  pageOf,
  THREAD_READ_BUDGET,
  THREAD_READ_MAX_ITEM_CHARS,
} from "../src/transcript/ThreadPages.ts";
import type { PageRequest, ThreadPage } from "../src/transcript/ThreadPages.ts";
import {
  permissionsOf,
  runTurn,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";

const CALLER = ThreadId.make("thread-reading");

const EARLIER = ThreadId.make("thread-earlier");

const PROJECT = ProjectId.make("project-reading");

const AT = DateTime.makeUnsafe("2026-12-12T09:00:00Z");

const earlierThread: ListedThread = {
  threadId: EARLIER,
  title: Option.some(Title.make("Earlier work")),
  place: "earlier_project_thread",
  parentThreadId: Option.none(),
  activity: "idle",
  archived: false,
  model: Option.some(ModelSpec.make("faux/faux-1")),
  lastActivityAt: AT,
  isCaller: false,
};

const request = (overrides: Partial<PageRequest> = {}): PageRequest => ({
  view: "messages",
  toolResults: "whole",
  before: Option.none(),
  after: Option.none(),
  item: Option.none(),
  textOffset: 0,
  limit: 10,
  maxCharsPerItem: 500,
  budget: THREAD_READ_BUDGET,
  ...overrides,
});

interface Calls {
  readonly list: ReadonlyArray<ThreadListRequest>;
  readonly read: ReadonlyArray<ThreadReadRequest>;
  readonly search: ReadonlyArray<ThreadSearchRequest>;
}

interface Rig {
  readonly calls: Ref.Ref<Calls>;
  readonly extension: Extension;
  readonly faux: FauxProviderHandle;
  readonly harness: Harness;
}

const cannedReader = (calls: Ref.Ref<Calls>): ThreadReader["Service"] =>
  ThreadReader.of({
    list: (listRequest) =>
      Effect.as(
        Ref.update(calls, (all) => ({
          ...all,
          list: [...all.list, listRequest],
        })),
        {
          projectId: PROJECT,
          projectTitle: Option.some(Title.make("Reading")),
          threads: [earlierThread],
          cursor: listRequest.cursor,
          total: 1,
        }
      ),
    read: (readRequest) =>
      Effect.as(
        Ref.update(calls, (all) => ({
          ...all,
          read: [...all.read, readRequest],
        })),
        {
          thread: earlierThread,
          page: {
            view: readRequest.page.view,
            total: 3,
            oneItem: false,
            items: [
              {
                position: 7,
                label: "assistant",
                text: "x".repeat(500),
                start: 0,
                end: 500,
                length: 1200,
              },
            ],
            earlier: Option.some(7),
            later: Option.none(),
            missingItem: Option.none(),
          },
        }
      ),
    search: (searchRequest) =>
      Effect.as(
        Ref.update(calls, (all) => ({
          ...all,
          search: [...all.search, searchRequest],
        })),
        { hits: [], more: false, partial: false }
      ),
  });

const rigWith = Effect.fnUntraced(function* (
  readerOf: (calls: Ref.Ref<Calls>) => ThreadReader["Service"]
) {
  const calls = yield* Ref.make<Calls>({ list: [], read: [], search: [] });
  const reader = Layer.succeed(ThreadReader, readerOf(calls));
  const services = yield* Layer.build(
    ThreadReadTools.layerNoDeps.pipe(Layer.provide(reader))
  );
  const { extension } = Context.get(services, ThreadReadTools);
  const faux = fauxProvider();
  const harness = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const models = createModels();
      const registry = createRegistry();

      models.setProvider(faux.provider);
      registry.install(extension);

      const opened = await Harness.open(
        new MemoryStorage(),
        { models, registry },
        BACKGROUND_CONTEXT
      );

      opened.resume();

      return opened;
    }),
    (opened) =>
      Effect.promise(async () => {
        await opened.close(BACKGROUND_CONTEXT);
      })
  );

  return { calls, extension, faux, harness } satisfies Rig;
});

const rig = rigWith(cannedReader);

const openThread = (opened: Rig, role: ThreadRole | null) =>
  Effect.promise(async () => {
    const model = opened.faux.getModel();

    return await opened.harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: model.provider, modelId: model.id } },
        init: async (tx, conversationId) => {
          const doc = await tx.doc(ThreadDoc, conversationId);

          doc.threadId = CALLER;
          doc.role = role;
        },
      },
      BACKGROUND_CONTEXT
    );
  });

interface Seen {
  readonly text: string;
  readonly isError: boolean;
}

const resultOf = (conversation: Conversation) =>
  Effect.promise(async () => {
    const view = await conversation.context(BACKGROUND_CONTEXT);

    return view.entries
      .flatMap((entry) => entry.model ?? [])
      .flatMap((message): ReadonlyArray<Seen> =>
        message.role === "toolResult"
          ? [
              {
                text: message.content
                  .flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join("\n"),
                isError: message.isError,
              },
            ]
          : []
      );
  });

const callTool = Effect.fnUntraced(function* (
  opened: Rig,
  role: ThreadRole | null,
  name: string,
  args: JsonObject
) {
  const conversation = yield* openThread(opened, role);

  opened.faux.setResponses([
    fauxAssistantMessage([fauxToolCall(name, args, { id: "call_0" })], {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage([fauxText("done")]),
  ]);
  yield* Effect.promise(async () => {
    await conversation.submit(
      { type: "input", content: "go" },
      BACKGROUND_CONTEXT
    );
    await conversation.waitForIdle(BACKGROUND_CONTEXT);
  });

  const [seen] = yield* resultOf(conversation);

  assert.isDefined(seen);

  return seen ?? { text: "", isError: true };
});

describe("the thread reading tools", () => {
  it.effect(
    "registers thread_list, thread_read and thread_search as replay-safe and hides them from a judge only",
    () =>
      Effect.gen(function* () {
        const opened = yield* rig;
        const tools = opened.extension.tools ?? [];

        assert.deepStrictEqual(
          tools.map((tool) => tool.name),
          [THREAD_LIST_TOOL, THREAD_READ_TOOL, THREAD_SEARCH_TOOL]
        );
        assert.isTrue(tools.every((tool) => tool.replay === "safe"));
        assert.deepStrictEqual(
          (
            [
              "project",
              "scratch",
              "subagent",
              "workflow_node",
              "judge",
            ] as const
          ).map((role) =>
            THREAD_READ_TOOLS.some((name) => hiddenToolsOf(role).includes(name))
          ),
          [false, false, false, false, true]
        );
      }).pipe(Effect.scoped)
  );

  it.effect("refuses a judge without reading anything", () =>
    Effect.gen(function* () {
      const opened = yield* rig;
      const seen = yield* callTool(opened, "judge", THREAD_READ_TOOL, {
        thread_id: EARLIER,
      });

      assert.isTrue(seen.isError);
      assert.strictEqual(seen.text, THREAD_READ_REFUSED_TEXT(THREAD_READ_TOOL));
      assert.deepStrictEqual(yield* Ref.get(opened.calls), {
        list: [],
        read: [],
        search: [],
      });
    }).pipe(Effect.scoped)
  );

  it.effect(
    "decodes thread_read's arguments, clamps its limits and says how to read on past a cut",
    () =>
      Effect.gen(function* () {
        const opened = yield* rig;
        const seen = yield* callTool(opened, "subagent", THREAD_READ_TOOL, {
          thread_id: `  ${EARLIER} `,
          view: "activity",
          before_position: 12,
          limit: 500,
          max_chars_per_item: 90_000,
        });
        const [sent] = (yield* Ref.get(opened.calls)).read;

        assert.isFalse(seen.isError);
        assert.deepStrictEqual(
          sent === undefined
            ? null
            : {
                caller: sent.callerThreadId,
                threadId: sent.threadId,
                view: sent.page.view,
                before: sent.page.before,
                after: sent.page.after,
                limit: sent.page.limit,
                maxChars: sent.page.maxCharsPerItem,
                budget: sent.page.budget,
              },
          {
            caller: CALLER,
            threadId: EARLIER,
            view: "activity",
            before: Option.some(12),
            after: Option.none(),
            limit: 100,
            maxChars: THREAD_READ_MAX_ITEM_CHARS,
            budget: THREAD_READ_BUDGET,
          }
        );
        assert.include(
          seen.text,
          `[Earlier work](cairn-thread://v1/${EARLIER})`
        );
        assert.include(
          seen.text,
          `[cut at 500 of 1200 characters: read on with thread_id ${EARLIER}, view activity, item_position 7, text_offset 500]`
        );
        assert.include(
          seen.text,
          `Earlier items: thread_id ${EARLIER}, view activity, before_position 7.`
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses arguments that do not decode before asking the reader",
    () =>
      Effect.gen(function* () {
        const opened = yield* rig;
        const shortQuery = yield* callTool(
          opened,
          "project",
          THREAD_SEARCH_TOOL,
          { query: " a " }
        );
        const badView = yield* callTool(opened, "project", THREAD_READ_TOOL, {
          thread_id: EARLIER,
          view: "everything",
        });
        const badStart = yield* callTool(opened, "project", THREAD_READ_TOOL, {
          thread_id: EARLIER,
          after_position: -2,
        });
        const listed = yield* callTool(opened, "scratch", THREAD_LIST_TOOL, {});

        assert.deepStrictEqual(
          [shortQuery, badView, badStart].map((seen) => [
            seen.isError,
            /thread_(?:search|read)/u.test(seen.text),
          ]),
          [
            [true, true],
            [true, true],
            [true, true],
          ]
        );
        assert.isFalse(listed.isError);
        assert.include(listed.text, "Threads 1 to 1 of 1");
        assert.include(listed.text, "earlier project thread");

        const calls = yield* Ref.get(opened.calls);

        assert.deepStrictEqual(
          [calls.read.length, calls.search.length, calls.list.length],
          [0, 0, 1]
        );
        assert.deepStrictEqual(
          calls.list.map((sent) => [
            sent.includeSubagents,
            sent.cursor,
            sent.limit,
          ]),
          [[true, 0, 10]]
        );
      }).pipe(Effect.scoped)
  );
});

const textOf = (page: ThreadPage): string =>
  readingText({ thread: earlierThread, page });

const decodeReadArgs = Schema.decodeUnknownEffect(ThreadReadArgs);

const followed = (hint: string) =>
  decodeReadArgs(
    Object.fromEntries(
      hint.split(", ").map((pair) => {
        const [key = "", value = ""] = pair.split(" ");

        return [key, /^-?\d+$/u.test(value) ? Number(value) : value];
      })
    )
  ).pipe(Effect.map((args) => pageRequestOf(args, "subagent")));

describe("paging a thread's transcript", () => {
  it.effect(
    "pages newest first with stable positions, reads from the start, shows tool calls only in the activity view and reads a cut item on",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_pages");
        const long = `Beans ${"and more beans ".repeat(60)}end.`;

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([
          toolTurn([["read_file", { path: "garden/beans.md" }]]),
          textTurn(long),
          textTurn("Second answer."),
          textTurn("Third answer."),
        ]);
        yield* runTurn(pi, threadId, "req_1", "First question?");

        const before = yield* runTurn(
          pi,
          threadId,
          "req_2",
          "Second question?"
        );
        const firstRead = pageOf(before, request({ limit: 2 }));
        const firstOldest = firstRead.items[0]?.position ?? 0;
        const olderThen = pageOf(
          before,
          request({ before: Option.some(firstOldest) })
        );
        const entries = yield* runTurn(
          pi,
          threadId,
          "req_3",
          "Third question?"
        );
        const olderNow = pageOf(
          entries,
          request({ before: Option.some(firstOldest) })
        );
        const firstNow = pageOf(
          entries,
          request({ limit: 2, after: Option.some(firstOldest - 1) })
        );
        const newest = pageOf(entries, request({ limit: 2 }));
        const older = pageOf(
          entries,
          request({
            limit: 2,
            before: Option.some(newest.items[0]?.position ?? 0),
          })
        );
        const fromStart = pageOf(
          entries,
          request({ limit: 2, after: Option.some(-1) })
        );
        const activity = pageOf(entries, request({ view: "activity" }));
        const [, longItem] = fromStart.items;
        const rest = pageOf(
          entries,
          request({
            item: Option.some(longItem?.position ?? 0),
            textOffset: longItem?.end ?? 0,
          })
        );

        assert.deepStrictEqual(
          newest.items.map((item) => [item.label, item.text]),
          [
            ["user", "Third question?"],
            ["assistant", "Third answer."],
          ]
        );
        assert.deepStrictEqual(olderNow.items, olderThen.items);
        assert.isNotEmpty(olderNow.items);
        assert.deepStrictEqual(firstNow.items, firstRead.items);
        assert.deepStrictEqual(
          firstRead.items.map((item) => item.text),
          ["Second question?", "Second answer."]
        );
        assert.deepStrictEqual(
          older.items.map((item) => item.text),
          ["Second question?", "Second answer."]
        );
        assert.deepStrictEqual(
          Option.getOrNull(newest.earlier),
          newest.items[0]?.position ?? null
        );
        assert.isTrue(Option.isNone(newest.later));
        assert.strictEqual(newest.total, 6);
        assert.deepStrictEqual(
          fromStart.items.map((item) => [item.label, item.end, item.length]),
          [
            ["user", 15, 15],
            ["assistant", 500, long.length],
          ]
        );
        assert.deepStrictEqual(
          Option.getOrNull(fromStart.later),
          longItem?.position ?? null
        );
        assert.deepStrictEqual(
          rest.items.map((item) => [item.start, item.text]),
          [[500, long.slice(500)]]
        );
        assert.isTrue(
          activity.items.some((item) =>
            item.text.includes('→ read_file {"path":"garden/beans.md"}')
          )
        );
        assert.isTrue(
          activity.items.some((item) =>
            item.label.startsWith("tool result: read_file")
          )
        );
        assert.isFalse(
          [...newest.items, ...older.items, ...fromStart.items].some((item) =>
            item.text.includes("→ read")
          )
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "a cut tool result's note, followed as written, reads the rest of that tool result in the activity view",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_cut_result");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([
          toolTurn([["read_file", { path: "garden/beans.md" }]]),
          textTurn("Read it."),
        ]);

        const entries = yield* runTurn(pi, threadId, "req_1", "Read beans.");
        const page = pageOf(
          entries,
          request({ view: "activity", maxCharsPerItem: 12 })
        );
        const result = page.items.find((item) =>
          item.label.startsWith("tool result: read_file")
        );
        const note = /read on with (?<hint>[^\]]+)\]/u.exec(
          textOf(page).split(`[#${String(result?.position ?? -1)} `)[1] ?? ""
        );
        const rest = pageOf(entries, yield* followed(note?.groups?.hint ?? ""));
        const restText = textOf(rest);

        assert.isDefined(result);
        assert.isNotNull(note);
        assert.deepStrictEqual(
          rest.items.map((item) => [item.position, item.label, item.start]),
          [[result?.position, result?.label, result?.end]]
        );
        assert.notInclude(restText, "Nothing comes before");
        assert.notInclude(restText, "Nothing comes after");
        assert.notInclude(restText, "before_position");
      }).pipe(Effect.scoped)
  );

  it.effect(
    "an empty range says where the thread's items are and which position to read from",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_empty_range");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([textTurn("One."), textTurn("Two.")]);
        yield* runTurn(pi, threadId, "req_1", "First?");

        const entries = yield* runTurn(pi, threadId, "req_2", "Second?");
        const whole = pageOf(entries, request());
        const newest = whole.items.at(-1)?.position ?? 0;
        const oldest = whole.items[0]?.position ?? 0;
        const pastNewest = pageOf(
          entries,
          request({ after: Option.some(newest) })
        );
        const beforeOldest = pageOf(
          entries,
          request({ before: Option.some(oldest) })
        );
        const back = pageOf(
          entries,
          request({
            before: Option.some(Option.getOrElse(pastNewest.earlier, () => -1)),
          })
        );
        const forward = pageOf(
          entries,
          request({
            after: Option.some(
              Option.getOrElse(beforeOldest.later, () => newest)
            ),
          })
        );

        assert.isEmpty(pastNewest.items);
        assert.notInclude(textOf(pastNewest), "Nothing comes before");
        assert.include(
          textOf(pastNewest),
          `Earlier items: thread_id ${EARLIER}, before_position ${String(newest + 1)}.`
        );
        assert.isTrue(Option.isNone(pastNewest.later));
        assert.deepStrictEqual(back.items, whole.items);
        assert.isEmpty(beforeOldest.items);
        assert.notInclude(textOf(beforeOldest), "Nothing comes after");
        assert.isTrue(Option.isNone(beforeOldest.earlier));
        assert.deepStrictEqual(forward.items, whole.items);
      }).pipe(Effect.scoped)
  );

  it.effect(
    "keeps a page within its character budget, dropping the oldest items first",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_budget");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses(
          Array.from({ length: 4 }, (_, index) =>
            textTurn(`${String(index)}${"y".repeat(9000)}`)
          )
        );

        let entries = yield* runTurn(pi, threadId, "req_0", "Go 0");

        for (const index of [1, 2, 3]) {
          entries = yield* runTurn(
            pi,
            threadId,
            `req_${String(index)}`,
            `Go ${String(index)}`
          );
        }

        const page = pageOf(
          entries,
          request({ limit: 100, maxCharsPerItem: THREAD_READ_MAX_ITEM_CHARS })
        );
        const shown = page.items.reduce(
          (sum, item) => sum + item.text.length,
          0
        );

        assert.isAtMost(shown, THREAD_READ_BUDGET);
        assert.isBelow(page.items.length, page.total);
        assert.deepStrictEqual(page.items.at(-1)?.text.slice(0, 1), "3");
        assert.isTrue(Option.isSome(page.earlier));
      }).pipe(Effect.scoped)
  );
});

const LEDGER_HEAD = "Seed ledger, kept in the shed.";

const LEDGER_MIDDLE = "row 20: beans";

const LEDGER_TAIL = "end of the ledger 5c1e";

const LEDGER = [
  LEDGER_HEAD,
  ...Array.from(
    { length: 400 },
    (_, index) => `row ${String(index)}: beans and peas`
  ),
  LEDGER_TAIL,
].join("\n");

const READERS: ReadonlyArray<ThreadRole> = ["project", "subagent", "scratch"];

const pagesOver =
  (entries: ReadonlyArray<EntryRecord>) =>
  (calls: Ref.Ref<Calls>): ThreadReader["Service"] =>
    ThreadReader.of({
      ...cannedReader(calls),
      read: (readRequest) =>
        Effect.succeed({
          thread: earlierThread,
          page: pageOf(entries, readRequest.page),
        }),
    });

describe("another thread's tool results", () => {
  it.effect(
    "reach a project thread only as a one-line summary that no view or offset reads past, and a subagent or scratch thread whole",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const worker = thread("thr_ledger_worker");

        yield* Effect.sync(() => {
          writeFileSync(path.join(kit.dir, "ledger.md"), LEDGER);
        });
        yield* pi.createConversation(
          specOf(worker, kit.dir, permissionsOf("full-access"), "subagent")
        );
        kit.faux.setResponses([
          toolTurn([["read_file", { path: "ledger.md" }]]),
          textTurn("Read the ledger."),
        ]);

        const entries = yield* runTurn(pi, worker, "req_ledger", "Read it.");
        const position =
          pageOf(entries, request({ view: "activity", limit: 100 })).items.find(
            (item) => item.label.startsWith("tool result: read_file")
          )?.position ?? -1;
        const opened = yield* rigWith(pagesOver(entries));
        const reads: ReadonlyArray<JsonObject> = [
          { view: "activity", limit: 100, max_chars_per_item: 20_000 },
          {
            view: "activity",
            after_position: -1,
            limit: 100,
            max_chars_per_item: 20_000,
          },
          { limit: 100, max_chars_per_item: 20_000 },
          {
            view: "activity",
            item_position: position,
            max_chars_per_item: 20_000,
          },
          {
            view: "activity",
            item_position: position,
            text_offset: 150,
            max_chars_per_item: 20_000,
          },
          {
            view: "activity",
            item_position: position,
            text_offset: LEDGER.length - LEDGER_TAIL.length,
            max_chars_per_item: 20_000,
          },
          {
            view: "messages",
            item_position: position,
            text_offset: LEDGER.length - LEDGER_TAIL.length,
          },
        ];
        const seen = [];

        for (const reader of READERS) {
          const texts = [];

          for (const args of reads) {
            const read = yield* callTool(opened, reader, THREAD_READ_TOOL, {
              thread_id: EARLIER,
              ...args,
            });

            texts.push(read.text);
          }

          seen.push({
            reader,
            head: texts.some((text) => text.includes(LEDGER_HEAD)),
            middle: texts.some((text) => text.includes(LEDGER_MIDDLE)),
            tail: texts.some((text) => text.includes(LEDGER_TAIL)),
            summarized: texts.some((text) =>
              text.includes("tool result: read_file (summary)")
            ),
          });
        }

        assert.isAtLeast(position, 0);
        assert.deepStrictEqual(seen, [
          {
            reader: "project",
            head: true,
            middle: false,
            tail: false,
            summarized: true,
          },
          {
            reader: "subagent",
            head: true,
            middle: true,
            tail: true,
            summarized: false,
          },
          {
            reader: "scratch",
            head: true,
            middle: true,
            tail: true,
            summarized: false,
          },
        ]);
      }).pipe(Effect.scoped)
  );
});
