import { mkdirSync } from "node:fs";
import path from "node:path";

import { Approval } from "@cairn/domain/aggregates/Approval";
import {
  ApprovalId,
  BRAIN_KEY,
  CriterionId,
  ProjectId,
  ThreadId,
} from "@cairn/domain/Ids";
import {
  PROPOSE_GOAL_TOOL,
  REPORT_TOOL,
  SUBAGENT_SPAWN_TOOL,
} from "@cairn/domain/SubagentTools";
import { ModelSpec, NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { ApprovalKind, CriterionSpec } from "@cairn/domain/Types";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
import {
  GOAL_ACCEPTED_TEXT,
  GOAL_DECLINED_TEXT,
  GOAL_REFUSED_ROLE_TEXT,
} from "@cairn/harness/tools/GoalTools";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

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

const GOAL_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 80;

const CODEMODE_TOOL = "codemode";

const OBJECTIVE = "Ship the release";

const JUDGE_MODEL = "faux/faux-2";

const tests = CriterionId.make("tests");

const notes = CriterionId.make("notes");

const GOAL_ARGS = {
  objective: OBJECTIVE,
  criteria: [
    { id: "tests", text: "The test suite passes.", judge: "user" },
    {
      id: "notes",
      text: "The release notes name every change.",
      judge: "model",
      model: JUDGE_MODEL,
      rubric: "The notes list each merged change.",
    },
  ],
};

const CRITERIA: ReadonlyArray<CriterionSpec> = [
  { id: tests, text: "The test suite passes.", judge: { _tag: "user" } },
  {
    id: notes,
    text: "The release notes name every change.",
    judge: {
      _tag: "model",
      spec: Option.some(ModelSpec.make(JUDGE_MODEL)),
      rubric: "The notes list each merged change.",
    },
  },
];

const ownModelArgs = {
  objective: OBJECTIVE,
  criteria: [
    {
      id: "notes",
      text: "The release notes name every change.",
      judge: "model",
      model: FAUX_MODEL,
      rubric: "The notes list each merged change.",
    },
  ],
};

const unnamedJudgeArgs = {
  objective: OBJECTIVE,
  criteria: [
    {
      id: "notes",
      text: "The release notes name every change.",
      judge: "model",
      rubric: "The notes list each merged change.",
    },
  ],
};

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

const idsOf = (name: string) => ({
  projectId: ProjectId.make(`p-e2e-goal-${name}`),
  threadId: ThreadId.make(`t-e2e-goal-${name}`),
});

type Ids = ReturnType<typeof idsOf>;

const staged = (dataDir: string) =>
  Effect.acquireRelease(
    bootBrain({ dataDir, fauxModels: ["faux-1", "faux-2"] }),
    (brain) => brain.stop
  );

const openProject = (brain: Brain, token: string, root: string, ids: Ids) =>
  withApi(brain, token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId: ids.projectId,
        title: Title.make("Release"),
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

const ask = (brain: Brain, token: string, ids: Ids, text: string) =>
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

interface ToolAnswer {
  readonly text: string;
  readonly isError: boolean;
}

const answersOf = (
  messages: ReadonlyArray<Message>,
  tool: string
): ReadonlyArray<ToolAnswer> =>
  messages.flatMap((message) =>
    message.role === "toolResult" && message.toolName === tool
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

const lastOf = (messages: ReadonlyArray<Message>): Option.Option<Message> =>
  Option.fromUndefinedOr(messages.at(-1));

const answers = (messages: ReadonlyArray<Message>, tool: string): boolean =>
  Option.exists(
    lastOf(messages),
    (message) => message.role === "toolResult" && message.toolName === tool
  );

const isSubagent = (messages: ReadonlyArray<Message>): boolean =>
  Option.exists(
    Option.flatMap(
      Option.fromUndefinedOr(getCurrentSystemMessage(messages)),
      (system) => Option.fromNullishOr(system.sections?.[ROLE_SECTION])
    ),
    (section) => section.includes("You are a subagent in Cairn")
  );

const scripted = (
  requests: Array<ReadonlyArray<Message>>,
  reply: (messages: ReadonlyArray<Message>) => AssistantMessage
) =>
  Array.from({ length: SCRIPT_STEPS }, (): FauxResponseStep => (context) => {
    requests.push([...context.messages]);

    return reply(context.messages);
  });

const proposingGoal = (messages: ReadonlyArray<Message>): AssistantMessage =>
  answersOf(messages, PROPOSE_GOAL_TOOL).length > 0
    ? textTurn("Working toward the goal.")
    : toolTurn([[PROPOSE_GOAL_TOOL, GOAL_ARGS]]);

const requestsOfKind = (
  detail: ThreadDetail | null,
  kind: ApprovalKind
): ReadonlyArray<ThreadDetail["approvals"][number]> =>
  detail?.approvals.filter(({ approval }) => approval.kind === kind) ?? [];

const pendingGoal = (detail: ThreadDetail | null) =>
  Option.fromUndefinedOr(
    requestsOfKind(detail, "goal_criteria").find(
      ({ approval }) => approval.status === "pending"
    )
  );

const storedApproval = (brain: Brain, approvalId: ApprovalId) =>
  brain.access.run(
    Effect.gen(function* () {
      const approvals = yield* Approval;
      const state = yield* approvals.get(approvalId);

      return state._tag === "Requested"
        ? Option.some({ status: state.status, decider: state.decider })
        : Option.none();
    })
  );

const goalAnswers = (requests: Array<ReadonlyArray<Message>>) =>
  Effect.sync(() =>
    requests.flatMap((messages) => answersOf(messages, PROPOSE_GOAL_TOOL))
  );

const proposed = Effect.fnUntraced(function* (name: string) {
  const dir = yield* tempDir(`cairn-e2e-goal-${name}-`);
  const root = path.join(dir, "project");
  const ids = idsOf(name);

  mkdirSync(root);

  const brain = yield* staged(path.join(dir, "brain"));
  const device = yield* pairDevice(brain, "Goal laptop");
  const requests: Array<ReadonlyArray<Message>> = [];

  yield* openProject(brain, device.token, root, ids);
  Option.map(brain.faux, (handle) => {
    handle.setResponses(scripted(requests, proposingGoal));
  });
  yield* ask(brain, device.token, ids, "Set a goal for the release.");

  const line = yield* withApi(brain, device.token, (api) =>
    eventually(
      "the goal proposal to wait on the user",
      api.ThreadDetailView.get(ids.threadId),
      (detail) => Option.isSome(pendingGoal(detail))
    )
  ).pipe(Effect.map(pendingGoal));
  const approvalId = Option.match(line, {
    onNone: () => ApprovalId.make("no-goal-proposal"),
    onSome: (found) => found.approvalId,
  });
  const sidebar = yield* withApi(brain, device.token, (api) =>
    api.ShellSidebarView.get(BRAIN_KEY)
  );
  const row = Option.flatMap(
    Option.fromUndefinedOr(
      sidebar?.rows.find((project) => project.projectId === ids.projectId)
    ),
    (project) => project.projectThread
  );

  return {
    brain,
    device,
    ids,
    requests,
    approvalId,
    waiting: {
      shown: Option.map(line, ({ approval }) => ({
        threadId: approval.threadId,
        route: approval.route,
        payload: approval.payload,
      })),
      waitedWithoutAModelRequest: requests.length,
      requestKinds: Option.map(row, (found) => found.requestKinds),
      needsYou: sidebar?.needsYouCount,
    },
  };
});

describe("propose_goal end to end", () => {
  it.live(
    "raises one goal card for the user, binds the goal on accept, and the user's mark counts on the goal panel",
    () =>
      Effect.gen(function* () {
        const run = yield* proposed("accept");
        const { brain, device, ids, approvalId } = run;

        yield* withApi(brain, device.token, (api) =>
          api.AnswerGoalCriteria(
            {
              approvalId,
              threadId: ids.threadId,
              decision: "accept",
              note: Option.none(),
              decider: Option.none(),
            },
            { consistency: "strong" }
          )
        );

        const told = yield* eventually(
          "the accepted goal to reach the model",
          goalAnswers(run.requests),
          (found) => found.length > 0
        );
        const panels = yield* withApi(brain, device.token, (api) =>
          Effect.gen(function* () {
            const bound = yield* api.GoalPanelView.get(ids.threadId);

            yield* api.MarkUserCriterion(
              {
                threadId: ids.threadId,
                criterionId: tests,
                ok: true,
                note: Option.some("Green locally"),
              },
              { consistency: "strong" }
            );

            const marked = yield* eventually(
              "the user's mark to count",
              api.GoalPanelView.get(ids.threadId),
              (panel) => panel !== null && panel.tally.met === 1
            );
            const detail = yield* api.ThreadDetailView.get(ids.threadId);

            return {
              bound,
              marked,
              goalRequests: requestsOfKind(detail, "goal_criteria").length,
            };
          })
        );

        expect({
          waiting: run.waiting,
          told,
          stored: yield* storedApproval(brain, approvalId),
          goalRequests: panels.goalRequests,
          objective:
            panels.bound?.goal._tag === "Bound"
              ? panels.bound.goal.objective
              : "unbound",
          criteria:
            panels.bound?.goal._tag === "Bound"
              ? panels.bound.goal.criteria.map((criterion) => ({
                  spec: criterion.spec,
                  state: criterion.state,
                }))
              : [],
          boundTally: panels.bound?.tally,
          markedTally: panels.marked?.tally,
        }).toStrictEqual({
          waiting: {
            shown: Option.some({
              threadId: ids.threadId,
              route: "user",
              payload: {
                _tag: "goal_criteria",
                objective: OBJECTIVE,
                criteria: CRITERIA,
              },
            }),
            waitedWithoutAModelRequest: 1,
            requestKinds: Option.some(["goal_criteria"]),
            needsYou: 1,
          },
          told: [
            { text: GOAL_ACCEPTED_TEXT(OBJECTIVE, CRITERIA), isError: false },
          ],
          stored: Option.some({
            status: "answered",
            decider: Option.some({
              _tag: "User",
              deviceId: Option.some(run.device.deviceId),
            }),
          }),
          goalRequests: 1,
          objective: OBJECTIVE,
          criteria: CRITERIA.map((spec) => ({ spec, state: "pending" })),
          boundTally: { met: 0, notMet: 0, total: 2 },
          markedTally: { met: 1, notMet: 0, total: 2 },
        });
      }).pipe(Effect.scoped),
    GOAL_LIMIT
  );

  it.live(
    "returns the user's note to the model when they decline, and binds nothing",
    () =>
      Effect.gen(function* () {
        const run = yield* proposed("decline");
        const { brain, device, ids, approvalId } = run;

        yield* withApi(brain, device.token, (api) =>
          api.AnswerGoalCriteria(
            {
              approvalId,
              threadId: ids.threadId,
              decision: "decline",
              note: Option.some("Leave the notes out."),
              decider: Option.none(),
            },
            { consistency: "strong" }
          )
        );

        const told = yield* eventually(
          "the declined goal to reach the model",
          goalAnswers(run.requests),
          (found) => found.length > 0
        );
        const panel = yield* withApi(brain, device.token, (api) =>
          api.GoalPanelView.get(ids.threadId)
        );

        expect({
          told,
          goal: panel?.goal._tag ?? "Unbound",
        }).toStrictEqual({
          told: [
            {
              text: GOAL_DECLINED_TEXT(Option.some("Leave the notes out.")),
              isError: false,
            },
          ],
          goal: "Unbound",
        });
      }).pipe(Effect.scoped),
    GOAL_LIMIT
  );

  it.live(
    "refuses a model judge on the thread's own model, and one named nowhere while no judge model is set, raising no card",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-goal-own-");
        const root = path.join(dir, "project");
        const ids = idsOf("own");

        mkdirSync(root);

        const brain = yield* staged(path.join(dir, "brain"));
        const device = yield* pairDevice(brain, "Goal laptop");
        const requests: Array<ReadonlyArray<Message>> = [];

        yield* openProject(brain, device.token, root, ids);
        Option.map(brain.faux, (handle) => {
          handle.setResponses(
            scripted(requests, (messages) => {
              const seen = answersOf(messages, PROPOSE_GOAL_TOOL).length;

              if (seen === 0) {
                return toolTurn([[PROPOSE_GOAL_TOOL, ownModelArgs]]);
              }

              return seen === 1
                ? toolTurn([[PROPOSE_GOAL_TOOL, unnamedJudgeArgs]])
                : textTurn("No goal then.");
            })
          );
        });
        yield* ask(brain, device.token, ids, "Set a goal for the release.");

        const told = yield* eventually(
          "both refusals to reach the model",
          goalAnswers(requests),
          (found) => found.length >= 3
        );
        const detail = yield* withApi(brain, device.token, (api) =>
          api.ThreadDetailView.get(ids.threadId)
        );

        expect({
          told: told.slice(-2).map((answer) => ({
            isError: answer.isError,
            ownModel: answer.text.includes(
              `names ${FAUX_MODEL}, this thread's own model`
            ),
            noJudgeModel: answer.text.includes(
              "the user has set no judge model"
            ),
            nothingProposed: answer.text.endsWith("Nothing was proposed."),
          })),
          goalRequests: requestsOfKind(detail, "goal_criteria").length,
        }).toStrictEqual({
          told: [
            {
              isError: true,
              ownModel: true,
              noJudgeModel: false,
              nothingProposed: true,
            },
            {
              isError: true,
              ownModel: false,
              noJudgeModel: true,
              nothingProposed: true,
            },
          ],
          goalRequests: 0,
        });
      }).pipe(Effect.scoped),
    GOAL_LIMIT
  );

  it.live(
    "refuses a subagent's call, which reaches the tool only through code mode",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-goal-child-");
        const root = path.join(dir, "project");
        const ids = idsOf("child");

        mkdirSync(root);

        const brain = yield* staged(path.join(dir, "brain"));
        const device = yield* pairDevice(brain, "Goal laptop");
        const requests: Array<ReadonlyArray<Message>> = [];

        yield* openProject(brain, device.token, root, ids);
        Option.map(brain.faux, (handle) => {
          handle.setResponses(
            scripted(requests, (messages) => {
              if (!isSubagent(messages)) {
                return answers(messages, SUBAGENT_SPAWN_TOOL) ||
                  answersOf(messages, SUBAGENT_SPAWN_TOOL).length > 0
                  ? textTurn("The subagent is on it.")
                  : toolTurn([
                      [
                        SUBAGENT_SPAWN_TOOL,
                        { title: "Goal", task: "Set a goal for the release." },
                      ],
                    ]);
              }

              if (answers(messages, CODEMODE_TOOL)) {
                return toolTurn([
                  [REPORT_TOOL, { summary: "Asked for a goal." }],
                ]);
              }

              return answers(messages, REPORT_TOOL)
                ? textTurn("Reported.")
                : toolTurn([
                    [
                      CODEMODE_TOOL,
                      {
                        code: `return await tools.${PROPOSE_GOAL_TOOL}(${JSON.stringify(GOAL_ARGS)});`,
                      },
                    ],
                  ]);
            })
          );
        });
        yield* ask(brain, device.token, ids, "Have a subagent set a goal.");

        const said = yield* eventually(
          "the subagent's code mode call to return",
          Effect.sync(() =>
            requests.flatMap((messages) =>
              isSubagent(messages) ? answersOf(messages, CODEMODE_TOOL) : []
            )
          ),
          (found) => found.length > 0
        );
        const detail = yield* withApi(brain, device.token, (api) =>
          api.ThreadDetailView.get(ids.threadId)
        );

        expect({
          refused: said.some((answer) =>
            answer.text.includes(GOAL_REFUSED_ROLE_TEXT("subagent"))
          ),
          goalRequests:
            requestsOfKind(detail, "goal_criteria").length +
            (detail?.descendantRequests.length ?? 0),
        }).toStrictEqual({ refused: true, goalRequests: 0 });
      }).pipe(Effect.scoped),
    GOAL_LIMIT
  );
});
