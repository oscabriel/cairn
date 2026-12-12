import { mkdirSync } from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import {
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STATUS_TOOL,
  SUBMIT_RESULT_TOOL,
} from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
import {
  NUDGE_TEXT,
  RESULT_MISSING_TEXT,
} from "@cairn/harness/tools/TypedResult";
import { NOTE_ENTRY_KIND } from "@cairn/harness/transcript/TranscriptProjection";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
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

const TYPED_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 40;

const SETTLED_NOTE = "Cairn note: a subagent settled.";

const STARTED = "Started.";

const WOKEN = "Woken by the settlement.";

const READ = "Read its status.";

const COUNT_SCHEMA = {
  type: "object",
  properties: {
    count: { type: "integer" },
    files: { type: "array", items: { type: "string" } },
  },
  required: ["count", "files"],
};

const COUNTED = { count: 2, files: ["README", "src/main.ts"] };

type Role = "project" | "subagent" | "other";

interface Seen {
  readonly role: Role;
  readonly messages: ReadonlyArray<Message>;
}

type Script = (seen: Seen) => AssistantMessage;

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

const roleOf = (messages: ReadonlyArray<Message>): Role => {
  const section =
    getCurrentSystemMessage(messages)?.sections?.[ROLE_SECTION] ?? "";

  if (section.includes("You are the project thread for ")) {
    return "project";
  }

  return section.includes("You are a subagent in Cairn") ? "subagent" : "other";
};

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

const spawnedChild = (seen: Seen): string =>
  seen.messages
    .flatMap((message) =>
      message.role === "toolResult" &&
      message.toolName === SUBAGENT_SPAWN_TOOL &&
      Predicate.isObject(message.details) &&
      "childThreadId" in message.details &&
      Predicate.isString(message.details.childThreadId)
        ? [message.details.childThreadId]
        : []
    )
    .at(-1) ?? "none";

const toolTexts = (log: ReadonlyArray<Seen>, tool: string) =>
  log.flatMap((seen) =>
    sinceLastAnswer(seen).flatMap((message) =>
      message.role === "toolResult" && message.toolName === tool
        ? [textOf(message)]
        : []
    )
  );

const drive = (brain: Brain, log: Array<Seen>, script: Script) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses(
        Array.from(
          { length: SCRIPT_STEPS },
          (): FauxResponseStep => (context) => {
            const seen: Seen = {
              role: roleOf(context.messages),
              messages: [...context.messages],
            };

            log.push(seen);

            return script(seen);
          }
        )
      );
    });
  });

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

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

type Entries = Effect.Success<ReturnType<Brain["pi"]["readEntries"]>>;

const settlementsOf = (entries: Entries) =>
  entries.flatMap((entry) =>
    entry.kind === NOTE_ENTRY_KIND
      ? Option.toArray(decodeNote(entry.data)).flatMap((note) =>
          note._tag === "Settlement"
            ? [
                {
                  childThreadId: note.childThreadId,
                  result: note.result,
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

const nudgesOf = (entries: Entries): number =>
  entries.filter((entry) =>
    (entry.model ?? []).some(
      (message) =>
        message.role === "user" && textOf(message).trim() === NUDGE_TEXT
    )
  ).length;

const bootWithProject = Effect.fnUntraced(function* (name: string) {
  const dir = yield* tempDir(`cairn-e2e-${name}-`);
  const root = path.join(dir, "project");
  const projectId = ProjectId.make(`p-e2e-${name}`);
  const threadId = ThreadId.make(`t-e2e-${name}`);

  mkdirSync(root);

  const brain = yield* Effect.acquireRelease(
    bootBrain({ dataDir: path.join(dir, "brain") }),
    (booted) => booted.stop
  );
  const device = yield* pairDevice(brain, "Typed result laptop");

  yield* withApi(brain, device.token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId,
        title: Title.make("Typed results"),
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
  yield* idle(brain, threadId);

  return { brain, token: device.token, threadId };
});

interface Delegation {
  readonly name: string;
  readonly schema: boolean;
  readonly child: (seen: Seen) => AssistantMessage;
  readonly readStatus: boolean;
}

const delegate = Effect.fnUntraced(function* (delegation: Delegation) {
  const { brain, token, threadId } = yield* bootWithProject(delegation.name);
  const log: Array<Seen> = [];

  yield* drive(brain, log, (seen) => {
    if (seen.role === "subagent") {
      return delegation.child(seen);
    }

    if (seen.role !== "project") {
      return textTurn("Nothing was scripted for this request.");
    }

    if (answersTool(seen, SUBAGENT_STATUS_TOOL)) {
      return textTurn(READ);
    }

    if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
      return textTurn(STARTED);
    }

    if (lastUserText(seen).startsWith(SETTLED_NOTE)) {
      return delegation.readStatus
        ? toolTurn([[SUBAGENT_STATUS_TOOL, { thread_id: spawnedChild(seen) }]])
        : textTurn(WOKEN);
    }

    return toolTurn([
      [
        SUBAGENT_SPAWN_TOOL,
        {
          title: "Count the files",
          task: "Count the project's files and list them.",
          ...(delegation.schema ? { output_schema: COUNT_SCHEMA } : {}),
        },
      ],
    ]);
  });

  yield* ask(brain, token, threadId, "Count the files with a subagent.");
  yield* eventually(
    "the parent to read the settlement",
    brain.pi.readEntries(threadId),
    (entries) =>
      repliesOf(entries).includes(delegation.readStatus ? READ : WOKEN)
  );
  yield* idle(brain, threadId);

  const entries = yield* brain.pi.readEntries(threadId);
  const settlements = settlementsOf(entries);
  const childId = ThreadId.make(
    settlements.at(0)?.childThreadId ?? "subagent-none"
  );

  yield* idle(brain, childId);

  return {
    settlements,
    replies: repliesOf(entries),
    status: toolTexts(log, SUBAGENT_STATUS_TOOL),
    childNudges: nudgesOf(yield* brain.pi.readEntries(childId)),
  };
});

const submitCounted = toolTurn([
  [SUBMIT_RESULT_TOOL, { result: COUNTED, divergence: "None" }],
]);

describe("typed result settlements", () => {
  it.live(
    "carry the accepted JSON in the settlement note and in subagent_status",
    () =>
      Effect.gen(function* () {
        const outcome = yield* delegate({
          name: "typed-result",
          schema: true,
          child: () => submitCounted,
          readStatus: true,
        });
        const [settlement] = outcome.settlements;

        expect({
          settlements: outcome.settlements.length,
          result: settlement?.result,
          noteShowsJson: settlement?.text.includes('"src/main.ts"'),
          noteHeading: settlement?.text.includes("Its typed result, as JSON:"),
          statusShowsJson: outcome.status.some(
            (text) =>
              text.includes("Its typed result, as JSON:") &&
              text.includes('"README"')
          ),
          childNudges: outcome.childNudges,
          replies: outcome.replies,
        }).toStrictEqual({
          settlements: 1,
          result: Option.some({ value: COUNTED, divergence: "None" }),
          noteShowsJson: true,
          noteHeading: true,
          statusShowsJson: true,
          childNudges: 0,
          replies: [STARTED, READ],
        });
      }).pipe(Effect.scoped),
    TYPED_LIMIT
  );

  it.live(
    "a child asked for no typed result settles as before",
    () =>
      Effect.gen(function* () {
        const outcome = yield* delegate({
          name: "untyped-result",
          schema: false,
          child: () => textTurn("Two files: README and src/main.ts."),
          readStatus: false,
        });
        const [settlement] = outcome.settlements;

        expect({
          settlements: outcome.settlements.length,
          result: settlement?.result,
          typedLine: settlement?.text.includes("typed result"),
          lastMessage: settlement?.text.includes(
            "Two files: README and src/main.ts."
          ),
          childNudges: outcome.childNudges,
          replies: outcome.replies,
        }).toStrictEqual({
          settlements: 1,
          result: Option.none(),
          typedLine: false,
          lastMessage: true,
          childNudges: 0,
          replies: [STARTED, WOKEN],
        });
      }).pipe(Effect.scoped),
    TYPED_LIMIT
  );

  it.live(
    "a child nudged for its result settles once, with the result its follow-up gave",
    () =>
      Effect.gen(function* () {
        const outcome = yield* delegate({
          name: "nudged-result",
          schema: true,
          child: (seen) =>
            lastUserText(seen).trim() === NUDGE_TEXT
              ? submitCounted
              : textTurn("There are two files."),
          readStatus: false,
        });

        expect({
          settlements: outcome.settlements.map((found) => found.result),
          childNudges: outcome.childNudges,
          replies: outcome.replies,
        }).toStrictEqual({
          settlements: [Option.some({ value: COUNTED, divergence: "None" })],
          childNudges: 1,
          replies: [STARTED, WOKEN],
        });
      }).pipe(Effect.scoped),
    TYPED_LIMIT
  );

  it.live(
    "a child that ignores its nudge settles with a line saying the result is missing",
    () =>
      Effect.gen(function* () {
        const outcome = yield* delegate({
          name: "missing-result",
          schema: true,
          child: () => textTurn("There are two files."),
          readStatus: true,
        });
        const [settlement] = outcome.settlements;

        expect({
          settlements: outcome.settlements.length,
          result: settlement?.result,
          noteSaysMissing: settlement?.text.includes(RESULT_MISSING_TEXT),
          statusSaysMissing: outcome.status.some((text) =>
            text.includes(RESULT_MISSING_TEXT)
          ),
          childNudges: outcome.childNudges,
        }).toStrictEqual({
          settlements: 1,
          result: Option.none(),
          noteSaysMissing: true,
          statusSaysMissing: true,
          childNudges: 1,
        });
      }).pipe(Effect.scoped),
    TYPED_LIMIT
  );
});
