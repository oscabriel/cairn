import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { RequestLaunch, Thread } from "@cairn/domain/aggregates/Thread";
import type { LaunchSpec, ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { asSystem } from "@cairn/domain/AsSystem";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { THREAD_LIST_TOOL } from "@cairn/domain/ThreadReadTools";
import { BriefText, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { ThreadReader } from "@cairn/harness/tools/ThreadReadTools";
import type { ThreadReadRequest } from "@cairn/harness/tools/ThreadReadTools";
import { THREAD_READ_BUDGET } from "@cairn/harness/transcript/ThreadPages";
import type { PageRequest } from "@cairn/harness/transcript/ThreadPages";
import type { Message } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Predicate } from "effect";

import { DomainAccess } from "../src/model/DomainAccess.ts";
import { HarnessAccess } from "../src/rim/HarnessAccess.ts";
import { ThreadReaderLive } from "../src/rim/ThreadReaderLive.ts";
import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  respond,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const READER_LIMIT = testLimit(120_000);

const GARDEN = ProjectId.make("p-read-garden");

const SHED = ProjectId.make("p-read-shed");

const EARLIER = ThreadId.make("t-read-earlier");

const CURRENT = ThreadId.make("t-read-current");

const CHILD = ThreadId.make("subagent-read-child");

const ELSEWHERE = ThreadId.make("t-read-elsewhere");

const BRIEF = "Read README and say what it holds.";

const UNDER_THE_FRAME = "kept under the cold frame 3b9e";

const launchOf = (title: string): LaunchSpec => ({
  title: Option.some(Title.make(title)),
  model: Option.some(FAUX_MODEL),
  workspace: {
    _tag: "ProjectCheckout",
    branch: Option.none(),
    path: Option.none(),
  },
  modeCeiling: "full-access",
  permissions: { mode: "full-access", allow: [] },
  budget: NO_LIMIT_BUDGET,
});

const page = (overrides: Partial<PageRequest> = {}): PageRequest => ({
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

const answers = (entries: ReadonlyArray<EntryRecord>) =>
  entries.filter((entry) => entry.kind === "pi.assistant").length;

const transcriptOf = (brain: Brain, threadId: ThreadId) =>
  brain.pi.readEntries(threadId).pipe(Effect.orElseSucceed(() => []));

const answered = (brain: Brain, threadId: ThreadId, count: number) =>
  eventually(
    `${threadId} to hold ${String(count)} answers`,
    transcriptOf(brain, threadId),
    (entries) => answers(entries) >= count
  );

const harnessIdle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const recordOf = (brain: Brain, threadId: ThreadId) =>
  brain.access.run(
    Effect.gen(function* () {
      const threads = yield* Thread;
      const state = yield* threads.get(threadId);

      return state._tag === "Thread"
        ? Option.some<ThreadRecord>(state)
        : Option.none<ThreadRecord>();
    })
  );

const resting = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to rest after its launch`,
    recordOf(brain, threadId),
    (thread) =>
      Option.exists(
        thread,
        (found) => found.launched && found.run.activity === "idle"
      )
  );

const toolResultTexts = (entries: ReadonlyArray<EntryRecord>) =>
  entries
    .filter((entry) => entry.kind === "pi.tool-result")
    .flatMap((entry) => entry.model ?? [])
    .flatMap((message: Message) =>
      message.role === "toolResult"
        ? [
            message.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("\n"),
          ]
        : []
    );

const readerOf = (brain: Brain) =>
  Layer.build(
    ThreadReaderLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(DomainAccess, brain.access),
          Layer.succeed(
            HarnessAccess,
            HarnessAccess.of({
              harness: Effect.succeed(brain.pi),
              fill: () => Effect.void,
            })
          )
        )
      )
    )
  ).pipe(Effect.map(Context.get(ThreadReader)));

const readOf = (
  reader: ThreadReader["Service"],
  threadId: ThreadId,
  overrides: Partial<PageRequest> = {}
) => {
  const request: ThreadReadRequest = {
    callerThreadId: CURRENT,
    threadId,
    page: page(overrides),
  };

  return reader.read(request);
};

describe("reading the brain's threads from a thread", () => {
  it.live(
    "lists the earlier project thread after a refresh, pages a child's activity with its tool calls, keeps a page's positions after new entries are appended, and searches this project's threads with an accented query within its bound but never in a tool result's text",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-thread-reader-");
        const garden = path.join(dir, "garden");
        const shed = path.join(dir, "shed");

        mkdirSync(garden);
        mkdirSync(shed);
        writeFileSync(
          path.join(garden, "README"),
          `hello from the garden\n${UNDER_THE_FRAME}\n`
        );

        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Reader laptop");
        const sendTo = (threadId: ThreadId, text: string) =>
          postJson(
            `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
            { text },
            bearer(device.token)
          );

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId: GARDEN,
              title: Title.make("Garden"),
              root: garden,
              isScratch: false,
            });
            yield* api.AddProject({
              projectId: SHED,
              title: Title.make("Shed"),
              root: shed,
              isScratch: false,
            });
            yield* api.LaunchProjectThread(
              {
                threadId: EARLIER,
                projectId: GARDEN,
                launch: launchOf("Planting plan"),
              },
              { consistency: "strong" }
            );
            yield* api.LaunchProjectThread(
              {
                threadId: ELSEWHERE,
                projectId: SHED,
                launch: launchOf("Café crème for the shed"),
              },
              { consistency: "strong" }
            );
          })
        );
        yield* harnessIdle(brain, EARLIER);
        yield* harnessIdle(brain, ELSEWHERE);
        yield* respond(brain, [textTurn("Noted, along the north fence.")]);
        yield* sendTo(EARLIER, "We ordered Café Crème beans for the fence.");
        yield* answered(brain, EARLIER, 1);
        yield* harnessIdle(brain, EARLIER);

        yield* respond(brain, [
          toolTurn([["read_file", { path: "README" }]]),
          textTurn("The README says hello from the garden."),
          textTurn("The child read the README."),
        ]);
        yield* brain.access.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            yield* threads
              .send(
                new RequestLaunch({
                  threadId: CHILD,
                  projectId: GARDEN,
                  lineage: Option.some({
                    parentThreadId: EARLIER,
                    rootThreadId: EARLIER,
                    relation: "subagent",
                  }),
                  launch: launchOf("Café crème README reader"),
                  initialPrompt: Option.some(BriefText.make(BRIEF)),
                  doneWhen: Option.none(),
                })
              )
              .pipe(asSystem("test"));
          })
        );
        yield* answered(brain, CHILD, 2);
        yield* harnessIdle(brain, CHILD);
        yield* answered(brain, EARLIER, 2);
        yield* harnessIdle(brain, EARLIER);

        yield* withApi(brain, device.token, (api) =>
          api.RefreshProjectThread(
            {
              projectId: GARDEN,
              replaces: EARLIER,
              threadId: CURRENT,
              launch: launchOf("Café crème follow-up"),
              forkFrom: Option.none(),
            },
            { consistency: "strong" }
          )
        );
        yield* resting(brain, CURRENT);
        yield* harnessIdle(brain, CURRENT);
        yield* respond(brain, [
          toolTurn([[THREAD_LIST_TOOL, {}]]),
          textTurn("The earlier thread is listed."),
        ]);
        yield* sendTo(CURRENT, "Which threads came before you?");

        const currentEntries = yield* answered(brain, CURRENT, 2);
        const listed = toolResultTexts(currentEntries).join("\n");
        const reader = yield* readerOf(brain);
        const newest = yield* readOf(reader, CHILD, {
          view: "activity",
          limit: 2,
        });
        const older = yield* readOf(reader, CHILD, {
          view: "activity",
          limit: 2,
          before: Option.some(newest.page.items[0]?.position ?? 0),
        });
        const wholeActivity = yield* readOf(reader, CHILD, {
          view: "activity",
          limit: 100,
        });
        const messagesOnly = yield* readOf(reader, CHILD, { limit: 100 });
        const otherProject = yield* Effect.flip(readOf(reader, ELSEWHERE));
        const missing = yield* Effect.flip(
          readOf(reader, ThreadId.make("t-read-nowhere"))
        );
        const found = yield* eventually(
          "the earlier thread's message to be found",
          reader.search({
            callerThreadId: CURRENT,
            query: "café crème",
            limit: 10,
          }),
          (result) => result.hits.length >= 2
        );
        const bounded = yield* reader.search({
          callerThreadId: CURRENT,
          query: "café crème",
          limit: 1,
        });
        const inToolResult = yield* reader.search({
          callerThreadId: CURRENT,
          query: UNDER_THE_FRAME,
          limit: 10,
        });
        const listing = yield* reader.list({
          callerThreadId: CURRENT,
          titleContains: Option.none(),
          includeSubagents: false,
          cursor: 0,
          limit: 10,
        });
        const firstRead = yield* readOf(reader, CURRENT, { limit: 1 });
        const firstOldest = firstRead.page.items[0]?.position ?? 0;
        const olderThen = yield* readOf(reader, CURRENT, {
          before: Option.some(firstOldest),
        });

        yield* harnessIdle(brain, CURRENT);
        yield* respond(brain, [textTurn("Nothing else came before.")]);
        yield* sendTo(CURRENT, "Anything else?");
        yield* answered(brain, CURRENT, 3);

        const olderNow = yield* readOf(reader, CURRENT, {
          before: Option.some(firstOldest),
        });
        const firstNow = yield* readOf(reader, CURRENT, {
          limit: 1,
          after: Option.some(firstOldest - 1),
        });
        const newestNow = yield* readOf(reader, CURRENT, { limit: 1 });

        yield* brain.stop;

        const earlierHit = found.hits.find((hit) => hit.threadId === EARLIER);

        expect({
          listedEarlier: listed.includes(
            `(cairn-thread://v1/${EARLIER}): earlier project thread`
          ),
          listedCurrent: listed.includes(
            `(cairn-thread://v1/${CURRENT}) (this thread): project thread`
          ),
          listedElsewhere: listed.includes(ELSEWHERE),
          topLevel: listing.threads.map((thread) => [
            thread.threadId,
            thread.place,
          ]),
          child: {
            place: newest.thread.place,
            parent: newest.thread.parentThreadId,
            olderBefore: older.page.items.every(
              (item) => item.position < (newest.page.items[0]?.position ?? 0)
            ),
            olderCount: older.page.items.length,
            newestLast: newest.page.items.at(-1)?.text,
            toolCall: wholeActivity.page.items.some(
              (item) =>
                item.label === "assistant" &&
                item.text.includes('→ read_file {"path":"README"}')
            ),
            toolResult: wholeActivity.page.items.some(
              (item) =>
                item.label === "tool result: read_file" &&
                item.text.includes("hello from the garden")
            ),
            messages: messagesOnly.page.items.map((item) => item.label),
          },
          afterAppend: {
            older: olderNow.page.items,
            olderShown: olderThen.page.items.length > 0,
            first: firstNow.page.items,
            newest: newestNow.page.items.map((item) => item.text),
          },
          refused: [otherProject, missing].map((error) =>
            error._tag === "ThreadReadRefused" ? error.reason : error._tag
          ),
          search: {
            threads: found.hits.map((hit) => hit.threadId).toSorted(),
            earlierAt: Option.map(
              Option.flatMap(
                Option.fromUndefinedOr(earlierHit),
                (hit) => hit.message
              ),
              (message) => [
                message.source,
                Predicate.isString(message.snippet) &&
                  message.snippet.includes("Café Crème"),
              ]
            ),
            bounded: [bounded.hits.length, bounded.more],
            inToolResult: inToolResult.hits,
            readWhole: wholeActivity.page.items.some((item) =>
              item.text.includes(UNDER_THE_FRAME)
            ),
          },
        }).toStrictEqual({
          listedEarlier: true,
          listedCurrent: true,
          listedElsewhere: false,
          topLevel: [
            [CURRENT, "project_thread"],
            [EARLIER, "earlier_project_thread"],
          ],
          child: {
            place: "subagent",
            parent: Option.some(EARLIER),
            olderBefore: true,
            olderCount: 2,
            newestLast: "The README says hello from the garden.",
            toolCall: true,
            toolResult: true,
            messages: ["brain input", "assistant"],
          },
          afterAppend: {
            older: olderThen.page.items,
            olderShown: true,
            first: firstRead.page.items,
            newest: ["Nothing else came before."],
          },
          refused: ["other_project", "not_found"],
          search: {
            threads: [CHILD, EARLIER].toSorted(),
            earlierAt: Option.some(["user", true]),
            bounded: [1, true],
            inToolResult: [],
            readWhole: true,
          },
        });
      }).pipe(Effect.scoped),
    READER_LIMIT
  );
});
