import { once } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  ConnectProvider,
  ProviderAccount,
  RecordProbe,
} from "@cairn/domain/aggregates/ProviderAccount";
import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { AccountId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import {
  ASK_PARENT_TOOL,
  sendOfDetails,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_SPAWN_TOOL,
} from "@cairn/domain/SubagentTools";
import { ModelSpec, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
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
  pairDevice,
  postJson,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const SEND_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 60;

const NOTE_HEAD = "Cairn note:";

const SETTLED_NOTE = "Cairn note: a subagent settled.";

const QUESTION_NOTE = "Cairn note: a subagent asks a question.";

const SEND_PREFIX = "send ";

const START = "Start the subagent.";

const WHILE_ASKED = "Count the right jar too.";

const TASK = "Count the beans in the left jar.";

const FIRST_ANSWER = "The left jar holds forty beans.";

const MAIN = ModelSpec.make("openai/faux-main");

const SIDE = ModelSpec.make("openai/faux-side");

type Role = "project" | "subagent" | "other";

interface Seen {
  readonly role: Role;
  readonly messages: ReadonlyArray<Message>;
  readonly model: string;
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

const talkOf = (seen: Seen): ReadonlyArray<Message> =>
  seen.messages.filter((message) => message.role !== "system");

const isNote = (message: Message): boolean =>
  message.role === "user" && textOf(message).startsWith(NOTE_HEAD);

const lastOf = (seen: Seen): Option.Option<Message> =>
  Option.fromUndefinedOr(talkOf(seen).at(-1));

const lastAsked = (seen: Seen): Option.Option<Message> =>
  Option.fromUndefinedOr(talkOf(seen).findLast((message) => !isNote(message)));

const lastUserText = (seen: Seen): string =>
  Option.match(lastOf(seen), {
    onNone: () => "",
    onSome: (message) => (message.role === "user" ? textOf(message) : ""),
  });

const answered = (seen: Seen, tool: string): boolean =>
  Option.exists(
    lastAsked(seen),
    (message) => message.role === "toolResult" && message.toolName === tool
  );

const askedText = (seen: Seen): string =>
  Option.match(lastAsked(seen), {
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

interface SendOutcome {
  readonly text: string;
  readonly isError: boolean;
  readonly details: unknown;
}

const sendOutcomeOf = (seen: Seen): Option.Option<SendOutcome> =>
  Option.flatMap(lastAsked(seen), (message) =>
    message.role === "toolResult" && message.toolName === SUBAGENT_SEND_TOOL
      ? Option.some({
          text: textOf(message),
          isError: message.isError,
          details: message.details,
        })
      : Option.none()
  );

const decodeSendArgs = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

const parentScript =
  (childTurn: Script): Script =>
  async (seen) => {
    if (seen.role === "subagent") {
      return await childTurn(seen);
    }

    if (seen.role !== "project") {
      return textTurn("Nothing was scripted for this request.");
    }

    if (answered(seen, SUBAGENT_SPAWN_TOOL)) {
      return textTurn("Started.");
    }

    if (answered(seen, SUBAGENT_SEND_TOOL)) {
      return textTurn("Sent.");
    }

    if (lastUserText(seen).startsWith(QUESTION_NOTE)) {
      return toolTurn([
        [
          SUBAGENT_SEND_TOOL,
          { thread_id: spawnedChild(seen), message: WHILE_ASKED },
        ],
      ]);
    }

    if (Option.exists(lastOf(seen), isNote)) {
      return textTurn("Woken.");
    }

    const asked = askedText(seen);

    if (asked.startsWith(SEND_PREFIX)) {
      return toolTurn([
        [
          SUBAGENT_SEND_TOOL,
          {
            ...Option.getOrElse(
              decodeSendArgs(asked.slice(SEND_PREFIX.length)),
              () => ({})
            ),
            thread_id: spawnedChild(seen),
          },
        ],
      ]);
    }

    return toolTurn([[SUBAGENT_SPAWN_TOOL, { title: "Beans", task: TASK }]]);
  };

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
          (): FauxResponseStep => async (context, options, _state, model) => {
            const seen: Seen = {
              role: roleOf(context.messages),
              messages: [...context.messages],
              model: `${model.provider}/${model.id}`,
              signal: Option.fromUndefinedOr(options?.signal),
            };

            log.push(seen);

            return await script(seen);
          }
        )
      );
    });
  });

interface World {
  readonly brain: Brain;
  readonly token: string;
  readonly parent: ThreadId;
  readonly log: Array<Seen>;
}

const ask = (world: World, text: string) =>
  postJson(
    `${world.brain.server.baseUrl}/api/threads/${world.parent}/messages`,
    { text },
    bearer(world.token)
  ).pipe(
    Effect.flatMap((reply) =>
      reply.status === 202
        ? Effect.void
        : Effect.die(
            new MessageRefused({ threadId: world.parent, status: reply.status })
          )
    )
  );

const sendAsked = (world: World, args: Record<string, unknown>) =>
  ask(world, `${SEND_PREFIX}${JSON.stringify(args)}`);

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

const idle = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (done) => done
  );

const resting = (brain: Brain, threadId: ThreadId) =>
  eventually(`${threadId} to rest`, recordOf(brain, threadId), (record) =>
    Option.exists(
      record,
      (thread) =>
        thread.run.activity !== "working" && thread.run.activity !== "preparing"
    )
  );

const sendOutcomes = (world: World, count: number) =>
  eventually(
    `the parent to read ${String(count)} subagent_send results`,
    Effect.sync(() =>
      world.log.flatMap((seen) =>
        seen.role === "project" ? Option.toArray(sendOutcomeOf(seen)) : []
      )
    ),
    (found) => found.length >= count
  );

const childRequests = (world: World) =>
  world.log.filter((seen) => seen.role === "subagent");

const childAsked = (world: World, text: string) =>
  eventually(
    `the subagent to be asked ${JSON.stringify(text)}`,
    Effect.sync(() =>
      childRequests(world).filter((seen) =>
        talkOf(seen).some(
          (message) => message.role === "user" && textOf(message) === text
        )
      )
    ),
    (found) => found.length > 0
  ).pipe(Effect.map((found) => found[0]));

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

type Entries = Effect.Success<ReturnType<Brain["pi"]["readEntries"]>>;

const settlementsOf = (entries: Entries) =>
  entries.flatMap((entry) =>
    entry.kind === NOTE_ENTRY_KIND
      ? Option.toArray(decodeNote(entry.data)).flatMap((note) =>
          note._tag === "Settlement"
            ? [{ outcome: note.outcome, parentStop: note.parentStop }]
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

const connectFaux = (brain: Brain) =>
  brain.access.run(
    Effect.gen(function* () {
      const accounts = yield* ProviderAccount;
      const account = AccountId.make("acct-e2e-send-options");

      yield* accounts.send(
        new ConnectProvider({
          accountId: account,
          provider: "openai",
          label: Title.make("Faux"),
          authKind: "api",
          source: "vault",
          keyPrefix: Option.none(),
          baseUrl: Option.none(),
        })
      );
      yield* accounts.send(
        new RecordProbe({
          accountId: account,
          health: "ok",
          availableModels: [MAIN, SIDE],
        })
      );
    })
  );

const withChild = Effect.fnUntraced(function* (
  name: string,
  childTurn: Script
) {
  const dir = yield* tempDir(`cairn-e2e-send-${name}-`);
  const root = path.join(dir, "project");

  mkdirSync(root);

  const brain = yield* Effect.acquireRelease(
    bootBrain({
      dataDir: path.join(dir, "brain"),
      fauxProvider: "openai",
      fauxModels: ["faux-main", "faux-side"],
    }),
    (booted) => booted.stop
  );
  const device = yield* pairDevice(brain, "Send options laptop");
  const projectId = ProjectId.make(`p-e2e-send-${name}`);
  const parent = ThreadId.make(`t-e2e-send-${name}`);
  const log: Array<Seen> = [];

  yield* connectFaux(brain);
  yield* withApi(brain, device.token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId,
        title: Title.make("Send options"),
        root,
        isScratch: false,
      });
      yield* api.LaunchProjectThread(
        {
          threadId: parent,
          projectId,
          launch: {
            title: Option.none(),
            model: Option.some(MAIN),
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
  yield* idle(brain, parent);
  yield* drive(brain, log, parentScript(childTurn));

  const world: World = { brain, token: device.token, parent, log };

  yield* ask(world, START);

  const spawned = yield* eventually(
    "the parent to start its subagent",
    Effect.sync(() =>
      log.flatMap((seen) =>
        seen.role === "project" && answered(seen, SUBAGENT_SPAWN_TOOL)
          ? [spawnedChild(seen)]
          : []
      )
    ),
    (found) => found.length > 0
  );

  return { world, child: ThreadId.make(spawned[0] ?? "no-child-seen") };
});

const said = (seen: Seen | undefined, text: string): boolean =>
  JSON.stringify(seen?.messages ?? []).includes(text);

const firstAnswerThenEcho: Script = (seen) =>
  textTurn(
    talkOf(seen).length <= 1 ? FIRST_ANSWER : `Done: ${lastUserText(seen)}`
  );

describe("subagent_send options", () => {
  it.live(
    "refuses to send to a subagent waiting on its question, and names the question's approval id",
    () =>
      Effect.gen(function* () {
        const { world, child } = yield* withChild("question", (seen) =>
          answered(seen, ASK_PARENT_TOOL)
            ? textTurn("Answered.")
            : toolTurn([[ASK_PARENT_TOOL, { question: "Which jar first?" }]])
        );
        const [asked] = yield* sendOutcomes(world, 1);

        yield* idle(world.brain, world.parent);

        const approvalId = Option.getOrElse(
          Option.fromNullishOr(
            world.log
              .flatMap((seen) =>
                seen.role === "project" &&
                lastUserText(seen).startsWith(QUESTION_NOTE)
                  ? [/approval_id "(?<id>[^"]+)"/u.exec(lastUserText(seen))]
                  : []
              )
              .at(0)?.groups?.id
          ),
          () => "no-id"
        );

        yield* sendAsked(world, { message: WHILE_ASKED });

        const [, later] = yield* sendOutcomes(world, 2);

        yield* idle(world.brain, world.parent);

        const childEntries = yield* world.brain.pi.readEntries(child);
        const refusal = (outcome: SendOutcome | undefined) => ({
          isError: outcome?.isError,
          namesId: outcome?.text.includes(`approval_id ${approvalId}`),
          question: outcome?.text.includes("Which jar first?"),
          pointsAtReply: outcome?.text.includes(
            "Answer it with subagent_reply"
          ),
          withUser: outcome?.text.includes("The question has gone to the user"),
        });

        expect({
          whileAsked: refusal(asked),
          later: refusal(later),
          childSawIt: JSON.stringify(childEntries).includes(WHILE_ASKED),
          child: activityOf(yield* recordOf(world.brain, child)),
        }).toStrictEqual({
          whileAsked: {
            isError: true,
            namesId: true,
            question: true,
            pointsAtReply: true,
            withUser: false,
          },
          later: {
            isError: true,
            namesId: true,
            question: true,
            pointsAtReply: false,
            withUser: true,
          },
          childSawIt: false,
          child: Option.some("working"),
        });
      }).pipe(Effect.scoped),
    SEND_LIMIT
  );

  it.live(
    "switches a resting subagent's model before it reads the follow-up",
    () =>
      Effect.gen(function* () {
        const { world, child } = yield* withChild("model", firstAnswerThenEcho);

        yield* resting(world.brain, child);
        yield* eventually(
          "the settlement to wake the parent",
          world.brain.pi.readEntries(world.parent),
          (entries) => repliesOf(entries).includes("Woken.")
        );
        yield* idle(world.brain, world.parent);
        yield* sendAsked(world, {
          message: "Count them again.",
          model: SIDE,
        });

        const [outcome] = yield* sendOutcomes(world, 1);
        const followUp = yield* childAsked(world, "Count them again.");
        const record = yield* resting(world.brain, child);
        const details = Option.flatMap(
          Option.fromUndefinedOr(outcome),
          (found) => sendOfDetails(found.details)
        );

        expect({
          isError: outcome?.isError,
          said: outcome?.text.includes(`on ${SIDE}`),
          details: Option.map(details, (found) => ({
            delivery: found.delivery,
            model: found.model,
            freshContext: found.freshContext,
          })),
          recorded: Option.flatMap(record, (thread) => thread.model),
          first: childRequests(world)[0]?.model,
          followUp: followUp?.model,
        }).toStrictEqual({
          isError: false,
          said: true,
          details: Option.some({
            delivery: "started",
            model: Option.some(SIDE),
            freshContext: false,
          }),
          recorded: Option.some(SIDE),
          first: MAIN,
          followUp: SIDE,
        });
      }).pipe(Effect.scoped),
    SEND_LIMIT
  );

  it.live(
    "restarts a working subagent on the new message, and its stopped settlement does not wake the parent",
    () =>
      Effect.gen(function* () {
        const restartWith = "Stop counting and weigh the jar.";
        const { world, child } = yield* withChild("restart", async (seen) =>
          lastUserText(seen) === restartWith
            ? textTurn("Weighed.")
            : await untilAborted(seen)
        );

        yield* eventually(
          "the subagent to work while its parent rests",
          Effect.all([
            recordOf(world.brain, world.parent),
            recordOf(world.brain, child),
          ]),
          ([parent, working]) =>
            Option.contains(activityOf(parent), "idle") &&
            Option.contains(activityOf(working), "working")
        );
        yield* sendAsked(world, { message: restartWith, mode: "restart" });

        const [outcome] = yield* sendOutcomes(world, 1);

        yield* childAsked(world, restartWith);

        const entries = yield* eventually(
          "both settlements to reach the parent",
          world.brain.pi.readEntries(world.parent),
          (found) => settlementsOf(found).length >= 2
        );

        yield* idle(world.brain, world.parent);

        const final = yield* world.brain.pi.readEntries(world.parent);
        const details = Option.flatMap(
          Option.fromUndefinedOr(outcome),
          (found) => sendOfDetails(found.details)
        );

        expect({
          isError: outcome?.isError,
          delivery: Option.map(details, (found) => found.delivery),
          settlements: settlementsOf(entries),
          replies: repliesOf(final).filter((reply) => reply !== "Started."),
          wokenBySettlement: world.log.filter(
            (seen) =>
              seen.role === "project" &&
              lastUserText(seen).startsWith(SETTLED_NOTE) &&
              !answered(seen, SUBAGENT_SEND_TOOL)
          ).length,
          child: activityOf(yield* resting(world.brain, child)),
        }).toStrictEqual({
          isError: false,
          delivery: Option.some("restarted"),
          settlements: [
            {
              outcome: "stopped",
              parentStop: Option.some({ reason: Option.some("restart") }),
            },
            { outcome: "completed", parentStop: Option.none() },
          ],
          replies: ["Sent.", "Woken."],
          wokenBySettlement: 1,
          child: Option.some("idle"),
        });
      }).pipe(Effect.scoped),
    SEND_LIMIT
  );

  it.live(
    "starts a fresh-context follow-up without the subagent's earlier conversation",
    () =>
      Effect.gen(function* () {
        const fresh = "Count the beans in the right jar.";
        const { world, child } = yield* withChild("fresh", firstAnswerThenEcho);

        yield* resting(world.brain, child);
        yield* eventually(
          "the settlement to wake the parent",
          world.brain.pi.readEntries(world.parent),
          (entries) => repliesOf(entries).includes("Woken.")
        );
        yield* idle(world.brain, world.parent);
        yield* sendAsked(world, { message: fresh, fresh_context: true });

        const [outcome] = yield* sendOutcomes(world, 1);
        const followUp = yield* childAsked(world, fresh);
        const [earlier] = childRequests(world);

        expect({
          isError: outcome?.isError,
          said: outcome?.text.includes("without its earlier conversation"),
          earlierHadTask: said(earlier, TASK),
          followUpHadTask: said(followUp, TASK),
          followUpHadAnswer: said(followUp, FIRST_ANSWER),
          followUpRole: followUp?.role,
          followUpTalk: Option.fromUndefinedOr(followUp).pipe(
            Option.map((seen) => talkOf(seen).map(textOf))
          ),
        }).toStrictEqual({
          isError: false,
          said: true,
          earlierHadTask: true,
          followUpHadTask: false,
          followUpHadAnswer: false,
          followUpRole: "subagent",
          followUpTalk: Option.some([fresh]),
        });
      }).pipe(Effect.scoped),
    SEND_LIMIT
  );
});
