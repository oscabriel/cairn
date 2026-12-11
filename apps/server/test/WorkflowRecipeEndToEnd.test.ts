import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Thread } from "@cairn/domain/aggregates/Thread";
import type { WorkflowRecord } from "@cairn/domain/aggregates/Workflow";
import { ApprovalId, ProjectId, ThreadId, WorkflowId } from "@cairn/domain/Ids";
import { WORKFLOW_PLAN_TOOL } from "@cairn/domain/SubagentTools";
import {
  DisplayText,
  NO_LIMIT_BUDGET,
  NOTHING_SPENT,
  ScriptHash,
  Title,
} from "@cairn/domain/Types";
import type { ApprovalPayload, Workspace } from "@cairn/domain/Types";
import { ThreadDetailView } from "@cairn/domain/views/ThreadDetailView";
import { WorkflowStepsView } from "@cairn/domain/views/WorkflowStepsView";
import type { WorkflowProposal } from "@cairn/harness/codemode/WorkflowPlanTool";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
import type { FauxResponseStep, Message } from "@earendil-works/pi-ai";
import { getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";

import { nodeCapOf } from "../src/rim/WorkflowProposerLive.ts";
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

const RECIPE_LIMIT = testLimit(120_000);

const CODEMODE_TOOL = "codemode";

const RECIPE = `export const meta = { name: "tidy", description: "Tidy one bed." };
const answer = await agent("Tidy the " + args.bed + " bed.", { label: "Tidy" });
return answer;`;

const PLAN = {
  name: "Tidy",
  description: "Tidy the north bed with the project's recipe.",
  recipe: "tidy",
  args: { bed: "north" },
};

const NODE_BRIEF = "Tidy the north bed.";

const DONE = "The bed is tidy.";

const projectCheckout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

interface Seen {
  readonly role: "project" | "node" | "other";
  readonly messages: ReadonlyArray<Message>;
}

const textOf = (message: Message): string => {
  if (message.role === "system") {
    return "";
  }

  return Predicate.isString(message.content)
    ? message.content
    : message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
};

const roleOf = (messages: ReadonlyArray<Message>): Seen["role"] => {
  const section =
    getCurrentSystemMessage(messages)?.sections?.[ROLE_SECTION] ?? "";

  if (section.includes("You are the project thread for ")) {
    return "project";
  }

  return section.includes("You are a workflow node in Cairn")
    ? "node"
    : "other";
};

const lastResultOf = (seen: Seen, tool: string): Option.Option<string> =>
  Option.flatMap(
    Option.fromUndefinedOr(
      seen.messages.findLast((message) => message.role !== "system")
    ),
    (message) =>
      message.role === "toolResult" && message.toolName === tool
        ? Option.some(textOf(message))
        : Option.none()
  );

const scriptOfGo = (text: string): string =>
  text.slice(text.indexOf("\n\n") + 2);

const projectTurn = (seen: Seen) => {
  if (Option.isSome(lastResultOf(seen, CODEMODE_TOOL))) {
    return textTurn(DONE);
  }

  return Option.match(lastResultOf(seen, WORKFLOW_PLAN_TOOL), {
    onNone: () => toolTurn([[WORKFLOW_PLAN_TOOL, PLAN]]),
    onSome: (text) =>
      text.startsWith("Go:")
        ? toolTurn([[CODEMODE_TOOL, { code: scriptOfGo(text) }]])
        : textTurn("Not launched."),
  });
};

const drive = (brain: Brain, log: Array<Seen>) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses(
        Array.from({ length: 50 }, (): FauxResponseStep => (context) => {
          const seen: Seen = {
            role: roleOf(context.messages),
            messages: [...context.messages],
          };

          log.push(seen);

          if (seen.role === "project") {
            return projectTurn(seen);
          }

          return textTurn(seen.role === "node" ? "Tidied." : "Unscripted.");
        })
      );
    });
  });

const project = {
  projectId: ProjectId.make("p-recipe"),
  threadId: ThreadId.make("t-recipe"),
};

const openProject = (brain: Brain, token: string, root: string) =>
  withApi(brain, token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId: project.projectId,
        title: Title.make("Beds"),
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
  );

const workflowWhen = (
  brain: Brain,
  what: string,
  ready: (workflow: WorkflowRecord) => boolean
) =>
  eventually(
    what,
    brain.access.run(
      Effect.gen(function* () {
        const steps = yield* WorkflowStepsView;
        const found = yield* steps.get(Thread.ref(project.threadId));

        return Option.match(found, {
          onNone: () => [],
          onSome: (view) => view.workflows,
        });
      })
    ),
    (steps) => steps.length === 1 && steps.every((step) => ready(step.workflow))
  ).pipe(
    Effect.map((steps) => ({
      workflowId: Option.getOrThrow(
        Option.fromUndefinedOr(steps[0]?.workflowId)
      ),
      workflow: Option.getOrThrow(Option.fromUndefinedOr(steps[0]?.workflow)),
    }))
  );

const launchPayloadOf = (brain: Brain) =>
  eventually(
    "the launch card to be asked",
    brain.access.run(
      Effect.gen(function* () {
        const details = yield* ThreadDetailView;
        const detail = yield* details.get(Thread.ref(project.threadId));

        return Option.flatMap(detail, (found) =>
          Option.fromUndefinedOr(
            found.approvals.find(
              (line) => line.approval.kind === "workflow_launch"
            )?.approval.payload
          )
        );
      })
    ),
    Option.isSome
  ).pipe(Effect.map(Option.getOrThrow));

const planOf = (payload: ApprovalPayload) =>
  payload._tag === "workflow_launch"
    ? Option.map(payload.plan, (plan) => ({
        nodeCount: payload.nodeCount,
        name: plan.name,
        sites: plan.callSites.map((site) => [
          site.line,
          site.label,
          Option.getOrNull(site.model),
          site.write,
          Option.getOrNull(site.maxCount),
        ]),
        estimate: plan.estimate,
        nodeCap: plan.nodeCap,
        args: plan.args,
      }))
    : Option.none();

const nodeRequests = (log: ReadonlyArray<Seen>): number =>
  log.filter((seen) => seen.role === "node").length;

const nodeBriefs = (log: ReadonlyArray<Seen>): ReadonlyArray<string> =>
  log
    .filter((seen) => seen.role === "node")
    .flatMap((seen) =>
      seen.messages
        .filter((message) => message.role === "user")
        .map(textOf)
        .filter((text) => text.includes("bed"))
    );

const proposal = (
  nodeCount: number,
  unbounded: boolean,
  maxNodes: Option.Option<number> = Option.none()
): WorkflowProposal => ({
  threadId: ThreadId.make("thr_cap"),
  workflowId: WorkflowId.make("wf-cap"),
  approvalId: ApprovalId.make("approval-cap"),
  name: Title.make("Cap"),
  description: DisplayText.make("Cap the nodes."),
  scriptHash: ScriptHash.make("sha256-cap"),
  args: Option.none(),
  models: [],
  maxNodes,
  maxListMicros: Option.none(),
  maxTokens: Option.none(),
  callSites: [],
  nodeCount,
  unbounded,
  estimate: { tokensLow: 0, tokensHigh: 0 },
});

describe("a workflow recipe", () => {
  it.live(
    "is dry-run onto its launch card with its args and call sites, starting no node, and runs with its args on Go",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-e2e-recipe-");
        const root = path.join(dir, "project");
        const log: Array<Seen> = [];

        mkdirSync(path.join(root, ".cairn", "workflows"), { recursive: true });
        writeFileSync(
          path.join(root, ".cairn", "workflows", "tidy.js"),
          RECIPE
        );

        const brain = yield* Effect.acquireRelease(
          bootBrain({ dataDir: path.join(dir, "brain") }),
          (booted) => booted.stop
        );
        const device = yield* pairDevice(brain, "Recipe laptop");

        yield* openProject(brain, device.token, root);
        yield* drive(brain, log);
        yield* postJson(
          `${brain.server.baseUrl}/api/threads/${project.threadId}/messages`,
          { text: "Tidy the north bed." },
          bearer(device.token)
        );

        const proposed = yield* workflowWhen(
          brain,
          "the recipe to be proposed",
          (workflow) => workflow.status === "proposed"
        );
        const payload = yield* launchPayloadOf(brain);
        const beforeGo = nodeRequests(log);

        yield* withApi(brain, device.token, (api) =>
          api.AnswerWorkflowLaunch(
            {
              approvalId: proposed.workflow.approvalId,
              workflowId: proposed.workflowId satisfies WorkflowId,
              decision: "go",
              note: Option.none(),
              budget: Option.none(),
              decider: Option.none(),
            },
            { consistency: "strong" }
          )
        );

        const finished = yield* workflowWhen(
          brain,
          "the recipe to finish",
          (workflow) => workflow.status === "finished"
        );

        expect({
          proposed: {
            args: proposed.workflow.args,
            nodes: proposed.workflow.nodes,
            spent: proposed.workflow.spent,
            sites: proposed.workflow.callSites.map((site) => [
              site.line,
              site.column,
              site.label,
            ]),
          },
          plan: planOf(payload),
          beforeGo,
          finished: finished.workflow.nodes.map((node) => [
            node.label,
            node.status,
          ]),
          briefs: nodeBriefs(log).some((text) => text.includes(NODE_BRIEF)),
        }).toStrictEqual({
          proposed: {
            args: Option.some({ bed: "north" }),
            nodes: [],
            spent: NOTHING_SPENT,
            sites: [
              [2, (RECIPE.split("\n")[1] ?? "").indexOf("agent(") + 1, "Tidy"],
            ],
          },
          plan: Option.some({
            nodeCount: 1,
            name: "Tidy",
            sites: [[2, "Tidy", FAUX_MODEL, true, 1]],
            estimate: { tokensLow: 100_000, tokensHigh: 1_000_000 },
            nodeCap: 10,
            args: Option.some({ bed: "north" }),
          }),
          beforeGo: 0,
          finished: [["Tidy", "done"]],
          briefs: true,
        });
      }).pipe(Effect.scoped),
    RECIPE_LIMIT
  );

  it("caps the nodes at the dry run's count, at least 10, and at 10 when the count depends on the data", () => {
    expect([
      nodeCapOf(proposal(3, false)),
      nodeCapOf(proposal(24, false)),
      nodeCapOf(proposal(1000, true)),
      nodeCapOf(proposal(1000, true, Option.some(40))),
    ]).toStrictEqual([10, 24, 10, 40]);
  });
});
