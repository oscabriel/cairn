import { once } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { Thread } from "@cairn/domain/aggregates/Thread";
import type { WorkflowNode } from "@cairn/domain/aggregates/Workflow";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import {
  WORKFLOW_PLAN_TOOL,
  WORKFLOW_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { RunFailureClass } from "@cairn/domain/Types";
import { WorkflowStepsView } from "@cairn/domain/views/WorkflowStepsView";
import type { WorkflowStep } from "@cairn/domain/views/WorkflowStepsView";
import { ROLE_SECTION } from "@cairn/harness/context/RolePrompt";
import {
  fauxAssistantMessage,
  getCurrentSystemMessage,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxResponseStep,
  Message,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Fiber, Option, Predicate, Schema } from "effect";
import { TestClock } from "effect/testing";

import {
  failedRunText,
  timedOutText,
  turnOfSubmission,
} from "../src/rim/WorkflowAgentNode.ts";
import {
  NODE_USAGE_HOLD,
  NodeTurn,
  superviseNode,
} from "../src/rim/WorkflowNodeTurns.ts";
import type { NodeTurns } from "../src/rim/WorkflowNodeTurns.ts";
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

const LIMITS_LIMIT = testLimit(120_000);

const PROVIDER_WORDS = "The provider sent a malformed answer.";

interface Recorded {
  readonly calls: Array<string>;
}

const scripted = (
  recorded: Recorded,
  answers: {
    readonly prompt: Effect.Effect<NodeTurn>;
    readonly goOn: ReadonlyArray<NodeTurn>;
    readonly stopped?: () => boolean;
  }
): NodeTurns<never, never> => {
  let wentOn = 0;

  return {
    prompt: Effect.andThen(
      Effect.sync(() => recorded.calls.push("prompt")),
      answers.prompt
    ),
    goOn: (key) =>
      Effect.sync(() => {
        recorded.calls.push(`goOn:${key}`);
        const turn = answers.goOn[wentOn] ?? NodeTurn.Answered();
        wentOn += 1;

        return turn;
      }),
    hold: (round) =>
      Effect.sync(() => {
        recorded.calls.push(`hold:${String(round)}`);
      }),
    release: (round) =>
      Effect.sync(() => {
        recorded.calls.push(`release:${String(round)}`);
      }),
    stopped: Effect.sync(() => answers.stopped?.() ?? false),
    stop: Effect.sync(() => {
      recorded.calls.push("stop");
    }),
  };
};

const failedWith = (failure: RunFailureClass) =>
  NodeTurn.Failed({ failure, retried: false });

const unanswered = (reason: string, detail: Option.Option<string>) =>
  turnOfSubmission(
    Option.some({ answered: false, reason: Option.some(reason), detail })
  );

describe("a workflow node's turns", () => {
  it.effect("stops a node that runs past its time limit", () =>
    Effect.gen(function* () {
      const recorded: Recorded = { calls: [] };
      const fiber = yield* Effect.forkChild(
        superviseNode(
          scripted(recorded, { prompt: Effect.never, goOn: [] }),
          Option.some(Duration.minutes(5))
        )
      );

      yield* TestClock.adjust(Duration.minutes(4));

      const before = [...recorded.calls];

      yield* TestClock.adjust(Duration.minutes(1));

      const turn = yield* Fiber.join(fiber);

      expect({ before, after: recorded.calls, turn }).toStrictEqual({
        before: ["prompt"],
        after: ["prompt", "stop"],
        turn: NodeTurn.TimedOut({ limit: Duration.minutes(5) }),
      });
    })
  );

  it.effect("tries a run that died on a provider error once more", () =>
    Effect.gen(function* () {
      const recorded: Recorded = { calls: [] };
      const turn = yield* superviseNode(
        scripted(recorded, {
          prompt: Effect.succeed(failedWith("provider_error")),
          goOn: [NodeTurn.Answered()],
        }),
        Option.none()
      );

      expect({ calls: recorded.calls, turn }).toStrictEqual({
        calls: ["prompt", "goOn:retry"],
        turn: NodeTurn.Answered(),
      });
    })
  );

  it.effect(
    "fails a node whose run died twice, retrying a transport error only once",
    () =>
      Effect.gen(function* () {
        const recorded: Recorded = { calls: [] };
        const turn = yield* superviseNode(
          scripted(recorded, {
            prompt: Effect.succeed(failedWith("transport_error")),
            goOn: [failedWith("provider_error"), NodeTurn.Answered()],
          }),
          Option.none()
        );

        expect({ calls: recorded.calls, turn }).toStrictEqual({
          calls: ["prompt", "goOn:retry"],
          turn: NodeTurn.Failed({ failure: "provider_error", retried: true }),
        });
      })
  );

  it.effect(
    "does not try again a run that was stopped or failed for another reason",
    () =>
      Effect.gen(function* () {
        const outcomes = yield* Effect.forEach(
          [
            NodeTurn.Stopped(),
            failedWith("brain_restart"),
            failedWith("unknown"),
          ],
          (first) => {
            const recorded: Recorded = { calls: [] };

            return superviseNode(
              scripted(recorded, {
                prompt: Effect.succeed(first),
                goOn: [NodeTurn.Answered()],
              }),
              Option.none()
            ).pipe(Effect.map((turn) => ({ calls: recorded.calls, turn })));
          }
        );

        expect(outcomes).toStrictEqual([
          { calls: ["prompt"], turn: NodeTurn.Stopped() },
          {
            calls: ["prompt"],
            turn: NodeTurn.Failed({ failure: "brain_restart", retried: false }),
          },
          {
            calls: ["prompt"],
            turn: NodeTurn.Failed({ failure: "unknown", retried: false }),
          },
        ]);
      })
  );

  it.effect(
    "holds a node that hit a usage limit for fifteen minutes, then asks its child to go on",
    () =>
      Effect.gen(function* () {
        const recorded: Recorded = { calls: [] };
        const fiber = yield* Effect.forkChild(
          superviseNode(
            scripted(recorded, {
              prompt: Effect.succeed(failedWith("usage_limit")),
              goOn: [NodeTurn.Answered()],
            }),
            Option.none()
          )
        );

        yield* TestClock.adjust(Duration.minutes(14));

        const held = [...recorded.calls];

        yield* TestClock.adjust(Duration.minutes(1));

        const turn = yield* Fiber.join(fiber);

        expect({ held, after: recorded.calls, turn }).toStrictEqual({
          held: ["prompt", "hold:1"],
          after: ["prompt", "hold:1", "release:1", "goOn:resume:1"],
          turn: NodeTurn.Answered(),
        });
      })
  );

  it.effect("ends a usage hold when the node is stopped", () =>
    Effect.gen(function* () {
      const recorded: Recorded = { calls: [] };
      let stopped = false;
      const fiber = yield* Effect.forkChild(
        superviseNode(
          scripted(recorded, {
            prompt: Effect.succeed(failedWith("usage_limit")),
            goOn: [NodeTurn.Answered()],
            stopped: () => stopped,
          }),
          Option.none()
        )
      );

      yield* TestClock.adjust(Duration.minutes(2));
      stopped = true;
      yield* TestClock.adjust(Duration.seconds(5));

      const turn = yield* Fiber.join(fiber);

      expect({ calls: recorded.calls, turn }).toStrictEqual({
        calls: ["prompt", "hold:1"],
        turn: NodeTurn.Stopped(),
      });
    })
  );

  it.effect("counts a node's time limit across its usage hold", () =>
    Effect.gen(function* () {
      const recorded: Recorded = { calls: [] };
      const fiber = yield* Effect.forkChild(
        superviseNode(
          scripted(recorded, {
            prompt: Effect.succeed(failedWith("usage_limit")),
            goOn: [NodeTurn.Answered()],
          }),
          Option.some(Duration.minutes(10))
        )
      );

      yield* TestClock.adjust(NODE_USAGE_HOLD);

      const turn = yield* Fiber.join(fiber);

      expect({ calls: recorded.calls, turn }).toStrictEqual({
        calls: ["prompt", "hold:1", "stop"],
        turn: NodeTurn.TimedOut({ limit: Duration.minutes(10) }),
      });
    })
  );

  it.effect("reads how a node's submission settled", () =>
    Effect.sync(() => {
      expect([
        turnOfSubmission(Option.none()),
        turnOfSubmission(
          Option.some({
            answered: true,
            reason: Option.none(),
            detail: Option.none(),
          })
        ),
        unanswered(
          "model_error",
          Option.some("You have hit your usage limit.")
        ),
        unanswered("model_error", Option.some("socket hang up")),
        unanswered("model_error", Option.some(PROVIDER_WORDS)),
        unanswered("aborted", Option.none()),
        unanswered("aborted", Option.some("restart_limit")),
        unanswered("nothing_to_answer", Option.none()),
        unanswered(
          "interrupted",
          Option.some("The generation was interrupted in its stream phase")
        ),
        timedOutText(Duration.minutes(1)),
        failedRunText("provider_error", true),
      ]).toStrictEqual([
        NodeTurn.Unanswered(),
        NodeTurn.Answered(),
        failedWith("usage_limit"),
        failedWith("transport_error"),
        failedWith("provider_error"),
        NodeTurn.Unanswered(),
        NodeTurn.Unanswered(),
        NodeTurn.Unanswered(),
        NodeTurn.Unanswered(),
        "The node's thread was not done after 1 minute, its time limit, and was stopped.",
        "The node's run failed (provider_error), and failed again when it was tried once more.",
      ]);
    })
  );
});

const CODEMODE_TOOL = "codemode";

const FINISHED = "The workflow finished.";

const FLAKY = "Count the files, past one provider error.";

const BROKEN = "Count the files, past every provider error.";

const BROKEN_PLAIN = "Count the files plainly, past every provider error.";

const SLOW = "Count the files slowly.";

const retryScript = `export const meta = { name: "retries" };
const flaky = await agent.try(${JSON.stringify(FLAKY)}, { label: "Flaky" });
const broken = await agent.try(${JSON.stringify(BROKEN)}, { label: "Broken" });
const plain = await agent(${JSON.stringify(BROKEN_PLAIN)}, { label: "Plain" });
return { flaky: flaky.status, flakyValue: flaky.value, broken: broken.status, brokenReason: broken.reason, plain };`;

const slowScript = `export const meta = { name: "slow" };
const slow = await agent.try(${JSON.stringify(SLOW)}, { label: "Slow", timeoutMinutes: 0.02 });
return { status: slow.status, reason: slow.reason, value: slow.value, node: slow.node !== null };`;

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
              name: "Limits",
              description: "Run nodes that fail, retry and run out of time.",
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

const providerError = (): AssistantMessage =>
  fauxAssistantMessage("", {
    stopReason: "error",
    errorMessage: PROVIDER_WORDS,
  });

type NodeAnswer = (
  seen: Seen,
  asked: number
) => AssistantMessage | Promise<AssistantMessage>;

const BRIEFS = [FLAKY, BROKEN, BROKEN_PLAIN, SLOW];

const briefKeyOf = (seen: Seen): string => {
  const brief = briefOf(seen);

  return BRIEFS.find((candidate) => brief.includes(candidate)) ?? "";
};

const retryingNode: NodeAnswer = (seen, asked) => {
  const brief = briefKeyOf(seen);

  if (brief === FLAKY) {
    return asked === 1 ? providerError() : textTurn("Counted 3.");
  }

  return brief === BROKEN || brief === BROKEN_PLAIN
    ? providerError()
    : textTurn("Nothing was scripted.");
};

const drive = (
  brain: Brain,
  log: Array<Seen>,
  asked: Map<string, number>,
  script: string,
  node: NodeAnswer
) =>
  Effect.sync(() => {
    Option.map(brain.faux, (handle) => {
      handle.setResponses(
        Array.from({ length: 200 }, (): FauxResponseStep => async (context) => {
          const seen: Seen = {
            role: roleOf(context.messages),
            messages: [...context.messages],
          };

          log.push(seen);

          if (seen.role === "project") {
            return projectTurn(script)(seen);
          }

          if (seen.role !== "node") {
            return textTurn("Nothing was scripted.");
          }

          const key = briefKeyOf(seen);
          const count = (asked.get(key) ?? 0) + 1;

          asked.set(key, count);

          return await node(seen, count);
        })
      );
    });
  });

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { threadId: ThreadId, status: Schema.Finite }
) {}

const ids = (name: string) => ({
  projectId: ProjectId.make(`p-limits-${name}`),
  threadId: ThreadId.make(`t-limits-${name}`),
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
        title: Title.make("Limits"),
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

const statusesOf = (nodes: ReadonlyArray<WorkflowNode>) =>
  nodes.map((node) => node.status);

const startWorkflow = (name: string, script: string, node: NodeAnswer) =>
  Effect.gen(function* () {
    const dir = yield* tempDir(`cairn-e2e-node-limits-${name}-`);
    const root = path.join(dir, "project");
    const project = ids(name);
    const log: Array<Seen> = [];
    const asked = new Map<string, number>();

    mkdirSync(root);

    const brain = yield* Effect.acquireRelease(
      bootBrain({ dataDir: path.join(dir, "brain") }),
      (booted) => booted.stop
    );
    const device = yield* pairDevice(brain, "Limits laptop");

    yield* openProject(brain, device.token, project, root);
    yield* drive(brain, log, asked, script, node);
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

    return { brain, project, log, asked, workflowId: proposed.workflowId };
  });

type Started = Effect.Success<ReturnType<typeof startWorkflow>>;

const finishWorkflow = (started: Started) =>
  Effect.gen(function* () {
    const returned = returnedOf(yield* scriptResult(started.log));

    yield* idleIn(started.brain, started.project.threadId);

    const finished = yield* workflowWhen(
      started.brain,
      started.project.threadId,
      "the workflow to finish",
      (step) =>
        step.workflowId === started.workflowId &&
        step.workflow.status !== "proposed" &&
        step.workflow.status !== "approved" &&
        step.workflow.status !== "running"
    );

    return { returned, nodes: finished.workflow.nodes };
  });

describe("a workflow node's limits end to end", () => {
  it.live(
    "tries a node whose run died once more, and gives agent.try the reason and agent null when it dies again",
    () =>
      Effect.gen(function* () {
        const started = yield* startWorkflow(
          "retry",
          retryScript,
          retryingNode
        );
        const run = yield* finishWorkflow(started);

        expect({
          returned: run.returned,
          statuses: statusesOf(run.nodes),
          asked: [FLAKY, BROKEN, BROKEN_PLAIN].map((brief) =>
            started.asked.get(brief)
          ),
        }).toStrictEqual({
          returned: Option.some({
            flaky: "ok",
            flakyValue: "Counted 3.",
            broken: "failed",
            brokenReason:
              "The node's run failed (provider_error), and failed again when it was tried once more.",
            plain: null,
          }),
          statuses: ["done", "failed", "failed"],
          asked: [2, 2, 2],
        });
      }).pipe(Effect.scoped),
    LIMITS_LIMIT
  );

  it.live(
    "stops a node that runs past its time limit and tells agent.try it timed out",
    () =>
      Effect.gen(function* () {
        const hold = new EventTarget();
        const started = yield* startWorkflow(
          "timeout",
          slowScript,
          async () => {
            await once(hold, "release");

            return textTurn("Counted late.");
          }
        );

        yield* workflowWhen(
          started.brain,
          started.project.threadId,
          "the slow node to be stopped",
          (step) =>
            step.workflow.nodes.some((node) => node.status === "stopped")
        );
        hold.dispatchEvent(new Event("release"));

        const run = yield* finishWorkflow(started);

        expect({
          returned: run.returned,
          statuses: statusesOf(run.nodes),
        }).toStrictEqual({
          returned: Option.some({
            status: "failed",
            reason: timedOutText(Duration.millis(0.02 * 60_000)),
            value: null,
            node: true,
          }),
          statuses: ["stopped"],
        });
      }).pipe(Effect.scoped),
    LIMITS_LIMIT
  );
});
