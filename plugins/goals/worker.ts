import type {
  Context,
  Ctx,
  PiRoamPrincipal,
  RequestId,
  SessionId,
} from "@earendil-works/pi-roam/v1";
import {
  agentTool,
  arr,
  contribute,
  defineFacet,
  forbidden,
  nul,
  obj,
  oneOf,
  opt,
  str,
  union,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type {
  ConversationId,
  HookApi,
  ToolExecutionApi,
  ToolHookCall,
} from "@earendil-works/pi-roam/v1/worker";
import {
  chord,
  hook,
  raiseAsAgents,
  RequestSettled,
  section,
  ToolTask,
  withRequestInvocation,
  WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
  againAll,
  againWhen,
  answered,
  defineTool,
  SessionSettings,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";

import type { Goal } from "./contract.ts";
import {
  CriterionId,
  GoalAccept,
  GoalsKind,
  isGoalMet,
  Proposal,
  SessionGoal,
} from "./contract.ts";
import { judgeByCommand, judgeByModel, reachesPastJudging } from "./judging.ts";
import { goalsPlugin } from "./plugin.ts";
import { goalText, problemWith } from "./proposal.ts";

const PROPOSE_TOOL = agentTool(GoalsKind.name, "propose");

const ASKED = goalsPlugin.id("asked");

interface Working {
  readonly session: SessionId;
  readonly goal: () => Goal | null;
  readonly judge: () => ModelChoice | null;
  readonly nameOf: (conversation: ConversationId) => string | undefined;
}

const goalIdOf = (api: { readonly taskId: unknown }): string =>
  `goal-${String(api.taskId)}`;

const goalWork = async (session: SessionId, ctx: Ctx<PiRoamPrincipal>) => {
  const work = withTicks(await ctx.get(SessionGoal, { session }), "work");

  if (work === undefined) {
    throw forbidden("goals: this session may not change its goal");
  }

  return work;
};

const askFirst =
  (at: Working) =>
  async (call: ToolHookCall, api: HookApi, context: Context) => {
    if (
      reachesPastJudging(
        call.name,
        call.arguments,
        at.nameOf(api.conversationId)
      )
    ) {
      return {
        block: "A judge decides on its own, from what it reads.",
      };
    }

    if (call.name !== PROPOSE_TOOL) {
      return;
    }

    const proposal = call.arguments as unknown as Proposal;

    const problem = problemWith(proposal, {
      judge: at.judge(),
      own: (await api.agent(context)).model?.modelId,
    });

    if (problem !== undefined) {
      return { block: problem };
    }

    const asked = await api.memo<RequestId>(ASKED, context);

    const settled =
      asked === undefined
        ? undefined
        : await api.readSignal(RequestSettled, asked, context);

    if (settled?.kind === "value") {
      return settled.value.status === "resolved"
        ? undefined
        : {
            block:
              "The person did not accept this goal. Ask what they would change before you propose another.",
          };
    }

    const invocation = withRequestInvocation(
      {
        conversationId: api.conversationId,
        callId: call.id,
        taskId: api.taskId,
      },
      context
    );

    const request =
      asked ??
      (
        await raiseAsAgents(
          GoalAccept,
          {
            input: { proposal, replaces: at.goal() !== null },
            why: "The agent proposes a goal for this session.",
          },
          invocation
        )
      ).request;

    await api.memo<RequestId>(ASKED, request, context);

    return { sleep: { signals: [RequestSettled.key(request)] } };
  };

const propose = ({ session }: Working) =>
  defineTool({
    name: PROPOSE_TOOL,
    scope: "main",
    description:
      'Proposes a goal for this session: an objective and 1 to 32 criteria that together mean it is met. A person accepts or declines it before this returns. Each criterion names who decides it, never you: `{ kind: "command", argv, seconds }` runs a command in your folder and exit 0 meets it; `{ kind: "model", rubric }` has another model read the work; `{ kind: "user" }` leaves it to the person. Prefer commands.',
    parameters: Proposal,
    structuredOutputSchema: obj({ accepted: oneOf("yes") }),
    execute: async (proposal, api, context) => {
      await chord(async (ctx) => {
        await (
          await goalWork(session, ctx)
        ).begin({ id: goalIdOf(api), proposal }, ctx);
      }, context);

      return answered({ accepted: "yes" as const });
    },
  });

const read = ({ goal }: Working) =>
  defineTool({
    name: agentTool(GoalsKind.name, "read"),
    description:
      "Reads this session's goal: its objective, each criterion, who decides it and the last verdict with its evidence.",
    parameters: obj({}),
    structuredOutputSchema: obj({ goal: union([str(), nul()]) }),
    replay: "safe",
    execute: async () => {
      const now = goal();

      return answered({ goal: now === null ? null : goalText(now) });
    },
  });

const Checked = obj({
  id: CriterionId,
  how: oneOf("met", "unmet", "undecided", "left to the person"),
  evidence: str(),
});

const judged = async (
  { session, judge }: Working,
  goal: Goal,
  criterion: Goal["criteria"][number],
  api: ToolExecutionApi,
  context: Context
) => {
  const { id } = criterion;

  if (criterion.judge.kind === "user") {
    return { id, how: "left to the person" as const, evidence: "" };
  }

  const model = judge();

  const undecided = (evidence: string) => ({
    id,
    how: "undecided" as const,
    evidence,
  });

  const decide = async () => {
    if (criterion.judge.kind === "command") {
      return api.env === undefined
        ? "There is no folder to run the command in."
        : await judgeByCommand(
            { env: api.env, judge: criterion.judge },
            context
          );
    }

    if (criterion.judge.kind === "user" || model === null) {
      return "No judge model is chosen under Goals.";
    }

    return (await api.agent(context)).model?.modelId === model.model
      ? "The judge model is the model you run on, so it would judge its own work."
      : await judgeByModel(
          {
            api,
            objective: goal.objective,
            criterion,
            rubric: criterion.judge.rubric,
            model,
          },
          context
        );
  };

  const verdict = await decide();

  if (typeof verdict === "string") {
    return undecided(verdict);
  }

  await chord(async (ctx) => {
    await (
      await goalWork(session, ctx)
    ).judge({ goal: goal.id, criterion: id, verdict }, ctx);
  }, context);

  return {
    id,
    how: verdict.met ? ("met" as const) : ("unmet" as const),
    evidence: verdict.evidence,
  };
};

const check = (at: Working) =>
  defineTool({
    name: agentTool(GoalsKind.name, "check"),
    scope: "main",
    description:
      "Has the goal's judges decide its criteria now (all of them, or `criteria` by id) and answers each verdict with its evidence. Criteria a person decides are left to them.",
    parameters: obj({ criteria: opt(arr(CriterionId)) }),
    structuredOutputSchema: obj({ checked: arr(Checked) }),
    execute: async ({ criteria }, api, context) => {
      const goal = at.goal();

      if (goal === null) {
        throw new Error("This session has no goal.");
      }

      if (goal.paused) {
        throw new Error("The person paused this goal.");
      }

      const chosen = goal.criteria.filter(
        ({ id }) => criteria === undefined || criteria.includes(id)
      );

      const checked = [];

      for (const criterion of chosen) {
        const now = at.goal();

        if (now?.id !== goal.id || now.paused) {
          break;
        }

        checked.push(await judged(at, goal, criterion, api, context));
      }

      return answered({ checked });
    },
  });

export default defineFacet((host) => {
  contribute(host, goalsPlugin.id("harness"), (self) => {
    const { session } = self.registry(WorkerRuntime).value;
    const settings = self.registry(SessionSettings);
    const { goal } = self.get(SessionGoal, { session });

    thingHarness(self, GoalsKind, (things) => {
      const nearest = things.at(-1);

      const use =
        nearest === undefined ? undefined : withTicks(nearest.ref, "use");

      if (use === undefined) {
        return {};
      }

      const at: Working = {
        session,
        goal: () => goal.value,
        judge: () => use.judge.value,
        nameOf: (conversation) => {
          const now = settings.value;

          return now?.known === true
            ? now.conversations.get(conversationKey(conversation))?.name
            : undefined;
        },
      };

      return {
        description:
          "This session's goal: propose one the person accepts, and have its criteria judged.",
        tools: [propose(at), read(at), check(at)],
        hooks: [hook(ToolTask, { beforeTool: askFirst(at) })],
        prompt: [
          section("cairn_goal", () => {
            const now = goal.value;

            return now === null || now.paused || isGoalMet(now)
              ? undefined
              : goalText(now);
          }),
        ],
        again: againAll(
          againWhen([goal], (now) => now),
          againWhen([use.judge], (now) => now)
        ),
      };
    });
  });
});
