import { mkdirSync } from "node:fs";
import path from "node:path";

import { Thread } from "@cairn/domain/aggregates/Thread";
import type { WorkflowNode } from "@cairn/domain/aggregates/Workflow";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import {
  SUBMIT_RESULT_TOOL,
  WORKFLOW_PLAN_TOOL,
  WORKFLOW_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import { WorkflowStepsView } from "@cairn/domain/views/WorkflowStepsView";
import type { WorkflowStep } from "@cairn/domain/views/WorkflowStepsView";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
import {
  conversationUsageOf,
  receiptOfUsage,
} from "@cairn/harness/pi/RunSettlement";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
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

const RESULTS_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 200;

const CODEMODE_TOOL = "codemode";

const COUNT = "Count the files in the folder.";

const REMEMBER = "Remember the word heron.";

const RECALL = "Which word did you remember?";

const FINISHED = "The workflow finished.";

const COUNTED_SCHEMA = {
  type: "object",
  properties: { files: { type: "integer" } },
  required: ["files"],
};

const countScript = `export const meta = { name: "count" };
const found = await agent(${JSON.stringify(COUNT)}, { label: "Count", returns: ${JSON.stringify(COUNTED_SCHEMA)} });
return { found };`;

const resumeScript = `export const meta = { name: "recall" };
const first = await agent.try(${JSON.stringify(REMEMBER)}, { label: "Remember" });
const second = first.node === null ? null : await agent(${JSON.stringify(RECALL)}, { label: "Recall", resume: first.node });
return { first: first.value, second };`;

const failedResumeScript = `export const meta = { name: "retry" };
const first = await agent.try(${JSON.stringify(REMEMBER)}, { label: "Remember", returns: ${JSON.stringify(COUNTED_SCHEMA)} });
const second = first.node === null ? null : await agent(${JSON.stringify(RECALL)}, { label: "Recall", resume: first.node });
return { first: first.status, second };`;

type SeenRole = "project" | "node" | "other";

interface Seen {
  readonly role: SeenRole;
  readonly messages: ReadonlyArray<Message>;
}

const roleOf = (messages: ReadonlyArray<Message>): SeenRole => {
  const section =
    getCurrentSystemMessage(messages)?.sections?.[ROLE_SECTION] ?? "";

  if (section.includes("You are the project thread for ")) {
    return "project";
  }

  return section.includes("You are a workflow node in Cairn")
    ? "node"
    : "other";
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

const lastResultOf = (seen: Seen, tool: string): Option.Option<string> =>
  Option.flatMap(Option.fromUndefinedOr(talkOf(seen).at(-1)), (message) =>
    message.role === "toolResult" && message.toolName === tool
      ? Option.some(textOf(message))
      : Option.none()
  );

const briefOf = (seen: Seen): string =>
  talkOf(seen)
    .filter((message) => message.role === "user")
    .map(textOf)
    .join("\n");

const projectTurn =
  (script: string) =>
  (seen: Seen): AssistantMessage => {
    if (Option.isSome(lastResultOf(seen, WORKFLOW_STATUS_TOOL))) {
      return textTurn(FINISHED);
    }

    if (Option.isSome(lastResultOf(seen, CODEMODE_TOOL))) {
      return toolTurn([[WORKFLOW_STATUS_TOOL, {}]]);
    }

    return Option.match(lastResultOf(seen, WORKFLOW_PLAN_TOOL), {
      onNone: () =>
        toolTurn([
          [
            WORKFLOW_PLAN_TOOL,
            {
              name: "Results",
              description: "Run nodes that hand back results.",
              script,
            },
          ],
        ]),
      onSome: (text) =>
        text.startsWith("Go")
          ? toolTurn([[CODEMODE_TOOL, { code: script }]])
          : textTurn("The workflow was not launched."),
    });
  };

const submitted = (result: Schema.Json): AssistantMessage =>
  toolTurn([[SUBMIT_RESULT_TOOL, { result, divergence: "None" }]]);

const rejectionsIn = (seen: Seen): number =>
  talkOf(seen).filter(
    (message) =>
      message.role === "toolResult" &&
      message.toolName === SUBMIT_RESULT_TOOL &&
      textOf(message).startsWith("submit_result rejected")
  ).length;

const countingNode =
  (answers: ReadonlyArray<Schema.Json>) =>
  (seen: Seen): AssistantMessage => {
    const result = lastResultOf(seen, SUBMIT_RESULT_TOOL);

    if (
      Option.isSome(result) &&
      !result.value.startsWith("submit_result rejected")
    ) {
      return textTurn("Counted.");
    }

    const next = answers[rejectionsIn(seen)];

    return next === undefined ? textTurn("Counted.") : submitted(next);
  };

const recallingNode = (seen: Seen): AssistantMessage => {
  const brief = briefOf(seen);

  if (brief.includes(RECALL)) {
    return textTurn(brief.includes(REMEMBER) ? "heron" : "nothing");
  }

  return textTurn("Remembered.");
};

const drive = (
  brain: Brain,
  log: Array<Seen>,
  script: string,
  node: (seen: Seen) => AssistantMessage
) =>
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

            if (seen.role === "project") {
              return projectTurn(script)(seen);
            }

            return seen.role === "node"
              ? node(seen)
              : textTurn("Nothing was scripted.");
          }
        )
      );
    });
  });

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

const ids = (name: string) => ({
  projectId: ProjectId.make(`p-results-${name}`),
  threadId: ThreadId.make(`t-results-${name}`),
});

type Project = ReturnType<typeof ids>;

const idleIn = (brain: Brain, threadId: ThreadId) =>
  eventually(
    `${threadId} to go idle in the harness`,
    brain.pi.waitForIdle(threadId).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    ),
    (idle) => idle
  );

const openProject = (
  brain: Brain,
  token: string,
  project: Project,
  root: string
) =>
  withApi(brain, token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId: project.projectId,
        title: Title.make("Results"),
        root,
        isScratch: false,
      });
      yield* api.LaunchProjectThread(
        {
          threadId: project.threadId,
          projectId: project.projectId,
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
  ).pipe(Effect.andThen(idleIn(brain, project.threadId)));

const send = (brain: Brain, token: string, threadId: ThreadId, text: string) =>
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

const stepsOf = (brain: Brain, threadId: ThreadId) =>
  brain.access.run(
    Effect.gen(function* () {
      const steps = yield* WorkflowStepsView;
      const found = yield* steps.get(Thread.ref(threadId));

      return Option.match(found, {
        onNone: (): ReadonlyArray<WorkflowStep> => [],
        onSome: (view) => view.workflows,
      });
    })
  );

const workflowWhen = (
  brain: Brain,
  threadId: ThreadId,
  what: string,
  ready: (step: WorkflowStep) => boolean
) =>
  eventually(what, stepsOf(brain, threadId), (steps) => steps.some(ready)).pipe(
    Effect.map((steps) =>
      Option.getOrThrow(Option.fromUndefinedOr(steps.find(ready)))
    )
  );

const scriptResult = (log: ReadonlyArray<Seen>) =>
  eventually(
    "the script's result to reach the project thread's model",
    Effect.sync(() =>
      log.flatMap((seen) => Option.toArray(lastResultOf(seen, CODEMODE_TOOL)))
    ),
    (results) => results.length > 0
  ).pipe(Effect.map((results) => results[0] ?? ""));

const decodeReturned = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

const returnedOf = (text: string): Option.Option<Record<string, Schema.Json>> =>
  Option.firstSomeOf(
    [text, ...text.split("\n")].map((line) => decodeReturned(line.trim()))
  );

const runWorkflow = (
  name: string,
  script: string,
  node: (seen: Seen) => AssistantMessage
) =>
  Effect.gen(function* () {
    const dir = yield* tempDir(`cairn-e2e-node-results-${name}-`);
    const root = path.join(dir, "project");
    const project = ids(name);
    const log: Array<Seen> = [];

    mkdirSync(root);

    const brain = yield* Effect.acquireRelease(
      bootBrain({ dataDir: path.join(dir, "brain") }),
      (booted) => booted.stop
    );
    const device = yield* pairDevice(brain, "Results laptop");

    yield* openProject(brain, device.token, project, root);
    yield* drive(brain, log, script, node);
    yield* send(brain, device.token, project.threadId, "Run it.");

    const proposed = yield* workflowWhen(
      brain,
      project.threadId,
      "the workflow to be proposed",
      (step) => step.workflow.status === "proposed"
    );

    yield* withApi(brain, device.token, (api) =>
      api.AnswerWorkflowLaunch(
        {
          approvalId: proposed.workflow.approvalId,
          workflowId: proposed.workflowId,
          decision: "go",
          note: Option.none(),
          budget: Option.none(),
          decider: Option.none(),
        },
        { consistency: "strong" }
      )
    );

    const returned = returnedOf(yield* scriptResult(log));

    yield* idleIn(brain, project.threadId);

    const finished = yield* workflowWhen(
      brain,
      project.threadId,
      "the workflow to finish",
      (step) =>
        step.workflowId === proposed.workflowId &&
        step.workflow.status !== "proposed" &&
        step.workflow.status !== "approved" &&
        step.workflow.status !== "running"
    );

    return { brain, log, returned, nodes: finished.workflow.nodes };
  });

const nodeLog = (log: ReadonlyArray<Seen>) =>
  log.filter((seen) => seen.role === "node");

const statusesOf = (nodes: ReadonlyArray<WorkflowNode>) =>
  nodes.map((node) => node.status);

describe("a workflow node's result", () => {
  it.live(
    "hands the script the value its node submitted against the returns schema",
    () =>
      Effect.gen(function* () {
        const run = yield* runWorkflow(
          "fits",
          countScript,
          countingNode([{ files: 3 }])
        );

        expect({
          returned: run.returned,
          statuses: statusesOf(run.nodes),
          rejections: Math.max(0, ...nodeLog(run.log).map(rejectionsIn)),
        }).toStrictEqual({
          returned: Option.some({ found: { files: 3 } }),
          statuses: ["done"],
          rejections: 0,
        });
      }).pipe(Effect.scoped),
    RESULTS_LIMIT
  );

  it.live(
    "asks the node again once when its value does not fit, and hands the script the corrected value",
    () =>
      Effect.gen(function* () {
        const run = yield* runWorkflow(
          "corrected",
          countScript,
          countingNode([{ files: "three" }, { files: 3 }])
        );

        expect({
          returned: run.returned,
          statuses: statusesOf(run.nodes),
          rejections: Math.max(0, ...nodeLog(run.log).map(rejectionsIn)),
        }).toStrictEqual({
          returned: Option.some({ found: { files: 3 } }),
          statuses: ["done"],
          rejections: 1,
        });
      }).pipe(Effect.scoped),
    RESULTS_LIMIT
  );

  it.live(
    "hands the script null once the node's second value does not fit either",
    () =>
      Effect.gen(function* () {
        const run = yield* runWorkflow(
          "misfit",
          countScript,
          countingNode([{ files: "three" }, { files: "many" }, { files: 3 }])
        );

        expect({
          returned: run.returned,
          statuses: statusesOf(run.nodes),
          rejections: Math.max(0, ...nodeLog(run.log).map(rejectionsIn)),
        }).toStrictEqual({
          returned: Option.some({ found: null }),
          statuses: ["failed"],
          rejections: 2,
        });
      }).pipe(Effect.scoped),
    RESULTS_LIMIT
  );
});

describe("a resumed workflow node", () => {
  it.live(
    "continues a settled node's thread with its whole context, in a thread and under a receipt of its own",
    () =>
      Effect.gen(function* () {
        const run = yield* runWorkflow("resume", resumeScript, recallingNode);
        const [first, second] = run.nodes;
        const children = [first, second].flatMap((node) =>
          node === undefined ? [] : Option.toArray(node.childThreadId)
        );
        const used = yield* Effect.forEach(children, (childId) =>
          run.brain.pi
            .readEntries(childId)
            .pipe(
              Effect.map(
                (entries) => receiptOfUsage(conversationUsageOf(entries)).tokens
              )
            )
        );
        const recalls = nodeLog(run.log).filter((seen) =>
          briefOf(seen).includes(RECALL)
        );

        expect({
          returned: run.returned,
          statuses: statusesOf(run.nodes),
          distinctChildren: new Set(children).size,
          recallSawTheEarlierBrief: recalls.map((seen) =>
            briefOf(seen).includes(REMEMBER)
          ),
          firstSpent: first?.spent.tokens,
          secondSpent: second?.spent.tokens,
        }).toStrictEqual({
          returned: Option.some({ first: "Remembered.", second: "heron" }),
          statuses: ["done", "done"],
          distinctChildren: 2,
          recallSawTheEarlierBrief: [true],
          firstSpent: used[0],
          secondSpent: (used[1] ?? 0) - (used[0] ?? 0),
        });
        expect(second?.spent.tokens ?? 0).toBeGreaterThan(0);
      }).pipe(Effect.scoped),
    RESULTS_LIMIT
  );

  it.live(
    "continues a node that failed, named by the id agent.try() gave for it",
    () =>
      Effect.gen(function* () {
        const run = yield* runWorkflow(
          "resume-failed",
          failedResumeScript,
          recallingNode
        );

        expect({
          returned: run.returned,
          statuses: statusesOf(run.nodes),
        }).toStrictEqual({
          returned: Option.some({ first: "failed", second: "heron" }),
          statuses: ["failed", "done"],
        });
      }).pipe(Effect.scoped),
    RESULTS_LIMIT
  );
});
