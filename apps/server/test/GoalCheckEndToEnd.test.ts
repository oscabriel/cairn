import { mkdirSync } from "node:fs";
import path from "node:path";

import { BindGoal, Goal } from "@cairn/domain/aggregates/Goal";
import { CriterionId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import { GOAL_CHECK_TOOL } from "@cairn/domain/SubagentTools";
import { NO_LIMIT_BUDGET, Title } from "@cairn/domain/Types";
import type { CriterionSpec, PermissionMode } from "@cairn/domain/Types";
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

const CHECK_LIMIT = testLimit(120_000);

const SCRIPT_STEPS = 40;

const PROJECT = ProjectId.make("p-e2e-goal-check");

const THREAD = ThreadId.make("t-e2e-goal-check");

const green = CriterionId.make("green");

const red = CriterionId.make("red");

const shown = CriterionId.make("shown");

const CRITERIA: ReadonlyArray<CriterionSpec> = [
  {
    id: green,
    text: "The suite passes.",
    judge: {
      _tag: "command",
      argv: ["sh", "-c", "echo 12 passed"],
      expectExit: 0,
      timeoutSec: 30,
    },
  },
  {
    id: red,
    text: "The lint is clean.",
    judge: {
      _tag: "command",
      argv: ["sh", "-c", "echo 2 problems; exit 1"],
      expectExit: 0,
      timeoutSec: 30,
    },
  },
  { id: shown, text: "The page looks right.", judge: { _tag: "user" } },
];

const CHECKED_TEXT = [
  [
    "Queued 2 judge runs:",
    '- green (the command sh -c "echo 12 passed"): The suite passes.',
    '- red (the command sh -c "echo 2 problems; exit 1"): The lint is clean.',
  ].join("\n"),
  "Each leaves a verdict note in this conversation when it ends, and only that verdict sets the criterion met or not met. The note does not wake this thread: go on with your work, or end your turn and tell the user the goal is being checked.",
  "Judged by the user, so not queued: shown. Tell the user when it is ready to mark on the goal panel.",
].join("\n\n");

const ASKS_TEXT = [
  "No judge run was queued.",
  "Judged by a command, which this thread's permission mode asks about before it runs, so not queued: green, red. A command judge runs only in full access. Tell the user.",
  "Judged by the user, so not queued: shown. Tell the user when it is ready to mark on the goal panel.",
].join("\n\n");

class MessageRefused extends Schema.TaggedError<MessageRefused>()(
  "MessageRefused",
  { status: Schema.Finite }
) {}

const ask = (brain: Brain, token: string, text: string) =>
  postJson(
    `${brain.server.baseUrl}/api/threads/${THREAD}/messages`,
    { text },
    bearer(token)
  ).pipe(
    Effect.flatMap((reply) =>
      reply.status === 202
        ? Effect.void
        : Effect.die(new MessageRefused({ status: reply.status }))
    )
  );

const textOf = (message: Message): string => {
  if (message.role === "assistant") {
    return "";
  }

  return Predicate.isString(message.content)
    ? message.content
    : message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
};

const checkAnswers = (messages: ReadonlyArray<Message>) =>
  messages.flatMap((message) =>
    message.role === "toolResult" && message.toolName === GOAL_CHECK_TOOL
      ? [{ text: textOf(message), isError: message.isError }]
      : []
  );

const checking = (messages: ReadonlyArray<Message>): AssistantMessage =>
  checkAnswers(messages).length > 0
    ? textTurn("The goal is being checked.")
    : toolTurn([[GOAL_CHECK_TOOL, {}]]);

const scripted = (requests: Array<ReadonlyArray<Message>>) =>
  Array.from({ length: SCRIPT_STEPS }, (): FauxResponseStep => (context) => {
    requests.push([...context.messages]);

    return checking(context.messages);
  });

const stagedThread = Effect.fnUntraced(function* (
  mode: PermissionMode = "full-access"
) {
  const dir = yield* tempDir("cairn-e2e-goal-check-");
  const root = path.join(dir, "project");

  mkdirSync(root);

  const brain = yield* Effect.acquireRelease(
    bootBrain({ dataDir: path.join(dir, "brain"), fauxModels: ["faux-1"] }),
    (booted) => booted.stop
  );
  const device = yield* pairDevice(brain, "Goal check laptop");

  yield* withApi(brain, device.token, (api) =>
    Effect.gen(function* () {
      yield* api.AddProject({
        projectId: PROJECT,
        title: Title.make("Release"),
        root,
        isScratch: false,
      });
      yield* api.LaunchProjectThread(
        {
          threadId: THREAD,
          projectId: PROJECT,
          launch: {
            title: Option.none(),
            model: Option.some(FAUX_MODEL),
            workspace: {
              _tag: "ProjectCheckout",
              branch: Option.none(),
              path: Option.none(),
            },
            modeCeiling: "full-access",
            permissions: { mode, allow: [] },
            budget: NO_LIMIT_BUDGET,
          },
        },
        { consistency: "strong" }
      );
    })
  );
  yield* brain.access.run(
    Effect.gen(function* () {
      const goals = yield* Goal;

      yield* goals.send(
        new BindGoal({
          threadId: THREAD,
          origin: Option.none(),
          objective: "Ship the release",
          criteria: CRITERIA,
        })
      );
    })
  );

  return { brain, device };
});

describe("goal_check end to end", () => {
  it.live(
    "runs each command judge in the thread's folder, records met and not met with the evidence, and leaves verdict notes the next turn reads",
    () =>
      Effect.gen(function* () {
        const { brain, device } = yield* stagedThread();
        const requests: Array<ReadonlyArray<Message>> = [];

        Option.map(brain.faux, (handle) => {
          handle.setResponses(scripted(requests));
        });
        yield* ask(brain, device.token, "Check the goal.");

        const told = yield* eventually(
          "goal_check to answer the model",
          Effect.sync(() => requests.flatMap(checkAnswers)),
          (found) => found.length > 0
        );
        const panel = yield* withApi(brain, device.token, (api) =>
          eventually(
            "both command verdicts to be recorded",
            api.GoalPanelView.get(THREAD),
            (found) =>
              found !== null && found.tally.met + found.tally.notMet === 2
          )
        );
        const criteria =
          panel?.goal._tag === "Bound"
            ? panel.goal.criteria.map((criterion) => ({
                id: criterion.spec.id,
                state: criterion.state,
                exitCode: Option.flatMap(
                  criterion.verdict,
                  (verdict) => verdict.evidence.exitCode
                ),
                outputTail: Option.flatMap(
                  criterion.verdict,
                  (verdict) => verdict.evidence.outputTail
                ),
              }))
            : [];
        const before = requests.length;

        yield* ask(brain, device.token, "What did the judges say?");

        const later = yield* eventually(
          "the next turn to read the verdict notes",
          Effect.sync(() => requests.slice(before)),
          (found) => found.length > 0
        );
        const read = (later[0] ?? []).map(textOf).join("\n");

        expect({
          told,
          criteria,
          tally: panel?.tally,
          greenNote: read.includes(
            `found criterion green ("The suite passes.") met.`
          ),
          redNote: read.includes(
            `found criterion red ("The lint is clean.") not met.`
          ),
          redTail: read.includes("Output ends:\n2 problems"),
        }).toStrictEqual({
          told: [{ text: CHECKED_TEXT, isError: false }],
          criteria: [
            {
              id: green,
              state: "met",
              exitCode: Option.some(0),
              outputTail: Option.some("12 passed"),
            },
            {
              id: red,
              state: "not_met",
              exitCode: Option.some(1),
              outputTail: Option.some("2 problems"),
            },
            {
              id: shown,
              state: "pending",
              exitCode: Option.none(),
              outputTail: Option.none(),
            },
          ],
          tally: { met: 1, notMet: 1, total: 3 },
          greenNote: true,
          redNote: true,
          redTail: true,
        });
      }).pipe(Effect.scoped),
    CHECK_LIMIT
  );

  it.live(
    "queues no command judge where a command asks first, and says so",
    () =>
      Effect.gen(function* () {
        const { brain, device } = yield* stagedThread("auto-accept-edits");
        const requests: Array<ReadonlyArray<Message>> = [];

        Option.map(brain.faux, (handle) => {
          handle.setResponses(scripted(requests));
        });
        yield* ask(brain, device.token, "Check the goal.");

        const told = yield* eventually(
          "goal_check to answer the model",
          Effect.sync(() => requests.flatMap(checkAnswers)),
          (found) => found.length > 0
        );
        const runs = yield* brain.access.run(
          Effect.gen(function* () {
            const goals = yield* Goal;
            const goal = yield* goals.get(THREAD);

            return goal._tag === "Bound" ? goal.judgeRuns.length : -1;
          })
        );

        expect({ told, runs }).toStrictEqual({
          told: [{ text: ASKS_TEXT, isError: false }],
          runs: 0,
        });
      }).pipe(Effect.scoped),
    CHECK_LIMIT
  );
});
