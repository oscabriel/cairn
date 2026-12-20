import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { unsendableFindings } from "@cairn/bridge/ClaudeGuards";
import {
  ALWAYS_LOAD_META,
  listTools,
  toolDeclaration,
} from "@cairn/bridge/ClaudeMcp";
import { toBridgeContext } from "@cairn/bridge/ClaudeTranscript";
import { Approval } from "@cairn/domain/aggregates/Approval";
import { Capacity } from "@cairn/domain/aggregates/Capacity";
import {
  ConnectProvider,
  ProviderAccount,
  RecordProbe,
} from "@cairn/domain/aggregates/ProviderAccount";
import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import {
  AccountId,
  ApprovalId,
  BRAIN_KEY,
  ProjectId,
  ThreadId,
} from "@cairn/domain/Ids";
import { HarnessNote } from "@cairn/domain/Ports";
import {
  ASK_PARENT_TOOL,
  MODELS_TOOL,
  REPORT_TOOL,
  SUBAGENT_REPLY_TOOL,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STOP_TOOL,
  SUBAGENT_TOOLS,
} from "@cairn/domain/SubagentTools";
import { ModelSpec, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { PermissionMode, Workspace } from "@cairn/domain/Types";
import { ThreadDetailView } from "@cairn/domain/views/ThreadDetailView";
import {
  READ_ONLY_SECTION,
  ROLE_SECTION,
} from "@cairn/harness/context/RolePrompt";
import { durable } from "@cairn/harness/pi/Durable";
import { ThreadDoc } from "@cairn/harness/pi/ThreadDoc";
import { READ_FILE, WRITE_FILE } from "@cairn/harness/tools/CodingTools";
import {
  BRAIN_INPUT_ENTRY_KIND,
  NOTE_ENTRY_KIND,
  USER_ENTRY_KIND,
} from "@cairn/harness/transcript/TranscriptProjection";
import {
  getCurrentSystemMessage,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import { AgentDoc } from "@earendil-works/pi-durable";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import { SCRATCH_PROJECT_ID } from "../src/model/BootSeed.ts";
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
import type { Brain, BrainOptions } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const DELEGATION_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 400;

const SETTLED_NOTE = "Cairn note: a subagent settled.";

const QUESTION_NOTE = "Cairn note: a subagent asks a question.";

const UNSCRIPTED = "Nothing was scripted for this request.";

const CODEMODE_TOOL = "codemode";

const DELEGATING_NAMES = [
  "ask_user",
  "delete_scheduled_task",
  "goal_check",
  "list_scheduled_tasks",
  "models",
  "propose_goal",
  "propose_plan",
  "run_scheduled_task_now",
  "schedule_task",
  "subagent_locations",
  "subagent_queue",
  "subagent_reply",
  "subagent_send",
  "subagent_spawn",
  "subagent_status",
  "subagent_stop",
  "update_scheduled_task",
  "workflow_plan",
  "workflow_status",
];

const SCRATCH_NAMES = [
  "ask_user",
  "models",
  "propose_plan",
  "subagent_locations",
  "subagent_queue",
  "subagent_reply",
  "subagent_send",
  "subagent_spawn",
  "subagent_status",
  "subagent_stop",
  "workflow_plan",
  "workflow_status",
];

const DELEGATED_NAMES = ["ask_parent", "report", "submit_result"];

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

type SeenRole = "project" | "subagent" | "scratch" | "none" | "other";

const ROLE_OPENINGS: ReadonlyArray<readonly [SeenRole, string]> = [
  ["project", "You are the project thread for "],
  ["subagent", "You are a subagent in Cairn"],
  ["scratch", "You are a scratch thread in Cairn"],
];

interface Seen {
  readonly role: SeenRole;
  readonly section: Option.Option<string>;
  readonly readOnly: boolean;
  readonly tools: ReadonlyArray<string>;
  readonly messages: ReadonlyArray<Message>;
  readonly model: string;
  readonly signal: Option.Option<AbortSignal>;
}

type Script = (seen: Seen) => AssistantMessage | Promise<AssistantMessage>;

const roleOf = (section: Option.Option<string>): SeenRole =>
  Option.match(section, {
    onNone: (): SeenRole => "none",
    onSome: (text) =>
      ROLE_OPENINGS.find(([, opening]) => text.includes(opening))?.[0] ??
      "other",
  });

const seenOf = (
  messages: ReadonlyArray<Message>,
  model: string,
  signal: Option.Option<AbortSignal>
): Seen => {
  const system = Option.fromUndefinedOr(getCurrentSystemMessage(messages));
  const section = Option.flatMap(system, (found) =>
    Option.fromNullishOr(found.sections?.[ROLE_SECTION])
  );

  return {
    role: roleOf(section),
    section,
    readOnly: Option.exists(
      system,
      (found) => found.sections?.[READ_ONLY_SECTION] !== undefined
    ),
    tools: getCurrentTools(messages).map((tool) => tool.name),
    messages: [...messages],
    model,
    signal,
  };
};

const answerHere: Script = () => textTurn("Here.");

const untilAborted = async (seen: Seen): Promise<AssistantMessage> => {
  if (Option.isSome(seen.signal) && !seen.signal.value.aborted) {
    await once(seen.signal.value, "abort");
  }

  return textTurn("Aborted.");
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

const talkOf = (seen: Seen): ReadonlyArray<Message> =>
  seen.messages.filter((message) => message.role !== "system");

const lastOf = (seen: Seen): Option.Option<Message> =>
  Option.fromUndefinedOr(talkOf(seen).at(-1));

const answersTool = (seen: Seen, tool: string): boolean =>
  Option.exists(
    lastOf(seen),
    (message) => message.role === "toolResult" && message.toolName === tool
  );

const lastUserText = (seen: Seen): Option.Option<string> =>
  Option.flatMap(lastOf(seen), (message) =>
    message.role === "user" ? Option.some(textOf(message)) : Option.none()
  );

const wokenBy = (seen: Seen, head: string): boolean =>
  Option.exists(lastUserText(seen), (text) => text.startsWith(head));

const notesIn = (seen: Seen, head: string): number =>
  talkOf(seen).filter(
    (message) => message.role === "user" && textOf(message).startsWith(head)
  ).length;

interface ToolOutcome {
  readonly text: string;
  readonly isError: boolean;
  readonly details: unknown;
}

const refusalOf = (outcome: ToolOutcome | undefined) => ({
  isError: outcome?.isError,
  text: outcome?.text,
});

const resultsOf = (seen: Seen, tool: string): ReadonlyArray<ToolOutcome> =>
  talkOf(seen).flatMap((message) =>
    message.role === "toolResult" && message.toolName === tool
      ? [
          {
            text: textOf(message),
            isError: message.isError,
            details: message.details,
          },
        ]
      : []
  );

const childIdIn = (seen: Seen): Option.Option<ThreadId> =>
  Option.flatMap(
    Option.fromUndefinedOr(resultsOf(seen, SUBAGENT_SPAWN_TOOL).at(-1)),
    (result) =>
      Predicate.isObject(result.details) &&
      "childThreadId" in result.details &&
      Predicate.isString(result.details.childThreadId)
        ? Option.some(ThreadId.make(result.details.childThreadId))
        : Option.none()
  );

const childOf = (seen: Seen): ThreadId =>
  Option.getOrElse(childIdIn(seen), () => ThreadId.make("no-child-seen"));

const approvalIdIn = (seen: Seen): string =>
  Option.match(lastUserText(seen), {
    onNone: () => "no-question-seen",
    onSome: (text) =>
      /approval_id "(?<id>[^"]+)"/u.exec(text)?.groups?.id ??
      "no-question-seen",
  });

const titled = (seen: Seen, title: string): boolean =>
  Option.exists(seen.section, (text) =>
    text.includes(`You are the project thread for ${title}`)
  );

const scriptOf = (log: Array<Seen>, script: Script): Array<FauxResponseStep> =>
  Array.from(
    { length: SCRIPT_STEPS },
    (): FauxResponseStep => async (context, options, _state, model) => {
      const seen = seenOf(
        context.messages,
        `${model.provider}/${model.id}`,
        Option.fromUndefinedOr(options?.signal)
      );

      log.push(seen);

      return await script(seen);
    }
  );

const drive = (brain: Brain, log: Array<Seen>, script: Script) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses(scriptOf(log, script));
    });
  });

interface Gate {
  readonly reached: Effect.Effect<void>;
  readonly open: Effect.Effect<void>;
  pass(): Promise<void>;
  arrive(): void;
  whenReached(): Promise<void>;
}

const makeGate = Effect.acquireRelease(
  Effect.sync((): Gate => {
    const reached = Promise.withResolvers<undefined>();
    const opened = Promise.withResolvers<undefined>();

    return {
      reached: Effect.promise(async () => {
        await reached.promise;
      }),
      open: Effect.sync(() => {
        opened.resolve(undefined);
      }),
      pass: async () => {
        reached.resolve(undefined);
        await opened.promise;
      },
      arrive: () => {
        reached.resolve(undefined);
      },
      whenReached: async () => {
        await reached.promise;
      },
    };
  }),
  (gate) => gate.open
);

const staged = (options: BrainOptions) =>
  Effect.acquireRelease(bootBrain(options), (brain) => brain.stop);

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

const git = (cwd: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], { cwd, encoding: "utf-8", env: gitEnv });

const folder = (dir: string, name: string): string => {
  const root = path.join(dir, name);

  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, "NOTES"), "forty-two\n");

  return root;
};

const gitProject = (dir: string, name: string): string => {
  const root = folder(dir, name);

  git(root, "init", "--quiet", "--initial-branch", "main");
  git(root, "add", "NOTES");
  git(root, "commit", "--quiet", "-m", "first");

  return root;
};

const holdUntilReleased = (marks: string, name: string): string =>
  [
    `touch "${path.join(marks, `${name}-held`)}"`,
    `while [ ! -e "${path.join(marks, `${name}-released`)}" ]; do sleep 0.05; done`,
  ].join("\n");

const holdWorktreeCheckout = (root: string, marks: string) => {
  const hooks = path.join(marks, "hooks");
  const hook = path.join(hooks, "post-checkout");

  mkdirSync(hooks, { recursive: true });
  writeFileSync(hook, `#!/bin/sh\n${holdUntilReleased(marks, "start")}\n`);
  chmodSync(hook, 0o755);
  git(root, "config", "core.hooksPath", hooks);
};

const release = (marks: string, name: string) =>
  Effect.sync(() => {
    writeFileSync(path.join(marks, `${name}-released`), "");
  });

const held = (marks: string, name: string) =>
  eventually(
    `the ${name} to be held`,
    Effect.sync(() => existsSync(path.join(marks, `${name}-held`))),
    (found) => found
  );

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

interface ProjectSpec {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly root: string;
  readonly mode?: PermissionMode;
  readonly model?: ModelSpec;
}

const openProject = (brain: Brain, token: string, project: ProjectSpec) =>
  Effect.gen(function* () {
    const mode = project.mode ?? "full-access";

    yield* withApi(brain, token, (api) =>
      Effect.gen(function* () {
        yield* api.AddProject({
          projectId: project.projectId,
          title: Title.make(project.title),
          root: project.root,
          isScratch: false,
        });
        yield* api.LaunchProjectThread(
          {
            threadId: project.threadId,
            projectId: project.projectId,
            launch: {
              title: Option.none(),
              model: Option.some(project.model ?? FAUX_MODEL),
              workspace: projectCheckout,
              modeCeiling: mode,
              permissions: { mode, allow: [] },
              budget: NO_LIMIT_BUDGET,
            },
          },
          { consistency: "strong" }
        );
      })
    );
    yield* idleIn(brain, project.threadId);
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

const idleIn = (brain: Brain, threadId: ThreadId) =>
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

const detailOf = (brain: Brain, threadId: ThreadId) =>
  brain.access.run(
    Effect.gen(function* () {
      const details = yield* ThreadDetailView;

      return yield* details.get(Thread.ref(threadId));
    })
  );

const childrenOf = (brain: Brain, threadId: ThreadId) =>
  detailOf(brain, threadId).pipe(
    Effect.map(
      Option.match({
        onNone: (): ReadonlyArray<ThreadId> => [],
        onSome: (detail) => detail.children.map((line) => line.threadId),
      })
    )
  );

const slotsOf = (brain: Brain) =>
  brain.access.run(
    Effect.gen(function* () {
      const capacity = yield* Capacity;

      return (yield* capacity.get(BRAIN_KEY)).slots;
    })
  );

const isResting = (record: Option.Option<ThreadRecord>): boolean =>
  Option.exists(
    record,
    (thread) =>
      thread.launched &&
      thread.run.activity !== "working" &&
      thread.run.activity !== "preparing"
  );

const resting = (brain: Brain, threadId: ThreadId) =>
  Effect.gen(function* () {
    const record = yield* eventually(
      `${threadId} to rest`,
      recordOf(brain, threadId),
      isResting
    );

    yield* idleIn(brain, threadId);

    return record;
  });

const approvalOf = (brain: Brain, approvalId: ApprovalId) =>
  brain.access.run(
    Effect.gen(function* () {
      const approvals = yield* Approval;
      const state = yield* approvals.get(approvalId);

      return state._tag === "Requested"
        ? Option.some({
            route: state.route,
            status: state.status,
            decider: state.decider,
          })
        : Option.none();
    })
  );

const keptWithoutRole = (brain: Brain, threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* brain.pi.conversationOf(threadId);

    yield* durable("keep-without-role", async (context) => {
      await brain.pi.harness.commit(async (tx) => {
        const thread = await tx.doc(ThreadDoc, conversationId);
        const agent = await tx.doc(AgentDoc, conversationId);

        thread.role = null;
        thread.origin = null;
        thread.projectTitle = null;
        delete agent.tools;
        delete agent.modelTools;
      }, context);
    });
  });

const freeSlots = (brain: Brain) =>
  eventually(
    "every slot to be free",
    slotsOf(brain),
    (slots) => slots.length === 0
  );

type Entries = Effect.Success<ReturnType<Brain["pi"]["readEntries"]>>;

type Entry = Entries[number];

const decodeNote = Schema.decodeUnknownOption(HarnessNote);

type SettlementNote = Extract<HarnessNote, { readonly _tag: "Settlement" }>;

const notesOf = (entries: Entries): ReadonlyArray<HarnessNote> =>
  entries.flatMap((entry) =>
    entry.kind === NOTE_ENTRY_KIND ? Option.toArray(decodeNote(entry.data)) : []
  );

const settlementsOf = (
  entries: Entries,
  child?: ThreadId
): ReadonlyArray<SettlementNote> =>
  notesOf(entries).flatMap((note) =>
    note._tag === "Settlement" &&
    (child === undefined || note.childThreadId === child)
      ? [note]
      : []
  );

type QuestionNote = Extract<HarnessNote, { readonly _tag: "Question" }>;

const questionsOf = (entries: Entries): ReadonlyArray<QuestionNote> =>
  notesOf(entries).flatMap((note) => (note._tag === "Question" ? [note] : []));

const entryText = (entry: Entry): string =>
  (entry.model ?? []).map(textOf).join("\n");

const repliesOf = (entries: Entries): ReadonlyArray<string> =>
  entries.flatMap((entry) =>
    (entry.model ?? []).flatMap((message) =>
      message.role === "assistant" ? [textOf(message)] : []
    )
  );

const replied = (entries: Entries, text: string): number =>
  repliesOf(entries).filter((reply) => reply === text).length;

const visible = (entries: Entries): ReadonlyArray<Entry> =>
  entries.filter((entry) => entry.kind !== "pi.system");

const summaryText = (note: SettlementNote): Option.Option<string> =>
  Option.map(note.summary, (summary) => summary.text);

const requestsBy = (
  log: ReadonlyArray<Seen>,
  wanted: (seen: Seen) => boolean
): ReadonlyArray<Seen> => log.filter(wanted);

const subagentToolsIn = (seen: Seen): ReadonlyArray<string> =>
  seen.tools.filter((name) => SUBAGENT_TOOLS.includes(name)).toSorted();

const servedByBridge = (seen: Seen) => {
  const bridge = toBridgeContext(seen.messages);
  const declared = bridge.tools.flatMap((tool) =>
    Option.toArray(toolDeclaration(tool))
  );
  const listed = listTools(declared).filter((tool) =>
    SUBAGENT_TOOLS.includes(tool.name)
  );

  return {
    unserved: bridge.tools
      .map((tool) => tool.name)
      .filter((name) => !declared.some((tool) => tool.name === name)),
    subagentTools: listed.map((tool) => tool.name).toSorted(),
    objectSchemas: listed.every((tool) => tool.inputSchema.type === "object"),
    alwaysLoaded: listed.every((tool) => tool._meta[ALWAYS_LOAD_META]),
    findings: unsendableFindings(
      Option.getOrElse(bridge.instructions, () => "")
    ),
    carriesRole: Option.exists(bridge.instructions, (text) =>
      Option.exists(seen.section, (section) => text.includes(section))
    ),
  };
};

const projectIds = (name: string) => ({
  projectId: ProjectId.make(`p-e2e-${name}`),
  threadId: ThreadId.make(`t-e2e-${name}`),
});

describe("delegation through a booted brain", () => {
  it.live(
    "runs the whole loop: a spawn with no Go, the brief as a brain input, a tool round, one report, one settlement, one wake and a free slot",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-loop-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Loop laptop");
        const log: Array<Seen> = [];
        const parent = {
          ...projectIds("loop"),
          title: "Loop",
          root: folder(dir, "project"),
        };
        const brief =
          "Read NOTES in the project's checkout and report the word it holds.";
        const finding = "NOTES holds forty-two.";
        const reported = "The subagent found forty-two in NOTES.";

        yield* openProject(brain, device.token, parent);
        yield* drive(brain, log, (seen) => {
          if (seen.role === "project") {
            if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
              return textTurn("I started a subagent to read NOTES.");
            }

            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn(reported);
            }

            return toolTurn([
              [SUBAGENT_SPAWN_TOOL, { title: "Read NOTES", task: brief }],
            ]);
          }

          if (seen.role === "subagent") {
            if (answersTool(seen, READ_FILE)) {
              return toolTurn([[REPORT_TOOL, { summary: finding }]]);
            }

            if (answersTool(seen, REPORT_TOOL)) {
              return textTurn("Reported.");
            }

            return toolTurn([[READ_FILE, { path: "NOTES" }]]);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(
          brain,
          device.token,
          parent.threadId,
          "What does NOTES say?"
        );

        yield* eventually(
          "the parent to report the settlement it was woken by",
          brain.pi.readEntries(parent.threadId),
          (entries) => replied(entries, reported) > 0
        );

        const [child = ThreadId.make("none")] = yield* childrenOf(
          brain,
          parent.threadId
        );
        const childRecord = yield* resting(brain, child);
        const parentRecord = yield* resting(brain, parent.threadId);
        const slots = yield* freeSlots(brain);
        const parentDetail = yield* detailOf(brain, parent.threadId);
        const parentEntries = yield* brain.pi.readEntries(parent.threadId);
        const childEntries = visible(yield* brain.pi.readEntries(child));
        const settlements = settlementsOf(parentEntries, child);
        const noteAt = parentEntries.findIndex(
          (entry) => entry.kind === NOTE_ENTRY_KIND
        );
        const replyAt = parentEntries.findIndex(
          (entry) => replied([entry], reported) > 0
        );
        const spawned = requestsBy(log, (seen) =>
          answersTool(seen, SUBAGENT_SPAWN_TOOL)
        ).flatMap((seen) => resultsOf(seen, SUBAGENT_SPAWN_TOOL));

        expect({
          spawned: spawned.map((result) => ({
            isError: result.isError,
            details: result.details,
          })),
          approvals: Option.map(
            parentDetail,
            (detail) =>
              detail.approvals.length + detail.descendantRequests.length
          ),
          child: Option.map(childRecord, (thread) => ({
            lineage: thread.lineage,
            title: thread.title,
            model: thread.model,
            workspace: thread.workspace._tag,
            mode: thread.permissions.mode,
            activity: thread.run.activity,
          })),
          firstEntry: childEntries
            .slice(0, 1)
            .map((entry) => ({ kind: entry.kind, text: entryText(entry) })),
          userEntries: childEntries.filter(
            (entry) => entry.kind === USER_ENTRY_KIND
          ).length,
          childTools: requestsBy(
            log,
            (seen) => seen.role === "subagent"
          ).flatMap((seen) =>
            Option.toArray(
              Option.flatMap(lastOf(seen), (message) =>
                message.role === "toolResult"
                  ? Option.some(message.toolName)
                  : Option.none()
              )
            )
          ),
          settlements: settlements.map((note) => ({
            outcome: note.outcome,
            summary: summaryText(note),
            from: Option.map(note.summary, (summary) => summary.from),
          })),
          wakes: requestsBy(
            log,
            (seen) => seen.role === "project" && wokenBy(seen, SETTLED_NOTE)
          ).length,
          replies: replied(parentEntries, reported),
          replyFollowsNote: noteAt !== -1 && replyAt > noteAt,
          parentActivity: Option.map(
            parentRecord,
            (thread) => thread.run.activity
          ),
          slots,
          unscripted: replied(parentEntries, UNSCRIPTED),
        }).toStrictEqual({
          spawned: [
            {
              isError: false,
              details: {
                childThreadId: child,
                title: "Read NOTES",
                model: FAUX_MODEL,
                workspaceKind: "ProjectCheckout",
                place: null,
                handTitle: null,
                mode: "full-access",
                status: "starting",
              },
            },
          ],
          approvals: Option.some(0),
          child: Option.some({
            lineage: Option.some({
              parentThreadId: parent.threadId,
              rootThreadId: parent.threadId,
              relation: "subagent",
            }),
            title: Option.some("Read NOTES"),
            model: Option.some(FAUX_MODEL),
            workspace: "ProjectCheckout",
            mode: "full-access",
            activity: "idle",
          }),
          firstEntry: [{ kind: BRAIN_INPUT_ENTRY_KIND, text: brief }],
          userEntries: 0,
          childTools: [READ_FILE, REPORT_TOOL],
          settlements: [
            {
              outcome: "completed",
              summary: Option.some(finding),
              from: Option.some("report"),
            },
          ],
          wakes: 1,
          replies: 1,
          replyFollowsNote: true,
          parentActivity: Option.some("idle"),
          slots: [],
          unscripted: 0,
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "refuses the project thread's own file read, so it spawns a subagent that reads the file",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-gate-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Gate laptop");
        const log: Array<Seen> = [];
        const parent = {
          ...projectIds("gate"),
          title: "Gate",
          root: folder(dir, "project"),
        };
        const reported = "The subagent read forty-two in NOTES.";

        yield* openProject(brain, device.token, parent);
        yield* drive(brain, log, (seen) => {
          if (seen.role === "project") {
            if (answersTool(seen, READ_FILE)) {
              return toolTurn([
                [
                  SUBAGENT_SPAWN_TOOL,
                  { title: "Read NOTES", task: "Read NOTES and report it." },
                ],
              ]);
            }

            if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
              return textTurn("I started a subagent to read NOTES.");
            }

            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn(reported);
            }

            return toolTurn([[READ_FILE, { path: "NOTES" }]]);
          }

          if (seen.role === "subagent") {
            if (answersTool(seen, READ_FILE)) {
              return toolTurn([
                [
                  REPORT_TOOL,
                  {
                    summary: resultsOf(seen, READ_FILE)
                      .map((result) => result.text)
                      .join(""),
                  },
                ],
              ]);
            }

            if (answersTool(seen, REPORT_TOOL)) {
              return textTurn("Reported.");
            }

            return toolTurn([[READ_FILE, { path: "NOTES" }]]);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(
          brain,
          device.token,
          parent.threadId,
          "What does NOTES say?"
        );

        yield* eventually(
          "the parent to report the settlement it was woken by",
          brain.pi.readEntries(parent.threadId),
          (entries) => replied(entries, reported) > 0
        );

        const [child = ThreadId.make("none")] = yield* childrenOf(
          brain,
          parent.threadId
        );
        const parentEntries = yield* brain.pi.readEntries(parent.threadId);
        const projectReads = requestsBy(
          log,
          (seen) => seen.role === "project" && answersTool(seen, READ_FILE)
        ).flatMap((seen) => resultsOf(seen, READ_FILE));
        const childReads = requestsBy(
          log,
          (seen) => seen.role === "subagent" && answersTool(seen, READ_FILE)
        ).flatMap((seen) => resultsOf(seen, READ_FILE));

        expect({
          projectRead: projectReads.map((result) => ({
            isError: result.isError,
            steered:
              result.text.includes("Not available in a project thread") &&
              result.text.includes(SUBAGENT_SPAWN_TOOL),
            leaked: result.text.includes("forty-two"),
          })),
          projectOffered: requestsBy(log, (seen) => seen.role === "project")
            .map((seen) => seen.tools.includes(READ_FILE))
            .some(Boolean),
          childRead: childReads.map((result) => ({
            isError: result.isError,
            text: result.text.trim(),
          })),
          settlement: settlementsOf(parentEntries, child).map((note) =>
            summaryText(note)
          ),
          replies: replied(parentEntries, reported),
        }).toStrictEqual({
          projectRead: [{ isError: true, steered: true, leaked: false }],
          projectOffered: false,
          childRead: [{ isError: false, text: "forty-two" }],
          settlement: [Option.some("forty-two")],
          replies: 1,
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "tells each thread its role and offers it only its own tools, and the bridge serves both unchanged",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-roles-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Roles laptop");
        const log: Array<Seen> = [];
        const parent = {
          ...projectIds("roles"),
          title: "Roles",
          root: folder(dir, "project"),
        };
        const scratch = ThreadId.make("t-e2e-roles-scratch");

        yield* openProject(brain, device.token, parent);
        yield* withApi(brain, device.token, (api) =>
          api.LaunchScratchThread(
            {
              threadId: scratch,
              projectId: SCRATCH_PROJECT_ID,
              launch: {
                title: Option.none(),
                model: Option.some(FAUX_MODEL),
                workspace: { _tag: "ScratchDir", path: Option.none() },
                modeCeiling: "full-access",
                permissions: { mode: "full-access", allow: [] },
                budget: NO_LIMIT_BUDGET,
              },
            },
            { consistency: "strong" }
          )
        );
        yield* idleIn(brain, scratch);
        yield* drive(brain, log, (seen) => {
          if (seen.role === "project") {
            if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
              return textTurn("Started.");
            }

            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn("Settled.");
            }

            return toolTurn([
              [
                SUBAGENT_SPAWN_TOOL,
                { title: "Look", task: "Look at NOTES and report." },
              ],
            ]);
          }

          if (seen.role === "subagent") {
            return answersTool(seen, REPORT_TOOL)
              ? textTurn("Reported.")
              : toolTurn([[REPORT_TOOL, { summary: "NOTES is there." }]]);
          }

          return textTurn("A scratch answer.");
        });
        yield* ask(brain, device.token, parent.threadId, "Start a subagent.");
        yield* ask(brain, device.token, scratch, "Who are you?");
        yield* eventually(
          "the parent to answer its settlement",
          brain.pi.readEntries(parent.threadId),
          (entries) => replied(entries, "Settled.") > 0
        );
        yield* eventually(
          "the scratch thread to answer",
          brain.pi.readEntries(scratch),
          (entries) => replied(entries, "A scratch answer.") > 0
        );

        const OPENINGS = [
          "You are the project thread for Roles",
          "You are a subagent in Cairn",
          "You are a scratch thread in Cairn",
        ];
        const firstOf = (role: SeenRole) =>
          Option.fromUndefinedOr(log.find((seen) => seen.role === role));
        const told = (role: SeenRole) =>
          Option.map(firstOf(role), (seen) => ({
            names: Option.map(seen.section, (text) =>
              OPENINGS.filter((opening) => text.includes(opening))
            ),
            subagentTools: subagentToolsIn(seen),
            bridge: servedByBridge(seen),
          }));
        const served = {
          unserved: [] as ReadonlyArray<string>,
          objectSchemas: true,
          alwaysLoaded: true,
          findings: [] as ReadonlyArray<string>,
          carriesRole: true,
        };

        expect({
          project: told("project"),
          subagent: told("subagent"),
          scratch: told("scratch"),
          roles: [...new Set(log.map((seen) => seen.role))].toSorted(),
        }).toStrictEqual({
          project: Option.some({
            names: Option.some(["You are the project thread for Roles"]),
            subagentTools: DELEGATING_NAMES,
            bridge: { ...served, subagentTools: DELEGATING_NAMES },
          }),
          subagent: Option.some({
            names: Option.some(["You are a subagent in Cairn"]),
            subagentTools: DELEGATED_NAMES,
            bridge: { ...served, subagentTools: DELEGATED_NAMES },
          }),
          scratch: Option.some({
            names: Option.some(["You are a scratch thread in Cairn"]),
            subagentTools: SCRATCH_NAMES,
            bridge: { ...served, subagentTools: SCRATCH_NAMES },
          }),
          roles: ["project", "scratch", "subagent"],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "refuses a child's own spawn, a wider mode, a full brain and an unknown model, and starts nothing for any of them",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-limits-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Limits laptop");
        const log: Array<Seen> = [];
        const hold = yield* makeGate;
        const wide = {
          ...projectIds("wide"),
          title: "Wide",
          root: folder(dir, "wide"),
        };
        const narrow = {
          ...projectIds("narrow"),
          title: "Narrow",
          root: folder(dir, "narrow"),
          mode: "auto" as const,
        };
        const holdBrief = "Hold the only slot, then report.";
        const nested = { title: "Nested", task: "Nested work." };

        yield* openProject(brain, device.token, wide);
        yield* openProject(brain, device.token, narrow);
        yield* withApi(brain, device.token, (api) =>
          api.ConfigureCapacity({ maxSlots: 1 })
        );
        yield* drive(brain, log, async (seen) => {
          if (titled(seen, "Wide")) {
            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn("The held subagent settled.");
            }

            if (!answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
              return toolTurn([
                [SUBAGENT_SPAWN_TOOL, { title: "Hold", task: holdBrief }],
              ]);
            }

            switch (resultsOf(seen, SUBAGENT_SPAWN_TOOL).length) {
              case 1: {
                return toolTurn([
                  [SUBAGENT_SPAWN_TOOL, { title: "No slot", task: "Wait." }],
                ]);
              }
              case 2: {
                return toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    {
                      title: "No model",
                      task: "Run on a model that is not there.",
                      model: "faux/no-such-model",
                    },
                  ],
                ]);
              }
              default: {
                return textTurn("Refusals seen.");
              }
            }
          }

          if (titled(seen, "Narrow")) {
            return answersTool(seen, SUBAGENT_SPAWN_TOOL)
              ? textTurn("Refused.")
              : toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    {
                      title: "Too wide",
                      task: "Run wider than me.",
                      mode: "full-access",
                    },
                  ],
                ]);
          }

          if (seen.role === "subagent") {
            if (answersTool(seen, CODEMODE_TOOL)) {
              return toolTurn([[SUBAGENT_SPAWN_TOOL, nested]]);
            }

            if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
              await hold.pass();

              return toolTurn([[REPORT_TOOL, { summary: "Held." }]]);
            }

            if (answersTool(seen, REPORT_TOOL)) {
              return textTurn("Reported.");
            }

            return toolTurn([
              [
                CODEMODE_TOOL,
                {
                  code: `return await tools.subagent_spawn(${JSON.stringify(nested)});`,
                },
              ],
            ]);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(brain, device.token, wide.threadId, "Try every limit.");
        yield* hold.reached;
        yield* eventually(
          "the wide thread to see all three answers",
          brain.pi.readEntries(wide.threadId),
          (entries) => replied(entries, "Refusals seen.") > 0
        );

        const [child = ThreadId.make("none")] = yield* childrenOf(
          brain,
          wide.threadId
        );
        const whileHeld = {
          wideChildren: yield* childrenOf(brain, wide.threadId),
          grandchildren: yield* childrenOf(brain, child),
          slots: yield* slotsOf(brain),
        };

        yield* hold.open;
        yield* eventually(
          "the held subagent's settlement",
          brain.pi.readEntries(wide.threadId),
          (entries) => replied(entries, "The held subagent settled.") > 0
        );
        yield* freeSlots(brain);
        yield* ask(brain, device.token, narrow.threadId, "Start a wider one.");
        yield* eventually(
          "the narrow thread to see its refusal",
          brain.pi.readEntries(narrow.threadId),
          (entries) => replied(entries, "Refused.") > 0
        );

        const lastBy = (wanted: (seen: Seen) => boolean) =>
          Option.fromUndefinedOr(requestsBy(log, wanted).at(-1));
        const outcomes = (
          wanted: (seen: Seen) => boolean,
          tool: string
        ): ReadonlyArray<ToolOutcome> =>
          Option.match(lastBy(wanted), {
            onNone: () => [],
            onSome: (seen) => resultsOf(seen, tool),
          });
        const wideSpawns = outcomes(
          (seen) => titled(seen, "Wide"),
          SUBAGENT_SPAWN_TOOL
        );
        const childOwn = (tool: string) =>
          outcomes((seen) => seen.role === "subagent", tool);

        expect({
          whileHeld,
          held: Option.map(yield* recordOf(brain, child), (thread) => [
            thread.title,
            thread.permissions.mode,
          ]),
          first: wideSpawns[0]?.isError,
          noSlot: refusalOf(wideSpawns[1]),
          noModel: {
            isError: wideSpawns[2]?.isError,
            namesModel: wideSpawns[2]?.text.startsWith(
              "Model faux/no-such-model cannot run a subagent now"
            ),
          },
          fromCodemode: childOwn(CODEMODE_TOOL).map((outcome) =>
            outcome.text.includes(
              "subagent_spawn is for top-level threads, and this thread is a subagent"
            )
          ),
          direct: childOwn(SUBAGENT_SPAWN_TOOL).map((outcome) => ({
            isError: outcome.isError,
            notAvailable: outcome.text.includes(
              "Tool subagent_spawn is not available"
            ),
          })),
          narrow: {
            isError: outcomes(
              (seen) => titled(seen, "Narrow"),
              SUBAGENT_SPAWN_TOOL
            )[0]?.isError,
            text: outcomes(
              (seen) => titled(seen, "Narrow"),
              SUBAGENT_SPAWN_TOOL
            )[0]?.text.split(", so ")[0],
          },
          narrowChildren: yield* childrenOf(brain, narrow.threadId),
          grandchildrenAfter: yield* childrenOf(brain, child),
          slotsAfter: yield* slotsOf(brain),
        }).toStrictEqual({
          whileHeld: {
            wideChildren: [child],
            grandchildren: [],
            slots: [child],
          },
          held: Option.some([Option.some("Hold"), "full-access"]),
          first: false,
          noSlot: {
            isError: true,
            text: "All 1 subagent slots are in use, so no subagent was started. Wait for a settlement, or stop a subagent with subagent_stop, then try again.",
          },
          noModel: { isError: true, namesModel: true },
          fromCodemode: [true],
          direct: [{ isError: true, notAvailable: true }],
          narrow: {
            isError: true,
            text: `Mode "full-access" is wider than this thread's mode "auto"`,
          },
          narrowChildren: [],
          grandchildrenAfter: [],
          slotsAfter: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "carries a child's question to its parent as a note that wakes it, and the parent's reply back to the child, which finishes",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-ask-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Ask laptop");
        const log: Array<Seen> = [];
        const parent = {
          ...projectIds("ask"),
          title: "Ask",
          root: folder(dir, "project"),
        };

        yield* openProject(brain, device.token, parent);
        yield* drive(brain, log, (seen) => {
          if (seen.role === "project") {
            if (wokenBy(seen, QUESTION_NOTE)) {
              return toolTurn([
                [
                  SUBAGENT_REPLY_TOOL,
                  { approval_id: approvalIdIn(seen), answer: "Use LICENSE." },
                ],
              ]);
            }

            if (answersTool(seen, SUBAGENT_REPLY_TOOL)) {
              return textTurn("Answered.");
            }

            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn("Done.");
            }

            return answersTool(seen, SUBAGENT_SPAWN_TOOL)
              ? textTurn("Started.")
              : toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    { title: "Ask first", task: "Ask which file to read." },
                  ],
                ]);
          }

          if (seen.role === "subagent") {
            if (answersTool(seen, ASK_PARENT_TOOL)) {
              return toolTurn([
                [
                  REPORT_TOOL,
                  {
                    summary: `Told: ${resultsOf(seen, ASK_PARENT_TOOL)[0]?.text ?? ""}`,
                  },
                ],
              ]);
            }

            return answersTool(seen, REPORT_TOOL)
              ? textTurn("Reported.")
              : toolTurn([
                  [
                    ASK_PARENT_TOOL,
                    {
                      question: "Which file should I read?",
                      options: ["README", "LICENSE"],
                    },
                  ],
                ]);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(brain, device.token, parent.threadId, "Have it ask first.");
        yield* eventually(
          "the parent to report the child's settlement",
          brain.pi.readEntries(parent.threadId),
          (entries) => replied(entries, "Done.") > 0
        );

        const [child = ThreadId.make("none")] = yield* childrenOf(
          brain,
          parent.threadId
        );

        yield* resting(brain, child);
        yield* resting(brain, parent.threadId);

        const entries = yield* brain.pi.readEntries(parent.threadId);
        const [question] = questionsOf(entries);
        const stored =
          question === undefined
            ? Option.none()
            : yield* approvalOf(brain, question.approvalId);

        expect({
          questions: questionsOf(entries).map((note) => ({
            childThreadId: note.childThreadId,
            question: note.question,
            options: note.options,
          })),
          stored,
          replies: requestsBy(log, (seen) =>
            answersTool(seen, SUBAGENT_REPLY_TOOL)
          ).map((seen) => resultsOf(seen, SUBAGENT_REPLY_TOOL)[0]?.isError),
          answered: requestsBy(log, (seen) =>
            answersTool(seen, ASK_PARENT_TOOL)
          ).map((seen) => resultsOf(seen, ASK_PARENT_TOOL)[0]?.text),
          settlements: settlementsOf(entries, child).map(summaryText),
          wakes: {
            question: requestsBy(log, (seen) => wokenBy(seen, QUESTION_NOTE))
              .length,
            settlement: requestsBy(log, (seen) => wokenBy(seen, SETTLED_NOTE))
              .length,
          },
          slots: yield* freeSlots(brain),
        }).toStrictEqual({
          questions: [
            {
              childThreadId: child,
              question: "Which file should I read?",
              options: ["README", "LICENSE"],
            },
          ],
          stored: Option.some({
            route: "parent",
            status: "answered",
            decider: Option.some({
              _tag: "ParentThread",
              threadId: parent.threadId,
            }),
          }),
          replies: [false],
          answered: ["Answer: Use LICENSE."],
          settlements: [Option.some("Told: Answer: Use LICENSE.")],
          wakes: { question: 1, settlement: 1 },
          slots: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "sends a question to the user when its parent cannot be woken, and the user's answer lets the child finish",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-held-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Held laptop");
        const log: Array<Seen> = [];
        const asking = yield* makeGate;
        const parent = {
          ...projectIds("held"),
          title: "Held",
          root: folder(dir, "project"),
        };

        yield* openProject(brain, device.token, parent);
        yield* drive(brain, log, async (seen) => {
          if (seen.role === "project") {
            if (wokenBy(seen, QUESTION_NOTE) || wokenBy(seen, SETTLED_NOTE)) {
              return textTurn("Woken.");
            }

            if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
              return await untilAborted(seen);
            }

            return toolTurn([
              [
                SUBAGENT_SPAWN_TOOL,
                { title: "Ask later", task: "Ask which file to read." },
              ],
            ]);
          }

          if (seen.role === "subagent") {
            if (answersTool(seen, ASK_PARENT_TOOL)) {
              return toolTurn([
                [
                  REPORT_TOOL,
                  {
                    summary: `Told: ${resultsOf(seen, ASK_PARENT_TOOL)[0]?.text ?? ""}`,
                  },
                ],
              ]);
            }

            if (answersTool(seen, REPORT_TOOL)) {
              return textTurn("Reported.");
            }

            await asking.pass();

            return toolTurn([
              [ASK_PARENT_TOOL, { question: "Which file should I read?" }],
            ]);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(brain, device.token, parent.threadId, "Have it ask later.");
        yield* asking.reached;
        yield* eventually(
          "the parent to work on after its spawn",
          Effect.sync(() =>
            log.some(
              (seen) =>
                seen.role === "project" &&
                answersTool(seen, SUBAGENT_SPAWN_TOOL)
            )
          ),
          (found) => found
        );
        yield* withApi(brain, device.token, (api) =>
          api.RequestStop({ threadId: parent.threadId, subagents: "keep" })
        );

        const stoppedParent = yield* resting(brain, parent.threadId);

        yield* asking.open;

        const line = yield* eventually(
          "the question to reach the user",
          detailOf(brain, parent.threadId),
          (detail) =>
            Option.exists(detail, (found) =>
              found.descendantRequests.some(
                ({ approval }) => approval.payload._tag === "question"
              )
            )
        ).pipe(
          Effect.map((detail) =>
            Option.flatMap(detail, (found) =>
              Option.fromUndefinedOr(
                found.descendantRequests.find(
                  ({ approval }) => approval.payload._tag === "question"
                )
              )
            )
          )
        );
        const approvalId = Option.match(line, {
          onNone: () => ApprovalId.make("no-question"),
          onSome: (found) => found.approvalId,
        });

        yield* withApi(brain, device.token, (api) =>
          api.AnswerApproval({
            approvalId,
            answer: {
              _tag: "question",
              decision: "answer",
              text: "Use README.",
              reason: Option.none(),
              answers: Option.none(),
            },
            decider: Option.none(),
          })
        );

        const entries = yield* eventually(
          "the child's settlement to reach the stopped parent",
          brain.pi.readEntries(parent.threadId),
          (found) => settlementsOf(found).length > 0
        );
        const [child = ThreadId.make("none")] = yield* childrenOf(
          brain,
          parent.threadId
        );

        yield* resting(brain, child);

        expect({
          parent: Option.map(stoppedParent, (thread) => ({
            activity: thread.run.activity,
            wakeHeld: thread.wakeHeld,
          })),
          route: Option.map(line, (found) => found.approval.route),
          stored: yield* approvalOf(brain, approvalId),
          questionNotes: questionsOf(entries).length,
          answered: requestsBy(log, (seen) =>
            answersTool(seen, ASK_PARENT_TOOL)
          ).map((seen) => resultsOf(seen, ASK_PARENT_TOOL)[0]?.text),
          settlements: settlementsOf(entries, child).map(summaryText),
          woken: replied(
            yield* brain.pi.readEntries(parent.threadId),
            "Woken."
          ),
          slots: yield* freeSlots(brain),
        }).toStrictEqual({
          parent: Option.some({ activity: "stopped", wakeHeld: false }),
          route: Option.some("user"),
          stored: Option.some({
            route: "user",
            status: "answered",
            decider: Option.some({
              _tag: "User",
              deviceId: Option.some(device.deviceId),
            }),
          }),
          questionNotes: 0,
          answered: ["Answer: Use README."],
          settlements: [Option.some("Told: Answer: Use README.")],
          woken: 0,
          slots: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "starts a finished child again with subagent_send, which settles a second time, and wakes the parent for each",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-again-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Again laptop");
        const log: Array<Seen> = [];
        const parent = {
          ...projectIds("again"),
          title: "Again",
          root: folder(dir, "project"),
        };
        const followUp = "Now read NOTES again and report once more.";

        yield* openProject(brain, device.token, parent);
        yield* drive(brain, log, (seen) => {
          if (seen.role === "project") {
            if (wokenBy(seen, SETTLED_NOTE)) {
              return notesIn(seen, SETTLED_NOTE) === 1
                ? toolTurn([
                    [
                      SUBAGENT_SEND_TOOL,
                      { thread_id: childOf(seen), message: followUp },
                    ],
                  ])
                : textTurn("Both done.");
            }

            if (answersTool(seen, SUBAGENT_SEND_TOOL)) {
              return textTurn("Sent.");
            }

            return answersTool(seen, SUBAGENT_SPAWN_TOOL)
              ? textTurn("Started.")
              : toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    { title: "Twice", task: "Read NOTES and report." },
                  ],
                ]);
          }

          if (seen.role === "subagent") {
            if (answersTool(seen, REPORT_TOOL)) {
              return textTurn("Reported.");
            }

            return Option.contains(lastUserText(seen), followUp)
              ? toolTurn([[REPORT_TOOL, { summary: "Second report." }]])
              : toolTurn([[REPORT_TOOL, { summary: "First report." }]]);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(brain, device.token, parent.threadId, "Start it twice.");
        yield* eventually(
          "the parent to see both settlements",
          brain.pi.readEntries(parent.threadId),
          (entries) => replied(entries, "Both done.") > 0
        );

        const [child = ThreadId.make("none")] = yield* childrenOf(
          brain,
          parent.threadId
        );

        yield* resting(brain, child);
        yield* resting(brain, parent.threadId);

        const entries = yield* brain.pi.readEntries(parent.threadId);
        const childEntries = visible(yield* brain.pi.readEntries(child));
        const runs = settlementsOf(entries, child).map((note) => note.runId);

        expect({
          sent: requestsBy(log, (seen) =>
            answersTool(seen, SUBAGENT_SEND_TOOL)
          ).map((seen) => resultsOf(seen, SUBAGENT_SEND_TOOL)[0]?.details),
          settlements: settlementsOf(entries, child).map(summaryText),
          distinctRuns: new Set(runs).size,
          inputs: childEntries
            .filter(
              (entry) =>
                entry.kind === BRAIN_INPUT_ENTRY_KIND ||
                entry.kind === USER_ENTRY_KIND
            )
            .map((entry) => entry.kind),
          followUpSeen: childEntries.some((entry) =>
            entryText(entry).includes(followUp)
          ),
          wakes: requestsBy(log, (seen) => wokenBy(seen, SETTLED_NOTE)).length,
          slots: yield* freeSlots(brain),
        }).toStrictEqual({
          sent: [
            {
              childThreadId: child,
              title: "Twice",
              delivery: "started",
              model: null,
              freshContext: false,
              onHand: null,
            },
          ],
          settlements: [
            Option.some("First report."),
            Option.some("Second report."),
          ],
          distinctRuns: 2,
          inputs: [BRAIN_INPUT_ENTRY_KIND, BRAIN_INPUT_ENTRY_KIND],
          followUpSeen: true,
          wakes: 2,
          slots: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "stops a working child with subagent_stop and hands the parent a stopped settlement that does not wake it",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-halt-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Halt laptop");
        const log: Array<Seen> = [];
        const working = yield* makeGate;
        const parent = {
          ...projectIds("halt"),
          title: "Halt",
          root: folder(dir, "project"),
        };

        yield* openProject(brain, device.token, parent);
        yield* drive(brain, log, async (seen) => {
          if (seen.role === "project") {
            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn("Stop noted.");
            }

            if (answersTool(seen, SUBAGENT_STOP_TOOL)) {
              return textTurn("Stopping.");
            }

            if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
              const child = childOf(seen);

              await working.whenReached();

              return toolTurn([[SUBAGENT_STOP_TOOL, { thread_id: child }]]);
            }

            return toolTurn([
              [SUBAGENT_SPAWN_TOOL, { title: "Long", task: "Work for long." }],
            ]);
          }

          if (seen.role === "subagent") {
            working.arrive();

            return await untilAborted(seen);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(brain, device.token, parent.threadId, "Start and stop it.");

        const [child = ThreadId.make("none")] = yield* eventually(
          "the child to exist",
          childrenOf(brain, parent.threadId),
          (children) => children.length > 0
        );

        yield* eventually(
          "the parent to hold the stopped settlement",
          brain.pi.readEntries(parent.threadId),
          (entries) => settlementsOf(entries, child).length > 0
        );

        const record = yield* resting(brain, child);

        yield* idleIn(brain, parent.threadId);

        const entries = yield* brain.pi.readEntries(parent.threadId);

        expect({
          stop: requestsBy(log, (seen) =>
            answersTool(seen, SUBAGENT_STOP_TOOL)
          ).map((seen) => {
            const [result] = resultsOf(seen, SUBAGENT_STOP_TOOL);

            return { isError: result?.isError, details: result?.details };
          }),
          settlements: settlementsOf(entries, child).map(
            (note) => note.outcome
          ),
          activity: Option.map(record, (thread) => thread.run.activity),
          wakes: requestsBy(log, (seen) => wokenBy(seen, SETTLED_NOTE)).length,
          slots: yield* freeSlots(brain),
        }).toStrictEqual({
          stop: [
            {
              isError: false,
              details: {
                childThreadId: child,
                title: "Long",
                alreadyStopped: false,
                alreadyAsked: false,
                onHand: null,
                hand: null,
              },
            },
          ],
          settlements: ["stopped"],
          activity: Option.some("stopped"),
          wakes: 0,
          slots: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "stops a parent's live children when the parent is stopped with them or refreshed",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-cascade-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Cascade laptop");
        const log: Array<Seen> = [];
        const stoppedGate = yield* makeGate;
        const refreshedGate = yield* makeGate;
        const stopped = {
          ...projectIds("cascade-stop"),
          title: "Stopped",
          root: folder(dir, "stopped"),
        };
        const refreshed = {
          ...projectIds("cascade-refresh"),
          title: "Refreshed",
          root: folder(dir, "refreshed"),
        };
        const fresh = ThreadId.make("t-e2e-cascade-refresh-fresh");

        yield* openProject(brain, device.token, stopped);
        yield* openProject(brain, device.token, refreshed);
        yield* drive(brain, log, async (seen) => {
          if (seen.role === "project") {
            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn("Woken.");
            }

            return answersTool(seen, SUBAGENT_SPAWN_TOOL)
              ? textTurn("Started.")
              : toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    {
                      title: "Long",
                      task: titled(seen, "Stopped")
                        ? "Work for the stopped parent."
                        : "Work for the refreshed parent.",
                    },
                  ],
                ]);
          }

          if (seen.role === "subagent") {
            const gate = talkOf(seen).some((message) =>
              textOf(message).includes("stopped parent")
            )
              ? stoppedGate
              : refreshedGate;

            gate.arrive();

            return await untilAborted(seen);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(brain, device.token, stopped.threadId, "Start one.");
        yield* ask(brain, device.token, refreshed.threadId, "Start one.");
        yield* stoppedGate.reached;
        yield* refreshedGate.reached;

        const [stoppedChild = ThreadId.make("none")] = yield* childrenOf(
          brain,
          stopped.threadId
        );
        const [refreshedChild = ThreadId.make("none")] = yield* childrenOf(
          brain,
          refreshed.threadId
        );

        yield* idleIn(brain, stopped.threadId);
        yield* idleIn(brain, refreshed.threadId);
        yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            yield* api.RequestStop({
              threadId: stopped.threadId,
              subagents: "stop",
            });
            yield* api.RefreshProjectThread(
              {
                projectId: refreshed.projectId,
                replaces: refreshed.threadId,
                threadId: fresh,
                launch: {
                  title: Option.none(),
                  model: Option.some(FAUX_MODEL),
                  workspace: projectCheckout,
                  modeCeiling: "full-access",
                  permissions: { mode: "full-access", allow: [] },
                  budget: NO_LIMIT_BUDGET,
                },
                forkFrom: Option.none(),
              },
              { consistency: "strong" }
            );
          })
        );

        const asked = yield* eventually(
          "both children's stops to be asked",
          Effect.all([
            recordOf(brain, stoppedChild),
            recordOf(brain, refreshedChild),
          ]),
          (records) =>
            records.every((record) =>
              Option.exists(record, (thread) => thread.stopRequested)
            )
        );

        const rested = yield* Effect.all([
          resting(brain, stoppedChild),
          resting(brain, refreshedChild),
        ]);

        expect({
          asked: asked.map((record) =>
            Option.map(record, (thread) => thread.stopRequested)
          ),
          activities: rested.map((record) =>
            Option.map(record, (thread) => thread.run.activity)
          ),
          slots: yield* freeSlots(brain),
        }).toStrictEqual({
          asked: [Option.some(true), Option.some(true)],
          activities: [Option.some("stopped"), Option.some("stopped")],
          slots: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "settles two children spawned in one turn once each, and the parent sees both notes",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-pair-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Pair laptop");
        const log: Array<Seen> = [];
        const parent = {
          ...projectIds("pair"),
          title: "Pair",
          root: folder(dir, "project"),
        };

        yield* openProject(brain, device.token, parent);
        yield* drive(brain, log, (seen) => {
          if (seen.role === "project") {
            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn(`Noted ${String(notesIn(seen, SETTLED_NOTE))}.`);
            }

            return answersTool(seen, SUBAGENT_SPAWN_TOOL)
              ? textTurn("Started two.")
              : toolTurn([
                  [SUBAGENT_SPAWN_TOOL, { title: "A", task: "Do part A." }],
                  [SUBAGENT_SPAWN_TOOL, { title: "B", task: "Do part B." }],
                ]);
          }

          if (seen.role === "subagent") {
            if (answersTool(seen, REPORT_TOOL)) {
              return textTurn("Reported.");
            }

            return toolTurn([
              [
                REPORT_TOOL,
                {
                  summary: talkOf(seen).some((message) =>
                    textOf(message).includes("part A")
                  )
                    ? "A found."
                    : "B found.",
                },
              ],
            ]);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(brain, device.token, parent.threadId, "Start two at once.");
        yield* eventually(
          "the parent to have read both notes",
          brain.pi.readEntries(parent.threadId),
          (entries) => replied(entries, "Noted 2.") > 0
        );

        const children = yield* childrenOf(brain, parent.threadId);
        const rested = yield* Effect.forEach(children, (child) =>
          resting(brain, child)
        );

        yield* resting(brain, parent.threadId);

        const entries = yield* brain.pi.readEntries(parent.threadId);
        const titleOf = (child: ThreadId) =>
          Option.flatMap(
            Option.fromUndefinedOr(rested[children.indexOf(child)]).pipe(
              Option.flatten
            ),
            (thread) => thread.title
          );

        expect({
          spawned: requestsBy(log, (seen) =>
            answersTool(seen, SUBAGENT_SPAWN_TOOL)
          ).map((seen) =>
            resultsOf(seen, SUBAGENT_SPAWN_TOOL).map((result) => result.isError)
          ),
          children: children.length,
          settlements: settlementsOf(entries)
            .map((note) => [
              Option.getOrNull(titleOf(note.childThreadId)),
              Option.getOrNull(summaryText(note)),
            ])
            .toSorted((left, right) =>
              String(left[0]).localeCompare(String(right[0]))
            ),
          perChild: children.map(
            (child) => settlementsOf(entries, child).length
          ),
          activities: rested.map((record) =>
            Option.map(record, (thread) => thread.run.activity)
          ),
          slots: yield* freeSlots(brain),
        }).toStrictEqual({
          spawned: [[false, false]],
          children: 2,
          settlements: [
            ["A", "A found."],
            ["B", "B found."],
          ],
          perChild: [1, 1],
          activities: [Option.some("idle"), Option.some("idle")],
          slots: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "keeps one child and one settlement when the brain restarts during the child's start and again before its settlement is delivered",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-replay-");
        const dataDir = path.join(dir, "brain");
        const marks = path.join(dir, "marks");
        const root = gitProject(dir, "project");
        const log: Array<Seen> = [];
        const parent = {
          ...projectIds("replay"),
          title: "Replay",
          root,
        };
        const brief = "Read NOTES in your worktree and report.";
        const script: Script = (seen) => {
          if (seen.role === "project") {
            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn("Replayed and reported.");
            }

            return answersTool(seen, SUBAGENT_SPAWN_TOOL)
              ? textTurn("Started.")
              : toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    {
                      title: "Replay",
                      task: brief,
                      workspace: "worktree",
                      done_when: `${holdUntilReleased(marks, "settle")}\necho checked`,
                    },
                  ],
                ]);
          }

          if (seen.role === "subagent") {
            return answersTool(seen, REPORT_TOOL)
              ? textTurn("Reported.")
              : toolTurn([[REPORT_TOOL, { summary: "Replayed work." }]]);
          }

          return textTurn(UNSCRIPTED);
        };

        mkdirSync(marks, { recursive: true });
        holdWorktreeCheckout(root, marks);

        const first = yield* bootBrain({ dataDir });
        const firstDevice = yield* pairDevice(first, "Replay laptop");

        yield* openProject(first, firstDevice.token, parent);
        yield* drive(first, log, script);
        yield* ask(first, firstDevice.token, parent.threadId, "Start it.");
        yield* held(marks, "start");
        yield* eventually(
          "the parent to end its turn",
          first.pi.readEntries(parent.threadId),
          (entries) => replied(entries, "Started.") > 0
        );
        yield* idleIn(first, parent.threadId);

        const [child = ThreadId.make("none")] = yield* childrenOf(
          first,
          parent.threadId
        );
        const beforeStart = Option.map(
          yield* recordOf(first, child),
          (thread) => thread.launched
        );

        yield* first.stop;
        yield* release(marks, "start");

        const second = yield* bootBrain({ dataDir });

        yield* drive(second, log, script);
        yield* held(marks, "settle");
        yield* idleIn(second, child);

        const beforeSettlement = settlementsOf(
          yield* second.pi.readEntries(parent.threadId),
          child
        ).length;

        yield* second.stop;
        yield* release(marks, "settle");

        const third = yield* staged({ dataDir });

        yield* drive(third, log, script);
        yield* eventually(
          "the parent to report after both restarts",
          third.pi.readEntries(parent.threadId),
          (entries) => replied(entries, "Replayed and reported.") > 0
        );
        yield* resting(third, child);
        yield* resting(third, parent.threadId);

        const entries = yield* third.pi.readEntries(parent.threadId);
        const childEntries = visible(yield* third.pi.readEntries(child));

        expect({
          beforeStart,
          beforeSettlement,
          children: yield* childrenOf(third, parent.threadId),
          briefs: childEntries.filter(
            (entry) =>
              entry.kind === BRAIN_INPUT_ENTRY_KIND &&
              entryText(entry) === brief
          ).length,
          reports: requestsBy(
            log,
            (seen) => seen.role === "subagent" && answersTool(seen, REPORT_TOOL)
          ).length,
          settlements: settlementsOf(entries, child).map((note) => ({
            outcome: note.outcome,
            check: Option.map(note.check, (check) => check.status),
            summary: summaryText(note),
          })),
          replies: replied(entries, "Replayed and reported."),
          worktree: existsSync(path.join(dataDir, "worktrees", child, "NOTES")),
          slots: yield* freeSlots(third),
        }).toStrictEqual({
          beforeStart: Option.some(false),
          beforeSettlement: 0,
          children: [child],
          briefs: 1,
          reports: 1,
          settlements: [
            {
              outcome: "completed",
              check: Option.some("met"),
              summary: Option.some("Replayed work."),
            },
          ],
          replies: 1,
          worktree: true,
          slots: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "gives a project thread kept without a role its role section and its tools after a reboot, with no refresh",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-kept-");
        const dataDir = path.join(dir, "brain");
        const log: Array<Seen> = [];
        const parent = {
          ...projectIds("kept"),
          title: "Kept",
          root: folder(dir, "project"),
        };

        const before = yield* bootBrain({ dataDir });
        const beforeDevice = yield* pairDevice(before, "Kept laptop");

        yield* openProject(before, beforeDevice.token, parent);
        yield* keptWithoutRole(before, parent.threadId);
        yield* drive(before, log, answerHere);
        yield* ask(before, beforeDevice.token, parent.threadId, "Who are you?");
        yield* eventually(
          "the kept thread to answer",
          before.pi.readEntries(parent.threadId),
          (entries) => replied(entries, "Here.") > 0
        );
        yield* idleIn(before, parent.threadId);
        yield* before.stop;

        const asked = log.length;
        const after = yield* staged({ dataDir });
        const afterDevice = yield* pairDevice(after, "Kept phone");

        yield* drive(after, log, answerHere);
        yield* ask(after, afterDevice.token, parent.threadId, "And now?");
        yield* eventually(
          "the kept thread to answer after the reboot",
          after.pi.readEntries(parent.threadId),
          (entries) => replied(entries, "Here.") > 1
        );

        const told = (seen: Seen | undefined) => ({
          role: seen?.role,
          names: Option.exists(seen?.section ?? Option.none(), (text) =>
            text.includes("You are the project thread for Kept")
          ),
          subagentTools: seen === undefined ? [] : subagentToolsIn(seen),
        });
        expect({
          before: told(log[asked - 1]),
          after: told(log.at(-1)),
          sameThread: Option.isSome(yield* recordOf(after, parent.threadId)),
        }).toStrictEqual({
          before: {
            role: "none",
            names: false,
            subagentTools: [...SUBAGENT_TOOLS].toSorted(),
          },
          after: {
            role: "project",
            names: true,
            subagentTools: DELEGATING_NAMES,
          },
          sameThread: true,
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "lists models as exact specs that subagent_spawn accepts, and the child runs on the one it named",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-models-");
        const brain = yield* staged({
          dataDir: path.join(dir, "brain"),
          fauxProvider: "openai",
          fauxModels: ["faux-main", "faux-side"],
        });
        const device = yield* pairDevice(brain, "Models laptop");
        const log: Array<Seen> = [];
        const main = ModelSpec.make("openai/faux-main");
        const side = ModelSpec.make("openai/faux-side");
        const parent = {
          ...projectIds("models"),
          title: "Models",
          root: folder(dir, "project"),
          model: main,
        };
        const account = AccountId.make("acct-e2e-models");

        yield* brain.access.run(
          Effect.gen(function* () {
            const accounts = yield* ProviderAccount;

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
                availableModels: [main, side],
              })
            );
          })
        );
        yield* openProject(brain, device.token, parent);
        yield* drive(brain, log, (seen) => {
          if (seen.role === "project") {
            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn("Done on side.");
            }

            if (answersTool(seen, MODELS_TOOL)) {
              const listed =
                /- (?<spec>\S*faux-side)/u.exec(
                  resultsOf(seen, MODELS_TOOL)[0]?.text ?? ""
                )?.groups?.spec ?? "none/listed";

              return toolTurn([
                [
                  SUBAGENT_SPAWN_TOOL,
                  { title: "Side", task: "Report on side.", model: listed },
                ],
              ]);
            }

            if (answersTool(seen, SUBAGENT_SPAWN_TOOL)) {
              return textTurn("Started on side.");
            }

            return toolTurn([[MODELS_TOOL, { filter: "side" }]]);
          }

          if (seen.role === "subagent") {
            return answersTool(seen, REPORT_TOOL)
              ? textTurn("Reported.")
              : toolTurn([[REPORT_TOOL, { summary: "Ran on side." }]]);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(brain, device.token, parent.threadId, "Use the side model.");
        yield* eventually(
          "the parent to report the side model's work",
          brain.pi.readEntries(parent.threadId),
          (entries) => replied(entries, "Done on side.") > 0
        );

        const [child = ThreadId.make("none")] = yield* childrenOf(
          brain,
          parent.threadId
        );
        const record = yield* resting(brain, child);
        const listing = requestsBy(log, (seen) =>
          answersTool(seen, MODELS_TOOL)
        ).map((seen) => resultsOf(seen, MODELS_TOOL)[0]?.text ?? "");

        expect({
          listing: listing.map((text) => text.includes(`- ${side}`)),
          spawned: requestsBy(log, (seen) =>
            answersTool(seen, SUBAGENT_SPAWN_TOOL)
          ).map((seen) => resultsOf(seen, SUBAGENT_SPAWN_TOOL)[0]?.isError),
          model: Option.flatMap(record, (thread) => thread.model),
          servedBy: [
            ...new Set(
              requestsBy(log, (seen) => seen.role === "subagent").map(
                (seen) => seen.model
              )
            ),
          ],
          slots: yield* freeSlots(brain),
        }).toStrictEqual({
          listing: [true],
          spawned: [false],
          model: Option.some(side),
          servedBy: [side],
          slots: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );

  it.live(
    "runs an investigation beside a writable subagent: it reads and reports while its write is refused, the other writes, and each settles once",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-delegation-investigation-");
        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Investigation laptop");
        const log: Array<Seen> = [];
        const root = folder(dir, "project");
        const parent = {
          ...projectIds("investigation"),
          title: "Investigation",
          root,
        };
        const investigate = "Investigate NOTES and report its word.";
        const write = "Write OUT with the word done.";
        const finding = "NOTES holds forty-two.";
        const briefed = (seen: Seen, task: string) =>
          talkOf(seen).some((message) => textOf(message).includes(task));

        yield* openProject(brain, device.token, parent);
        yield* drive(brain, log, (seen) => {
          if (seen.role === "project") {
            if (wokenBy(seen, SETTLED_NOTE)) {
              return textTurn(`Noted ${String(notesIn(seen, SETTLED_NOTE))}.`);
            }

            return answersTool(seen, SUBAGENT_SPAWN_TOOL)
              ? textTurn("Started both.")
              : toolTurn([
                  [
                    SUBAGENT_SPAWN_TOOL,
                    { title: "Look", task: investigate, mode: "read-only" },
                  ],
                  [SUBAGENT_SPAWN_TOOL, { title: "Write", task: write }],
                ]);
          }

          if (seen.role === "subagent" && briefed(seen, investigate)) {
            if (answersTool(seen, REPORT_TOOL)) {
              return textTurn("Reported.");
            }

            if (answersTool(seen, READ_FILE)) {
              return toolTurn([[REPORT_TOOL, { summary: finding }]]);
            }

            return answersTool(seen, WRITE_FILE)
              ? toolTurn([[READ_FILE, { path: "NOTES" }]])
              : toolTurn([[WRITE_FILE, { path: "SEEN", content: "x" }]]);
          }

          if (seen.role === "subagent" && briefed(seen, write)) {
            if (answersTool(seen, REPORT_TOOL)) {
              return textTurn("Reported.");
            }

            return answersTool(seen, WRITE_FILE)
              ? toolTurn([[REPORT_TOOL, { summary: "OUT written." }]])
              : toolTurn([[WRITE_FILE, { path: "OUT", content: "done" }]]);
          }

          return textTurn(UNSCRIPTED);
        });
        yield* ask(brain, device.token, parent.threadId, "Start both.");
        yield* eventually(
          "the parent to have read both settlements",
          brain.pi.readEntries(parent.threadId),
          (entries) => settlementsOf(entries).length === 2
        );

        const children = yield* childrenOf(brain, parent.threadId);
        const rested = yield* Effect.forEach(children, (child) =>
          resting(brain, child)
        );

        yield* resting(brain, parent.threadId);

        const entries = yield* brain.pi.readEntries(parent.threadId);
        const recordTitled = (title: string) =>
          rested
            .flatMap((record) => Option.toArray(record))
            .find((thread) => Option.contains(thread.title, title));
        const looked = recordTitled("Look");
        const wrote = recordTitled("Write");
        const investigation = requestsBy(
          log,
          (seen) => seen.role === "subagent" && briefed(seen, investigate)
        );
        const [refusedWrite] = investigation.flatMap((seen) =>
          resultsOf(seen, WRITE_FILE)
        );
        const wakeReads = requestsBy(
          log,
          (seen) => seen.role === "project" && wokenBy(seen, SETTLED_NOTE)
        ).map((seen) => notesIn(seen, SETTLED_NOTE));

        expect({
          modes: [looked, wrote].map((thread) =>
            thread === undefined
              ? undefined
              : [thread.modeCeiling, thread.permissions.mode]
          ),
          firstRequestReadOnly: investigation[0]?.readOnly,
          everyRequestReadOnly: investigation.every((seen) => seen.readOnly),
          writerReadOnly: requestsBy(
            log,
            (seen) => seen.role === "subagent" && briefed(seen, write)
          ).some((seen) => seen.readOnly),
          refusedWrite: {
            isError: refusedWrite?.isError,
            readOnly: refusedWrite?.text.includes("This thread is read only"),
          },
          seen: existsSync(path.join(root, "SEEN")),
          out: readFileSync(path.join(root, "OUT"), "utf-8"),
          settlements: settlementsOf(entries)
            .map((note) => Option.getOrElse(summaryText(note), () => ""))
            .toSorted((left, right) => left.localeCompare(right)),
          perChild: children.map(
            (child) => settlementsOf(entries, child).length
          ),
          wakeReads: {
            last: wakeReads.at(-1),
            eachReadsNew: wakeReads.every(
              (count, index) => count > (wakeReads[index - 1] ?? 0)
            ),
          },
          approvals: Option.map(
            yield* detailOf(brain, parent.threadId),
            (detail) =>
              detail.approvals.length + detail.descendantRequests.length
          ),
          slots: yield* freeSlots(brain),
        }).toStrictEqual({
          modes: [
            ["read-only", "read-only"],
            ["full-access", "full-access"],
          ],
          firstRequestReadOnly: true,
          everyRequestReadOnly: true,
          writerReadOnly: false,
          refusedWrite: { isError: true, readOnly: true },
          seen: false,
          out: "done",
          settlements: [finding, "OUT written."],
          perChild: [1, 1],
          wakeReads: { last: 2, eachReadsNew: true },
          approvals: Option.some(0),
          slots: [],
        });
      }).pipe(Effect.scoped),
    DELEGATION_LIMIT
  );
});
