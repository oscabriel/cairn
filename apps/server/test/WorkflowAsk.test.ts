import { mkdirSync } from "node:fs";
import path from "node:path";

import { Approval } from "@cairn/domain/aggregates/Approval";
import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { Thread } from "@cairn/domain/aggregates/Thread";
import type { WorkflowRecord } from "@cairn/domain/aggregates/Workflow";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { ApprovalId, WorkflowId } from "@cairn/domain/Ids";
import {
  WORKFLOW_PLAN_TOOL,
  WORKFLOW_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { LaunchDecision, QuestionDecision } from "@cairn/domain/Types";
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
import { DateTime, Effect, Option, Predicate, Schema } from "effect";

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

const ASK_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 200;

const CODEMODE_TOOL = "codemode";

const QUESTION = "Which branch should the release go out from?";

const CHOICES = ["main", "release"];

const ANSWERED = "Release prepared.";

const NOT_LAUNCHED = "The workflow was not launched.";

const PREPARE = "Prepare the branch ";

const scriptOf = (
  timeoutMinutes: number | null,
  reasonRequired: ReadonlyArray<string> = []
) =>
  `export const meta = { name: "release" };
phase("Ask");
const picked = await ask({ question: ${JSON.stringify(QUESTION)}, choices: ${JSON.stringify(CHOICES)}, reasonRequired: ${JSON.stringify(reasonRequired)}, timeoutMinutes: ${String(timeoutMinutes)} });
const prepared = await agent(${JSON.stringify(PREPARE)} + (picked === null ? "none" : picked.text) + ".", { label: "Prepare" });
return { picked, prepared };`;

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
      return textTurn(ANSWERED);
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
              name: "Release",
              description: "Ask which branch, then prepare it.",
              script,
            },
          ],
        ]),
      onSome: (text) =>
        text.startsWith("Go")
          ? toolTurn([[CODEMODE_TOOL, { code: script }]])
          : textTurn(NOT_LAUNCHED),
    });
  };

const nodeTurn = (seen: Seen): AssistantMessage =>
  briefOf(seen).includes(PREPARE)
    ? textTurn("Branch prepared.")
    : textTurn("Nothing was scripted.");

const drive = (brain: Brain, log: Array<Seen>, script: string) =>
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
              ? nodeTurn(seen)
              : textTurn("Nothing was scripted.");
          }
        )
      );
    });
  });

const staged = (dataDir: string) =>
  Effect.acquireRelease(bootBrain({ dataDir }), (brain) => brain.stop);

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

const ids = (name: string) => ({
  projectId: ProjectId.make(`p-ask-${name}`),
  threadId: ThreadId.make(`t-ask-${name}`),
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
        title: Title.make("Release"),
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
  ready: (workflow: WorkflowRecord) => boolean
) =>
  eventually(what, stepsOf(brain, threadId), (steps) =>
    steps.some((step) => ready(step.workflow))
  ).pipe(
    Effect.map((steps) =>
      Option.getOrThrow(
        Option.fromUndefinedOr(steps.find((step) => ready(step.workflow)))
      )
    )
  );

const questionsOf = (brain: Brain, threadId: ThreadId) =>
  brain.access.run(
    Effect.gen(function* () {
      const details = yield* ThreadDetailView;
      const detail = yield* details.get(Thread.ref(threadId));

      return Option.match(detail, {
        onNone: () => [],
        onSome: (found) =>
          found.approvals
            .filter((line) => line.approval.kind === "question")
            .map((line) => ({
              approvalId: line.approvalId,
              approval: line.approval,
            })),
      });
    })
  );

const pendingQuestion = (brain: Brain, threadId: ThreadId) =>
  eventually(
    "the workflow's question to wait on the user",
    questionsOf(brain, threadId),
    (lines) => lines.some((line) => line.approval.status === "pending")
  );

const storedApproval = (brain: Brain, approvalId: ApprovalId) =>
  brain.access.run(
    Effect.gen(function* () {
      const approvals = yield* Approval;
      const state = yield* approvals.get(approvalId);

      return state._tag === "Requested"
        ? Option.some<RequestedApproval>(state)
        : Option.none<RequestedApproval>();
    })
  );

const launch = (
  brain: Brain,
  token: string,
  step: WorkflowStep,
  decision: LaunchDecision
) =>
  withApi(brain, token, (api) =>
    api.AnswerWorkflowLaunch(
      {
        approvalId: step.workflow.approvalId,
        workflowId: step.workflowId,
        decision,
        note: Option.none(),
        budget: Option.none(),
        decider: Option.none(),
      },
      { consistency: "strong" }
    )
  );

const proposeAndLaunch = (
  brain: Brain,
  token: string,
  project: Project,
  decision: LaunchDecision
) =>
  Effect.gen(function* () {
    yield* send(brain, token, project.threadId, "Cut the release.");

    const proposed = yield* workflowWhen(
      brain,
      project.threadId,
      "the workflow to be proposed",
      (workflow) => workflow.status === "proposed"
    );

    yield* launch(brain, token, proposed, decision);

    return proposed.workflowId;
  });

const answer = (
  brain: Brain,
  token: string,
  approvalId: ApprovalId,
  text: string,
  decision: typeof QuestionDecision.Type,
  reason: Option.Option<string> = Option.none()
) =>
  withApi(brain, token, (api) =>
    api.AnswerApproval(
      {
        approvalId,
        answer: {
          _tag: "question",
          decision,
          text,
          reason,
          answers: Option.none(),
        },
        decider: Option.none(),
      },
      { consistency: "strong" }
    )
  );

const scriptResultOf = (log: ReadonlyArray<Seen>) =>
  log.flatMap((seen) => Option.toArray(lastResultOf(seen, CODEMODE_TOOL)));

const scriptResult = (log: ReadonlyArray<Seen>) =>
  eventually(
    "the script's result to reach the project thread's model",
    Effect.sync(() => scriptResultOf(log)),
    (results) => results.length > 0
  );

const PickedSchema = Schema.Struct({
  picked: Schema.NullOr(
    Schema.Struct({
      choice: Schema.NullOr(Schema.String),
      text: Schema.String,
      reason: Schema.NullOr(Schema.String),
      decider: Schema.NullOr(Schema.String),
      at: Schema.NullOr(Schema.String),
    })
  ),
});

const decodePicked = Schema.decodeUnknownOption(
  Schema.fromJsonString(PickedSchema)
);

const pickedOf = (result: string) =>
  Option.map(
    Option.firstSomeOf(
      [result, ...result.split("\n")].map((line) => decodePicked(line.trim()))
    ),
    (found) => found.picked
  );

const preparedBranches = (log: ReadonlyArray<Seen>): ReadonlyArray<string> =>
  log
    .filter((seen) => seen.role === "node")
    .flatMap((seen) =>
      Option.toArray(
        Option.fromNullishOr(
          new RegExp(`${PREPARE}(\\S+)\\.`, "u").exec(briefOf(seen))?.[1]
        )
      )
    );

const answeredWith = (
  name: string,
  decision: typeof QuestionDecision.Type,
  text: string
) =>
  Effect.gen(function* () {
    const dir = yield* tempDir(`cairn-e2e-workflow-ask-${name}-`);
    const root = path.join(dir, "project");
    const project = ids(name);
    const log: Array<Seen> = [];

    mkdirSync(root);

    const brain = yield* staged(path.join(dir, "brain"));
    const device = yield* pairDevice(brain, "Answer laptop");

    yield* openProject(brain, device.token, project, root);
    yield* drive(brain, log, scriptOf(null));
    yield* proposeAndLaunch(brain, device.token, project, "go");

    const asked = yield* pendingQuestion(brain, project.threadId);
    const question = Option.getOrThrow(Option.fromUndefinedOr(asked[0]));

    yield* answer(brain, device.token, question.approvalId, text, decision);

    const results = yield* scriptResult(log);

    yield* idleIn(brain, project.threadId);

    return {
      picked: Option.map(
        Option.flatMap(Option.fromUndefinedOr(results[0]), pickedOf),
        (found) =>
          found === null ? null : { choice: found.choice, text: found.text }
      ),
      prepared: preparedBranches(log),
    };
  }).pipe(Effect.scoped);

describe("a workflow's ask()", () => {
  it.live(
    "raises one question on the launching thread, and the answer resumes the script with the choice, who answered and when",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-workflow-ask-");
        const root = path.join(dir, "project");
        const project = ids("answer");
        const log: Array<Seen> = [];

        mkdirSync(root);

        const brain = yield* staged(path.join(dir, "brain"));
        const device = yield* pairDevice(brain, "Ask laptop");

        yield* openProject(brain, device.token, project, root);
        yield* drive(brain, log, scriptOf(null));
        yield* proposeAndLaunch(brain, device.token, project, "go");

        const asked = yield* pendingQuestion(brain, project.threadId);
        const before = log.filter((seen) => seen.role === "node").length;
        const question = Option.getOrThrow(Option.fromUndefinedOr(asked[0]));
        const answeredAt = yield* DateTime.now;

        yield* answer(
          brain,
          device.token,
          question.approvalId,
          "release",
          "answer"
        );

        const results = yield* scriptResult(log);
        const stored = yield* storedApproval(brain, question.approvalId);
        const picked = Option.flatMap(
          Option.fromUndefinedOr(results[0]),
          pickedOf
        );

        yield* idleIn(brain, project.threadId);

        expect({
          asked: asked.map((line) => ({
            threadId: line.approval.threadId,
            route: line.approval.route,
            status: line.approval.status,
            payload: line.approval.payload,
          })),
          nodesBeforeTheAnswer: before,
          choice: Option.map(picked, (found) => found?.choice ?? null),
          text: Option.map(picked, (found) => found?.text ?? null),
          decider: Option.map(picked, (found) => found?.decider ?? null),
          stampedAfterAsking: Option.exists(picked, (found) =>
            Option.exists(
              Option.flatMap(Option.fromNullishOr(found?.at), DateTime.make),
              (at) => DateTime.isGreaterThanOrEqualTo(at, answeredAt)
            )
          ),
          prepared: preparedBranches(log),
          stored: Option.map(stored, (found) => ({
            status: found.status,
            decider: found.decider,
          })),
        }).toStrictEqual({
          asked: [
            {
              threadId: project.threadId,
              route: "user",
              status: "pending",
              payload: {
                _tag: "question",
                question: `Workflow Release asks: ${QUESTION}`,
                options: CHOICES,
                reasonFor: [],
                questions: Option.none(),
                blocking: true,
              },
            },
          ],
          nodesBeforeTheAnswer: 0,
          choice: Option.some("release"),
          text: Option.some("release"),
          decider: Option.some("user"),
          stampedAfterAsking: true,
          prepared: ["release"],
          stored: Option.some({
            status: "answered",
            decider: Option.some({
              _tag: "User",
              deviceId: Option.some(device.deviceId),
            }),
          }),
        });
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );

  it.live(
    "gives a null choice and the text when the user answers in their own words",
    () =>
      Effect.gen(function* () {
        const seen = yield* answeredWith("own", "answer", "hotfix");

        expect(seen).toStrictEqual({
          picked: Option.some({ choice: null, text: "hotfix" }),
          prepared: ["hotfix"],
        });
      }),
    ASK_LIMIT
  );

  it.live(
    "refuses a choice that needs a reason without one, and gives the script the reason given with it",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-workflow-ask-reason-");
        const root = path.join(dir, "project");
        const project = ids("reason");
        const log: Array<Seen> = [];

        mkdirSync(root);

        const brain = yield* staged(path.join(dir, "brain"));
        const device = yield* pairDevice(brain, "Reason laptop");

        yield* openProject(brain, device.token, project, root);
        yield* drive(brain, log, scriptOf(null, ["release"]));
        yield* proposeAndLaunch(brain, device.token, project, "go");

        const asked = yield* pendingQuestion(brain, project.threadId);
        const question = Option.getOrThrow(Option.fromUndefinedOr(asked[0]));
        const refused = yield* Effect.flip(
          answer(brain, device.token, question.approvalId, "release", "answer")
        );

        yield* answer(
          brain,
          device.token,
          question.approvalId,
          "release",
          "answer",
          Option.some("main is frozen")
        );

        const results = yield* scriptResult(log);

        yield* idleIn(brain, project.threadId);

        expect({
          reasonFor: asked.map((line) =>
            line.approval.payload._tag === "question"
              ? line.approval.payload.reasonFor
              : []
          ),
          refused: Predicate.hasProperty(refused, "reason")
            ? refused.reason
            : null,
          picked: Option.map(
            Option.flatMap(Option.fromUndefinedOr(results[0]), pickedOf),
            (found) =>
              found === null
                ? null
                : { choice: found.choice, reason: found.reason }
          ),
          prepared: preparedBranches(log),
        }).toStrictEqual({
          reasonFor: [["release"]],
          refused: "missing_note",
          picked: Option.some({ choice: "release", reason: "main is frozen" }),
          prepared: ["release"],
        });
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );

  it.live(
    "returns null when the user declines the question",
    () =>
      Effect.gen(function* () {
        const seen = yield* answeredWith("decline", "decline", "Not now");

        expect(seen).toStrictEqual({
          picked: Option.some(null),
          prepared: ["none"],
        });
      }),
    ASK_LIMIT
  );

  it.live(
    "returns null when the question times out, on a Run on 1 first launch too",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-workflow-ask-timeout-");
        const root = path.join(dir, "project");
        const project = ids("timeout");
        const log: Array<Seen> = [];

        mkdirSync(root);

        const brain = yield* staged(path.join(dir, "brain"));
        const device = yield* pairDevice(brain, "Timeout laptop");

        yield* openProject(brain, device.token, project, root);
        yield* drive(brain, log, scriptOf(0.05));
        yield* proposeAndLaunch(brain, device.token, project, "run_on_one");

        const asked = yield* pendingQuestion(brain, project.threadId);
        const results = yield* scriptResult(log);
        const question = Option.getOrThrow(Option.fromUndefinedOr(asked[0]));
        const stored = yield* storedApproval(brain, question.approvalId);

        yield* idleIn(brain, project.threadId);

        expect({
          picked: Option.flatMap(Option.fromUndefinedOr(results[0]), pickedOf),
          prepared: preparedBranches(log),
          stored: Option.map(stored, (found) => found.status),
        }).toStrictEqual({
          picked: Option.some(null),
          prepared: ["none"],
          stored: Option.some("expired"),
        });
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );

  it.live(
    "keeps waiting across a brain restart, then resumes on the answer",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-workflow-ask-restart-");
        const dataDir = path.join(dir, "brain");
        const root = path.join(dir, "project");
        const project = ids("restart");
        const log: Array<Seen> = [];

        mkdirSync(root);

        const first = yield* bootBrain({ dataDir });
        const device = yield* pairDevice(first, "Restart laptop");

        yield* openProject(first, device.token, project, root);
        yield* drive(first, log, scriptOf(null));
        yield* proposeAndLaunch(first, device.token, project, "go");

        const asked = yield* pendingQuestion(first, project.threadId);
        const question = Option.getOrThrow(Option.fromUndefinedOr(asked[0]));

        yield* first.stop;

        const second = yield* staged(dataDir);

        yield* drive(second, log, scriptOf(null));

        const afterRestart = yield* pendingQuestion(second, project.threadId);

        yield* answer(
          second,
          device.token,
          question.approvalId,
          "main",
          "answer"
        );

        const results = yield* scriptResult(log);
        const finished = yield* workflowWhen(
          second,
          project.threadId,
          "the workflow to finish",
          (workflow) => workflow.status === "finished"
        );

        yield* idleIn(second, project.threadId);

        expect({
          afterRestart: afterRestart.map((line) => [
            line.approvalId,
            line.approval.status,
          ]),
          picked: Option.map(
            Option.flatMap(Option.fromUndefinedOr(results[0]), pickedOf),
            (found) => found?.choice ?? null
          ),
          prepared: preparedBranches(log),
          status: finished.workflow.status,
        }).toStrictEqual({
          afterRestart: [[question.approvalId, "pending"]],
          picked: Option.some("main"),
          prepared: ["main"],
          status: "finished",
        });
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );

  it.live(
    "withdraws the question when the workflow is stopped while it waits, so no card stays answerable",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-workflow-ask-stop-");
        const root = path.join(dir, "project");
        const project = ids("stop");
        const log: Array<Seen> = [];

        mkdirSync(root);

        const brain = yield* staged(path.join(dir, "brain"));
        const device = yield* pairDevice(brain, "Stop laptop");

        yield* openProject(brain, device.token, project, root);
        yield* drive(brain, log, scriptOf(null));

        const workflowId: WorkflowId = yield* proposeAndLaunch(
          brain,
          device.token,
          project,
          "go"
        );
        const asked = yield* pendingQuestion(brain, project.threadId);
        const question = Option.getOrThrow(Option.fromUndefinedOr(asked[0]));

        yield* withApi(brain, device.token, (api) =>
          api.StopWorkflow({ workflowId }, { consistency: "strong" })
        );

        const withdrawn = yield* eventually(
          "the question to be withdrawn",
          storedApproval(brain, question.approvalId),
          (found) => Option.exists(found, (state) => state.status !== "pending")
        );
        const late = yield* Effect.flip(
          answer(brain, device.token, question.approvalId, "main", "answer")
        );

        yield* idleIn(brain, project.threadId);

        expect({
          withdrawn: Option.map(withdrawn, (state) => [
            state.status,
            state.cancelReason,
          ]),
          late: late._tag,
          prepared: preparedBranches(log),
        }).toStrictEqual({
          withdrawn: Option.some(["cancelled", Option.some("run_stopped")]),
          late: "AlreadySettled",
          prepared: [],
        });
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );
});
