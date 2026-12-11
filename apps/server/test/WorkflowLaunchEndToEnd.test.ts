import { once } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { WorkflowRecord } from "@cairn/domain/aggregates/Workflow";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { ApprovalId, WorkflowId } from "@cairn/domain/Ids";
import {
  WORKFLOW_PLAN_TOOL,
  WORKFLOW_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import { ThreadDetailView } from "@cairn/domain/views/ThreadDetailView";
import { WorkflowStepsView } from "@cairn/domain/views/WorkflowStepsView";
import type { WorkflowStep } from "@cairn/domain/views/WorkflowStepsView";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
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
  pairDevice,
  postJson,
  FAUX_MODEL,
  textTurn,
  toolTurn,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain, BrainOptions } from "./EndToEndKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const LAUNCH_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 200;

const CODEMODE_TOOL = "codemode";

const PART_ONE = "Survey part one of the repository.";

const PART_TWO = "Survey part two of the repository.";

const SCRIPT = `export const meta = { name: "survey" };
phase("Look");
const first = await agent(${JSON.stringify(PART_ONE)}, { label: "One" });
const second = await agent(${JSON.stringify(PART_TWO)}, { label: "Two" });
return { first, second };`;

const PLAN = {
  name: "Survey",
  description: "Survey the repository in two nodes.",
  script: SCRIPT,
};

const RAN = "The workflow ran.";

const NOT_LAUNCHED = "The workflow was not launched.";

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

type SeenRole = "project" | "node" | "other";

interface Seen {
  readonly role: SeenRole;
  readonly messages: ReadonlyArray<Message>;
  readonly signal: Option.Option<AbortSignal>;
}

type Script = (seen: Seen) => AssistantMessage | Promise<AssistantMessage>;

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

const projectTurn = (seen: Seen): AssistantMessage => {
  if (Option.isSome(lastResultOf(seen, WORKFLOW_STATUS_TOOL))) {
    return textTurn(RAN);
  }

  if (Option.isSome(lastResultOf(seen, CODEMODE_TOOL))) {
    return toolTurn([[WORKFLOW_STATUS_TOOL, {}]]);
  }

  return Option.match(lastResultOf(seen, WORKFLOW_PLAN_TOOL), {
    onNone: () => toolTurn([[WORKFLOW_PLAN_TOOL, PLAN]]),
    onSome: (text) =>
      text.startsWith("Go:")
        ? toolTurn([[CODEMODE_TOOL, { code: SCRIPT }]])
        : textTurn(NOT_LAUNCHED),
  });
};

const nodeTurn =
  (partTwo: Script): Script =>
  async (seen) => {
    if (briefOf(seen).includes(PART_ONE)) {
      return textTurn("Part one found.");
    }

    return briefOf(seen).includes(PART_TWO)
      ? await partTwo(seen)
      : textTurn("Nothing was scripted.");
  };

const scriptWith =
  (partTwo: Script): Script =>
  async (seen) => {
    if (seen.role === "project") {
      return projectTurn(seen);
    }

    return seen.role === "node"
      ? await nodeTurn(partTwo)(seen)
      : textTurn("Nothing was scripted.");
  };

const partTwoFound: Script = () => textTurn("Part two found.");

const staged = (options: BrainOptions) =>
  Effect.acquireRelease(bootBrain(options), (brain) => brain.stop);

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

const ids = (name: string) => ({
  projectId: ProjectId.make(`p-launch-${name}`),
  threadId: ThreadId.make(`t-launch-${name}`),
});

const openProject = (
  brain: Brain,
  token: string,
  project: ReturnType<typeof ids>,
  root: string
) =>
  withApi(brain, token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId: project.projectId,
        title: Title.make("Launch"),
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
            workspace: projectCheckout,
            modeCeiling: "full-access",
            permissions: { mode: "full-access", allow: [] },
            budget: NO_LIMIT_BUDGET,
          },
        },
        { consistency: "strong" }
      );
    })
  ).pipe(Effect.andThen(idleIn(brain, project.threadId)));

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

const onlyWorkflow = (
  steps: ReadonlyArray<WorkflowStep>
): Option.Option<WorkflowRecord> =>
  steps.length === 1
    ? Option.fromUndefinedOr(steps[0]?.workflow)
    : Option.none();

const workflowWhen = (
  brain: Brain,
  threadId: ThreadId,
  what: string,
  ready: (workflow: WorkflowRecord) => boolean
) =>
  eventually(what, stepsOf(brain, threadId), (steps) =>
    Option.exists(onlyWorkflow(steps), ready)
  ).pipe(
    Effect.map((steps) => ({
      workflowId: steps[0]?.workflowId,
      workflow: Option.getOrThrow(onlyWorkflow(steps)),
    }))
  );

const launchApprovalsOf = (brain: Brain, threadId: ThreadId) =>
  brain.access.run(
    Effect.gen(function* () {
      const details = yield* ThreadDetailView;
      const detail = yield* details.get(Thread.ref(threadId));

      return Option.match(detail, {
        onNone: () => [],
        onSome: (found) =>
          found.approvals
            .filter((line) => line.approval.kind === "workflow_launch")
            .map((line) => ({
              approvalId: line.approvalId,
              status: line.approval.status,
            })),
      });
    })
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

const answerLaunch = (
  brain: Brain,
  token: string,
  approvalId: ApprovalId,
  workflowId: WorkflowId
) =>
  withApi(brain, token, (api) =>
    api.AnswerWorkflowLaunch(
      {
        approvalId,
        workflowId,
        decision: "go",
        note: Option.none(),
        budget: Option.none(),
        decider: Option.none(),
      },
      { consistency: "strong" }
    )
  );

const repliesOf = (brain: Brain, threadId: ThreadId) =>
  Effect.map(brain.pi.readEntries(threadId), (entries) =>
    entries.flatMap((entry) =>
      (entry.model ?? []).flatMap((message) =>
        message.role === "assistant" ? [textOf(message)] : []
      )
    )
  );

const statusTexts = (log: ReadonlyArray<Seen>): ReadonlyArray<string> => [
  ...new Set(
    log.flatMap((seen) =>
      Option.toArray(lastResultOf(seen, WORKFLOW_STATUS_TOOL))
    )
  ),
];

const nodeRequests = (log: ReadonlyArray<Seen>, part: string): number =>
  log.filter((seen) => seen.role === "node" && briefOf(seen).includes(part))
    .length;

const childOfNode = (workflow: WorkflowRecord, label: string) =>
  Option.flatMap(
    Option.fromUndefinedOr(workflow.nodes.find((node) => node.label === label)),
    (node) => node.childThreadId
  );

const nodeIs = (label: string, status: string) => (workflow: WorkflowRecord) =>
  workflow.nodes.some((node) => node.label === label && node.status === status);

describe("workflow launch", () => {
  it.live(
    "proposes with workflow_plan, runs the script on Go with one child per node, and Stop ends the live node",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-launch-go-");
        const root = path.join(dir, "project");
        const project = ids("go");
        const log: Array<Seen> = [];

        mkdirSync(root);

        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Launch laptop");

        yield* openProject(brain, device.token, project, root);
        yield* drive(brain, log, scriptWith(untilAborted));
        yield* ask(brain, device.token, project.threadId, "Survey it.");

        const proposed = yield* workflowWhen(
          brain,
          project.threadId,
          "the workflow to be proposed",
          (workflow) => workflow.status === "proposed"
        );
        const asked = yield* eventually(
          "the launch approval to be asked",
          launchApprovalsOf(brain, project.threadId),
          (lines) => lines.length > 0
        );
        const workflowId = Option.getOrThrow(
          Option.fromUndefinedOr(proposed.workflowId)
        );
        const proposingRun = Option.flatMap(
          yield* recordOf(brain, project.threadId),
          (thread) => thread.run.runId
        );

        yield* answerLaunch(
          brain,
          device.token,
          proposed.workflow.approvalId,
          workflowId
        );

        const live = yield* workflowWhen(
          brain,
          project.threadId,
          "the second node to run on its own child",
          (workflow) =>
            nodeIs("One", "done")(workflow) &&
            nodeIs("Two", "running")(workflow)
        );
        const secondChild = Option.getOrThrow(
          childOfNode(live.workflow, "Two")
        );

        yield* eventually(
          "the second node's child to ask its model",
          Effect.sync(() => nodeRequests(log, PART_TWO)),
          (count) => count > 0
        );
        yield* withApi(brain, device.token, (api) =>
          api.StopWorkflow({ workflowId }, { consistency: "strong" })
        );

        const stoppedChild = yield* eventually(
          "the live node's child to be stopped",
          recordOf(brain, secondChild),
          (record) => Option.exists(record, (thread) => thread.stopRequested)
        );
        const stopped = yield* workflowWhen(
          brain,
          project.threadId,
          "the workflow to be stopped",
          (workflow) => workflow.status === "stopped"
        );

        yield* idleIn(brain, project.threadId);

        expect({
          proposed: {
            name: proposed.workflow.name,
            launchRun: Option.contains(
              proposingRun,
              proposed.workflow.launchRunId
            ),
            models: proposed.workflow.envelope.models,
            modes: proposed.workflow.envelope.modes,
            maxNodes: proposed.workflow.envelope.maxNodes,
          },
          asked: asked.map((line) => [line.approvalId, line.status]),
          firstChild: Option.map(
            childOfNode(live.workflow, "One"),
            (child) => child !== secondChild
          ),
          lineage: Option.map(
            Option.flatMap(stoppedChild, (thread) => thread.lineage),
            (line) => [line.parentThreadId, line.relation]
          ),
          nodes: stopped.workflow.nodes.map((node) => node.label),
          phases: stopped.workflow.phases,
          requests: [nodeRequests(log, PART_ONE), nodeRequests(log, PART_TWO)],
        }).toStrictEqual({
          proposed: {
            name: "Survey",
            launchRun: true,
            models: [{ spec: FAUX_MODEL, write: true }],
            modes: ["full-access"],
            maxNodes: 10,
          },
          asked: [[proposed.workflow.approvalId, "pending"]],
          firstChild: Option.some(true),
          lineage: Option.some([project.threadId, "workflow_node"]),
          nodes: ["One", "Two"],
          phases: ["Look"],
          requests: [1, 1],
        });
      }).pipe(Effect.scoped),
    LAUNCH_LIMIT
  );

  it.live(
    "resumes the script after a restart during a node, settling the cut node stopped without running a finished node again",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-launch-restart-");
        const dataDir = path.join(dir, "brain");
        const root = path.join(dir, "project");
        const project = ids("restart");
        const log: Array<Seen> = [];

        mkdirSync(root);

        const first = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(first, "Restart laptop");

        yield* openProject(first, device.token, project, root);
        yield* drive(first, log, scriptWith(untilAborted));
        yield* ask(first, device.token, project.threadId, "Survey it.");

        const proposed = yield* workflowWhen(
          first,
          project.threadId,
          "the workflow to be proposed",
          (workflow) => workflow.status === "proposed"
        );
        const workflowId = Option.getOrThrow(
          Option.fromUndefinedOr(proposed.workflowId)
        );

        yield* answerLaunch(
          first,
          device.token,
          proposed.workflow.approvalId,
          workflowId
        );
        yield* workflowWhen(
          first,
          project.threadId,
          "the second node to start",
          (workflow) =>
            nodeIs("One", "done")(workflow) &&
            nodeIs("Two", "running")(workflow)
        );
        yield* eventually(
          "the second node's child to ask its model",
          Effect.sync(() => nodeRequests(log, PART_TWO)),
          (count) => count > 0
        );
        yield* first.stop;

        const second = yield* staged({ dataDir });

        yield* drive(second, log, scriptWith(partTwoFound));

        yield* eventually(
          "the parent to report the finished workflow",
          repliesOf(second, project.threadId),
          (replies) => replies.includes(RAN)
        );

        const finished = yield* workflowWhen(
          second,
          project.threadId,
          "the workflow to finish",
          (workflow) => workflow.status === "finished"
        );

        yield* idleIn(second, project.threadId);

        const nodeLines = finished.workflow.nodes.map(
          (node) =>
            `  - ${node.nodeId} ${node.label}: ${node.status} (thread ${Option.getOrThrow(node.childThreadId)})`
        );

        expect({
          nodes: finished.workflow.nodes.map((node) => [
            node.label,
            node.status,
          ]),
          requests: [nodeRequests(log, PART_ONE), nodeRequests(log, PART_TWO)],
          ran: (yield* repliesOf(second, project.threadId)).filter(
            (reply) => reply === RAN
          ).length,
          status: statusTexts(log),
        }).toStrictEqual({
          nodes: [
            ["One", "done"],
            ["Two", "stopped"],
          ],
          requests: [1, 1],
          ran: 1,
          status: [
            [
              `${workflowId} Survey: finished, 2 nodes (0 live), ${String(finished.workflow.spent.tokens)} tokens spent. Phases: Look (done).`,
              ...nodeLines,
            ].join("\n"),
          ],
        });
      }).pipe(Effect.scoped),
    LAUNCH_LIMIT
  );

  it.live(
    "records the workflow stopped and stops the live node's child when the user stops the thread during a node",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-launch-thread-stop-");
        const root = path.join(dir, "project");
        const project = ids("thread-stop");
        const log: Array<Seen> = [];

        mkdirSync(root);

        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Thread stop laptop");

        yield* openProject(brain, device.token, project, root);
        yield* drive(brain, log, scriptWith(untilAborted));
        yield* ask(brain, device.token, project.threadId, "Survey it.");

        const proposed = yield* workflowWhen(
          brain,
          project.threadId,
          "the workflow to be proposed",
          (workflow) => workflow.status === "proposed"
        );
        const workflowId = Option.getOrThrow(
          Option.fromUndefinedOr(proposed.workflowId)
        );

        yield* answerLaunch(
          brain,
          device.token,
          proposed.workflow.approvalId,
          workflowId
        );

        const live = yield* workflowWhen(
          brain,
          project.threadId,
          "the second node to run on its own child",
          (workflow) =>
            nodeIs("One", "done")(workflow) &&
            nodeIs("Two", "running")(workflow)
        );
        const secondChild = Option.getOrThrow(
          childOfNode(live.workflow, "Two")
        );

        yield* eventually(
          "the second node's child to ask its model",
          Effect.sync(() => nodeRequests(log, PART_TWO)),
          (count) => count > 0
        );
        yield* withApi(brain, device.token, (api) =>
          api.RequestStop(
            { threadId: project.threadId, subagents: "keep" },
            { consistency: "strong" }
          )
        );

        const ended = yield* workflowWhen(
          brain,
          project.threadId,
          "the workflow to end",
          (workflow) =>
            workflow.status === "finished" ||
            workflow.status === "failed" ||
            workflow.status === "stopped"
        );
        const child = yield* eventually(
          "the live node's child to be stopped",
          recordOf(brain, secondChild),
          (record) => Option.exists(record, (thread) => thread.stopRequested)
        );

        yield* idleIn(brain, project.threadId);

        expect({
          status: ended.workflow.status,
          nodes: ended.workflow.nodes.map((node) => [node.label, node.status]),
          childStopped: Option.map(child, (thread) => thread.stopRequested),
          statusCalls: statusTexts(log).length,
        }).toStrictEqual({
          status: "stopped",
          nodes: [
            ["One", "done"],
            ["Two", "stopped"],
          ],
          childStopped: Option.some(true),
          statusCalls: 0,
        });
      }).pipe(Effect.scoped),
    LAUNCH_LIMIT
  );

  it.live(
    "declines the workflow and cancels its card when the run ends before Go",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-launch-stop-");
        const root = path.join(dir, "project");
        const project = ids("stop");
        const log: Array<Seen> = [];

        mkdirSync(root);

        const brain = yield* staged({ dataDir: path.join(dir, "brain") });
        const device = yield* pairDevice(brain, "Stop laptop");

        yield* openProject(brain, device.token, project, root);
        yield* drive(brain, log, scriptWith(partTwoFound));
        yield* ask(brain, device.token, project.threadId, "Survey it.");

        const proposed = yield* workflowWhen(
          brain,
          project.threadId,
          "the workflow to be proposed",
          (workflow) => workflow.status === "proposed"
        );

        yield* eventually(
          "the launch approval to be asked",
          launchApprovalsOf(brain, project.threadId),
          (lines) => lines.length > 0
        );
        yield* withApi(brain, device.token, (api) =>
          api.RequestStop(
            { threadId: project.threadId, subagents: "keep" },
            { consistency: "strong" }
          )
        );

        const declined = yield* workflowWhen(
          brain,
          project.threadId,
          "the workflow to be declined",
          (workflow) => workflow.status === "declined"
        );
        const cards = yield* eventually(
          "the launch approval to leave the thread's requests",
          launchApprovalsOf(brain, project.threadId),
          (lines) =>
            lines.length > 0 && lines.every((line) => line.status !== "pending")
        );

        yield* idleIn(brain, project.threadId);

        expect({
          approvalId: declined.workflow.approvalId,
          reason: declined.workflow.declineReason,
          cards: cards.map((line) => line.status),
          codemode: log.some((seen) =>
            Option.isSome(lastResultOf(seen, CODEMODE_TOOL))
          ),
          nodes: declined.workflow.nodes.length,
        }).toStrictEqual({
          approvalId: proposed.workflow.approvalId,
          reason: Option.some("run_stopped"),
          cards: ["cancelled"],
          codemode: false,
          nodes: 0,
        });
      }).pipe(Effect.scoped),
    LAUNCH_LIMIT
  );
});
