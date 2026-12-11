import { mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import {
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
import { durable } from "@cairn/harness/pi/Durable";
import { NOTE_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import { InboxDoc } from "@earendil-works/pi-durable";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import {
  bearer,
  bootBrain,
  eventually,
  FAUX_MODEL,
  pairDevice,
  postJson,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const SIBLING_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 40;

const SETTLED_NOTE = "Cairn note: a subagent settled.";

const WOKEN = "Woken by settlements.";

const STARTED = "Started.";

const READ = "Read its report.";

const REPORT = "The parser is fine.";

const NO_REPORT = "It has no report or final message yet.";

type Role = "project" | "subagent" | "other";

interface Seen {
  readonly role: Role;
  readonly messages: ReadonlyArray<Message>;
}

type Script = (seen: Seen) => AssistantMessage | Promise<AssistantMessage>;

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

const roleOf = (messages: ReadonlyArray<Message>): Role =>
  Option.match(
    Option.fromNullishOr(
      getCurrentSystemMessage(messages)?.sections?.[ROLE_SECTION]
    ),
    {
      onNone: (): Role => "other",
      onSome: (section): Role => {
        if (section.includes("You are the project thread for ")) {
          return "project";
        }

        return section.includes("You are a subagent in Cairn")
          ? "subagent"
          : "other";
      },
    }
  );

const textOf = (message: Message): string => {
  if (message.role === "system") {
    return "";
  }

  if (Predicate.isString(message.content)) {
    return message.content;
  }

  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
};

const sinceLastAnswer = (seen: Seen): ReadonlyArray<Message> =>
  seen.messages.slice(
    seen.messages.findLastIndex((message) => message.role === "assistant") + 1
  );

const answersTool = (seen: Seen, tool: string): boolean =>
  sinceLastAnswer(seen).some(
    (message) => message.role === "toolResult" && message.toolName === tool
  );

const lastUserText = (seen: Seen): string =>
  Option.match(
    Option.fromUndefinedOr(
      seen.messages.findLast((message) => message.role !== "system")
    ),
    {
      onNone: () => "",
      onSome: (message) => (message.role === "user" ? textOf(message) : ""),
    }
  );

const spawnedChildren = (seen: Seen): ReadonlyArray<string> =>
  seen.messages.flatMap((message) =>
    message.role === "toolResult" &&
    message.toolName === SUBAGENT_SPAWN_TOOL &&
    Predicate.isObject(message.details) &&
    "childThreadId" in message.details &&
    Predicate.isString(message.details.childThreadId)
      ? [message.details.childThreadId]
      : []
  );

const drive = (brain: Brain, log: Array<Seen>, script: Script) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses(
        Array.from(
          { length: SCRIPT_STEPS },
          (): FauxResponseStep => async (context) => {
            const seen: Seen = {
              role: roleOf(context.messages),
              messages: [...context.messages],
            };

            log.push(seen);

            return await script(seen);
          }
        )
      );
    });
  });

const launchProject = (
  brain: Brain,
  token: string,
  projectId: ProjectId,
  threadId: ThreadId,
  root: string
) =>
  withApi(brain, token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId,
        title: Title.make("Sibling settlements"),
        root,
        isScratch: false,
      });
      yield* api.LaunchProjectThread(
        {
          threadId,
          projectId,
          launch: {
            title: Option.none(),
            model: Option.some(FAUX_MODEL),
            workspace: {
              _tag: "ProjectCheckout",
              branch: Option.none(),
              path: Option.none(),
            },
            modeCeiling: "full-access",
            permissions: { mode: "full-access", allow: [] },
            budget: NO_LIMIT_BUDGET,
          },
        },
        { consistency: "strong" }
      );
    })
  );

const ask = (brain: Brain, token: string, threadId: ThreadId, text: string) =>
  postJson(
    `${brain.server.baseUrl}/api/threads/${threadId}/messages`,
    { text },
    bearer(token)
  ).pipe(
    Effect.flatMap((reply) =>
      reply.status === 202
        ? Effect.void
        : Effect.die(new MessageRefused({ threadId, status: reply.status }))
    )
  );

const idle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (done) => done
  );

const queuedCount = (brain: Brain, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* brain.pi.conversationOf(threadId);
    const inbox = yield* durable(
      "inbox",
      async (context) =>
        await brain.pi.harness.snapshot(InboxDoc, conversationId, context)
    );

    return inbox?.items.length ?? 0;
  });

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

type Entries = Effect.Success<ReturnType<Brain["pi"]["readEntries"]>>;

const settlementNotesOf = (entries: Entries) =>
  entries.flatMap((entry) =>
    entry.kind === NOTE_ENTRY_KIND
      ? Option.toArray(decodeNote(entry.data)).flatMap((note) =>
          note._tag === "Settlement"
            ? [
                {
                  childThreadId: note.childThreadId,
                  text: (entry.model ?? []).map(textOf).join("\n"),
                },
              ]
            : []
        )
      : []
  );

const repliesOf = (entries: Entries): ReadonlyArray<string> =>
  entries.flatMap((entry) =>
    (entry.model ?? []).flatMap((message) =>
      message.role === "assistant" && textOf(message) !== ""
        ? [textOf(message)]
        : []
    )
  );

const bootWithProject = Effect.fnUntraced(function* (
  prefix: string,
  projectId: ProjectId,
  threadId: ThreadId
) {
  const dir = yield* tempDir(prefix);
  const root = path.join(dir, "project");

  mkdirSync(root);

  const brain = yield* Effect.acquireRelease(
    bootBrain({ dataDir: path.join(dir, "brain") }),
    (booted) => booted.stop
  );
  const device = yield* pairDevice(brain, "Siblings laptop");

  yield* launchProject(brain, device.token, projectId, threadId, root);
  yield* idle(brain, threadId);

  return { brain, token: device.token };
});

const readEarly = Effect.fnUntraced(function* (name: string, report: string) {
  const threadId = ThreadId.make(`t-e2e-${name}`);
  const { brain, token } = yield* bootWithProject(
    `cairn-e2e-${name}-`,
    ProjectId.make(`p-e2e-${name}`),
    threadId
  );
  const log: Array<Seen> = [];
  const childGo = Promise.withResolvers<undefined>();
  const parentGo = Promise.withResolvers<undefined>();

  yield* drive(brain, log, async (seen) => {
    if (seen.role === "subagent") {
      await childGo.promise;

      return textTurn(report);
    }

    if (seen.role !== "project") {
      return textTurn("Nothing was scripted for this request.");
    }

    if (answersTool(seen, SUBAGENT_STATUS_TOOL)) {
      return textTurn(READ);
    }

    if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
      childGo.resolve(undefined);
      await parentGo.promise;

      return toolTurn([
        [
          SUBAGENT_STATUS_TOOL,
          { thread_id: spawnedChildren(seen).at(-1) ?? "none" },
        ],
      ]);
    }

    if (lastUserText(seen).startsWith(SETTLED_NOTE)) {
      return textTurn(WOKEN);
    }

    return toolTurn([
      [
        SUBAGENT_SPAWN_TOOL,
        { title: "Read the parser", task: "Read the parser." },
      ],
    ]);
  });

  yield* ask(brain, token, threadId, "Start one subagent.");
  yield* eventually(
    "the settlement to wait behind the parent's turn",
    queuedCount(brain, threadId),
    (count) => count === 1
  );

  parentGo.resolve(undefined);

  yield* eventually(
    "the parent to finish its turn",
    brain.pi.readEntries(threadId),
    (entries) => repliesOf(entries).includes(READ)
  );
  yield* idle(brain, threadId);

  const entries = yield* brain.pi.readEntries(threadId);
  const statusResult = log
    .filter((seen) => answersTool(seen, SUBAGENT_STATUS_TOOL))
    .flatMap((seen) =>
      seen.messages.flatMap((message) =>
        message.role === "toolResult" &&
        message.toolName === SUBAGENT_STATUS_TOOL
          ? [textOf(message)]
          : []
      )
    )
    .at(0);
  const notes = settlementNotesOf(entries);

  return {
    statusText: [REPORT, NO_REPORT].find((text) =>
      (statusResult ?? "").includes(text)
    ),
    notes: notes.length,
    noteSaysRead: notes.every((note) =>
      note.text.includes("read this result with subagent_status")
    ),
    replies: repliesOf(entries),
    queued: yield* queuedCount(brain, threadId),
  };
});

describe("sibling settlements", () => {
  it.live(
    "three children that finish together while their parent works lead to one parent run that reads all three",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("t-e2e-siblings");
        const { brain, token } = yield* bootWithProject(
          "cairn-e2e-siblings-",
          ProjectId.make("p-e2e-siblings"),
          threadId
        );
        const log: Array<Seen> = [];
        const childrenGo = Promise.withResolvers<undefined>();
        const parentGo = Promise.withResolvers<undefined>();
        const children = new Set<string>();

        yield* drive(brain, log, async (seen) => {
          if (seen.role === "subagent") {
            await childrenGo.promise;

            return textTurn(REPORT);
          }

          if (seen.role !== "project") {
            return textTurn("Nothing was scripted for this request.");
          }

          if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
            for (const child of spawnedChildren(seen)) {
              children.add(child);
            }
            childrenGo.resolve(undefined);
            await parentGo.promise;

            return textTurn(STARTED);
          }

          if (lastUserText(seen).startsWith(SETTLED_NOTE)) {
            return textTurn(WOKEN);
          }

          return toolTurn(
            ["parser", "lexer", "printer"].map((part) => [
              SUBAGENT_SPAWN_TOOL,
              { title: `Read the ${part}`, task: `Read the ${part}.` },
            ])
          );
        });

        yield* ask(brain, token, threadId, "Start three subagents.");
        yield* eventually(
          "all three settlements to wait behind the parent's turn",
          queuedCount(brain, threadId),
          (count) => count === 3
        );

        parentGo.resolve(undefined);

        yield* eventually(
          "the parent to read its children's settlements",
          brain.pi.readEntries(threadId),
          (entries) => repliesOf(entries).includes(WOKEN)
        );
        yield* idle(brain, threadId);

        const entries = yield* brain.pi.readEntries(threadId);
        const woken = log.filter(
          (seen) =>
            seen.role === "project" &&
            lastUserText(seen).startsWith(SETTLED_NOTE)
        );
        const notesSeen = woken.map(
          (seen) =>
            sinceLastAnswer(seen).filter(
              (message) =>
                message.role === "user" &&
                textOf(message).startsWith(SETTLED_NOTE)
            ).length
        );

        expect({
          children: children.size,
          notes: new Set(
            settlementNotesOf(entries).map((note) => note.childThreadId)
          ),
          replies: repliesOf(entries),
          notesSeen,
        }).toStrictEqual({
          children: 3,
          notes: children,
          replies: [STARTED, WOKEN],
          notesSeen: [3],
        });
      }).pipe(Effect.scoped),
    SIBLING_LIMIT
  );

  it.live(
    "a parent that reads a settled child's report before its note arrives is not woken for it",
    () =>
      Effect.gen(function* () {
        const outcome = yield* readEarly("read-early", REPORT);

        expect(outcome).toStrictEqual({
          statusText: REPORT,
          notes: 1,
          noteSaysRead: true,
          replies: [READ],
          queued: 0,
        });
      }).pipe(Effect.scoped),
    SIBLING_LIMIT
  );

  it.live(
    "a parent that finds no report in a settled child's status is still woken by its note",
    () =>
      Effect.gen(function* () {
        const outcome = yield* readEarly("no-report", "");

        expect(outcome).toStrictEqual({
          statusText: NO_REPORT,
          notes: 1,
          noteSaysRead: false,
          replies: [READ, WOKEN],
          queued: 0,
        });
      }).pipe(Effect.scoped),
    SIBLING_LIMIT
  );
});
