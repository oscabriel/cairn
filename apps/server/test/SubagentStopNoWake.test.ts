import { once } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import {
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STOP_TOOL,
} from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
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

const STOP_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 40;

const SETTLED_NOTE = "Cairn note: a subagent settled.";

const STOP_REASON = "The user wants the parser left alone";

const START = "Start a long subagent.";

const STOP = "Stop the subagent.";

const WOKEN = "Woken by the settlement.";

const ids = {
  projectId: ProjectId.make("p-e2e-stop-no-wake"),
  threadId: ThreadId.make("t-e2e-stop-no-wake"),
};

type Role = "project" | "subagent" | "other";

interface Seen {
  readonly role: Role;
  readonly messages: ReadonlyArray<Message>;
  readonly signal: Option.Option<AbortSignal>;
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

const lastOf = (seen: Seen): Option.Option<Message> =>
  Option.fromUndefinedOr(
    seen.messages.findLast((message) => message.role !== "system")
  );

const answersTool = (seen: Seen, tool: string): boolean =>
  Option.exists(
    lastOf(seen),
    (message) => message.role === "toolResult" && message.toolName === tool
  );

const lastUserText = (seen: Seen): string =>
  Option.match(lastOf(seen), {
    onNone: () => "",
    onSome: (message) => (message.role === "user" ? textOf(message) : ""),
  });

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
    .at(-1) ?? "no-child-seen";

const untilAborted = async (seen: Seen): Promise<AssistantMessage> => {
  if (Option.isSome(seen.signal) && !seen.signal.value.aborted) {
    await once(seen.signal.value, "abort");
  }

  return textTurn("Aborted.");
};

const drive = (brain: Brain, log: Array<Seen>, script: Script) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses(
        Array.from(
          { length: SCRIPT_STEPS },
          (): FauxResponseStep => async (context, options) => {
            const seen: Seen = {
              role: roleOf(context.messages),
              messages: [...context.messages],
              signal: Option.fromUndefinedOr(options?.signal),
            };

            log.push(seen);

            return await script(seen);
          }
        )
      );
    });
  });

const ask = (brain: Brain, token: string, text: string) =>
  postJson(
    `${brain.server.baseUrl}/api/threads/${ids.threadId}/messages`,
    { text },
    bearer(token)
  ).pipe(
    Effect.flatMap((reply) =>
      reply.status === 202
        ? Effect.void
        : Effect.die(
            new MessageRefused({ threadId: ids.threadId, status: reply.status })
          )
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

const activityOf = (record: Option.Option<ThreadRecord>) =>
  Option.map(record, (thread) => thread.run.activity);

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

type Entries = Effect.Success<ReturnType<Brain["pi"]["readEntries"]>>;

const settlementNotesOf = (entries: Entries) =>
  entries.flatMap((entry) =>
    entry.kind === NOTE_ENTRY_KIND
      ? Option.toArray(decodeNote(entry.data)).flatMap((note) =>
          note._tag === "Settlement"
            ? [
                {
                  outcome: note.outcome,
                  parentStop: note.parentStop,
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

describe("a parent's subagent_stop", () => {
  it.live(
    "settles the stopped child into an idle parent as a note with the reason, and starts no run there",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-stop-no-wake-");
        const root = path.join(dir, "project");

        mkdirSync(root);

        const brain = yield* Effect.acquireRelease(
          bootBrain({ dataDir: path.join(dir, "brain") }),
          (booted) => booted.stop
        );
        const device = yield* pairDevice(brain, "Stop laptop");
        const log: Array<Seen> = [];
        const childWorking = Promise.withResolvers<undefined>();
        const spawned = Promise.withResolvers<string>();

        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.AddProject({
              projectId: ids.projectId,
              title: Title.make("Stop without a wake"),
              root,
              isScratch: false,
            });
            yield* api.LaunchProjectThread(
              {
                threadId: ids.threadId,
                projectId: ids.projectId,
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
        yield* idle(brain, ids.threadId);
        yield* drive(brain, log, async (seen) => {
          if (seen.role === "subagent") {
            childWorking.resolve(undefined);

            return await untilAborted(seen);
          }

          if (seen.role !== "project") {
            return textTurn("Nothing was scripted for this request.");
          }

          if (lastUserText(seen).startsWith(SETTLED_NOTE)) {
            return textTurn(WOKEN);
          }

          if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
            spawned.resolve(spawnedChild(seen));

            return textTurn("Started.");
          }

          if (answersTool(seen, SUBAGENT_STOP_TOOL)) {
            return textTurn("Stopping.");
          }

          return lastUserText(seen).includes(STOP)
            ? toolTurn([
                [
                  SUBAGENT_STOP_TOOL,
                  { thread_id: spawnedChild(seen), reason: STOP_REASON },
                ],
              ])
            : toolTurn([
                [
                  SUBAGENT_SPAWN_TOOL,
                  { title: "Long", task: "Work until stopped." },
                ],
              ]);
        });

        yield* ask(brain, device.token, START);

        const child = ThreadId.make(
          yield* Effect.promise(async () => {
            await childWorking.promise;

            return await spawned.promise;
          })
        );

        yield* idle(brain, ids.threadId);

        yield* eventually(
          "the parent to rest while its child works",
          Effect.all([recordOf(brain, ids.threadId), recordOf(brain, child)]),
          ([parent, working]) =>
            Option.contains(activityOf(parent), "idle") &&
            Option.contains(activityOf(working), "working")
        );
        yield* ask(brain, device.token, STOP);

        const entries = yield* eventually(
          "the stopped child's settlement to reach the parent",
          brain.pi.readEntries(ids.threadId),
          (found) => settlementNotesOf(found).length > 0
        );

        yield* idle(brain, ids.threadId);

        const settled = yield* eventually(
          "the child to settle as stopped",
          recordOf(brain, child),
          (record) => Option.contains(activityOf(record), "stopped")
        );
        const parent = yield* eventually(
          "the parent to rest",
          recordOf(brain, ids.threadId),
          (record) => Option.contains(activityOf(record), "idle")
        );
        const final = yield* brain.pi.readEntries(ids.threadId);
        const [note] = settlementNotesOf(entries);

        expect({
          settlements: settlementNotesOf(final).map((found) => ({
            outcome: found.outcome,
            parentStop: found.parentStop,
          })),
          noteSaysWhy: note?.text.includes(`Reason: ${STOP_REASON}`),
          wokenRuns: log.filter(
            (seen) =>
              seen.role === "project" &&
              lastUserText(seen).startsWith(SETTLED_NOTE)
          ).length,
          replies: repliesOf(final),
          parent: activityOf(parent),
          child: activityOf(settled),
          childStop: Option.flatMap(settled, (thread) => thread.stop),
        }).toStrictEqual({
          settlements: [
            {
              outcome: "stopped",
              parentStop: Option.some({ reason: Option.some(STOP_REASON) }),
            },
          ],
          noteSaysWhy: true,
          wokenRuns: 0,
          replies: ["Started.", "Stopping."],
          parent: Option.some("idle"),
          child: Option.some("stopped"),
          childStop: Option.some({
            requestedBy: ids.threadId,
            reason: Option.some(STOP_REASON),
          }),
        });
      }).pipe(Effect.scoped),
    STOP_LIMIT
  );
});
