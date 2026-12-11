import { ApprovalId, CriterionId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import type { ApprovalSignal, ConversationSpec } from "@cairn/domain/Ports";
import { PROPOSE_GOAL_TOOL } from "@cairn/domain/SubagentTools";
import { ModelSpec } from "@cairn/domain/Types";
import type { CriterionSpec, ThreadRole } from "@cairn/domain/Types";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { ToolTask } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import type { Array as Arr } from "effect";
import { Effect, Layer, Option, Queue, Result, Schema } from "effect";

import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  GOAL_ACCEPTED_TEXT,
  GOAL_DECLINED_TEXT,
  GOAL_DUPLICATE_TEXT,
  GOAL_NEEDS_RUBRIC_TEXT,
  GOAL_REFUSED_ROLE_TEXT,
  GOAL_USER_EXTRAS_TEXT,
  GoalOperations,
  GoalProposalDetails,
  GoalProposalRefused,
  goalProposalOf,
  GoalTools,
  ProposeGoalArgs,
} from "../src/tools/GoalTools.ts";
import type { GoalOutcome, GoalProposal } from "../src/tools/GoalTools.ts";
import {
  request,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";
import type { Kit } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const GOAL_LIMIT = testLimit(20_000);

const CODEMODE_TOOL = "codemode";

const APPROVAL = ApprovalId.make("tool.t1");

const OBJECTIVE = "Ship the release";

const tests = CriterionId.make("tests");

const notes = CriterionId.make("notes");

const ARGS = {
  objective: `  ${OBJECTIVE} `,
  criteria: [
    { id: " tests ", text: " The test suite passes. ", judge: "user" },
    {
      id: "notes",
      text: "The release notes name every change.",
      judge: "model",
      model: " opencode-go/judge-1 ",
      rubric: "The notes list each merged change.",
    },
  ],
};

const CRITERIA: Arr.NonEmptyReadonlyArray<CriterionSpec> = [
  { id: tests, text: "The test suite passes.", judge: { _tag: "user" } },
  {
    id: notes,
    text: "The release notes name every change.",
    judge: {
      _tag: "model",
      spec: Option.some(ModelSpec.make("opencode-go/judge-1")),
      rubric: "The notes list each merged change.",
    },
  },
];

const decodeArgs = Schema.decodeUnknownResult(ProposeGoalArgs);

const decodeDetails = Schema.decodeUnknownOption(GoalProposalDetails);

const proposalOf = (args: unknown): Result.Result<GoalProposal, string> =>
  Result.flatMap(
    Result.mapError(decodeArgs(args), (issue) => issue.message),
    (decoded) => goalProposalOf(decoded, thread("thr_goal"), APPROVAL)
  );

const criterionOf = (overrides: object) => ({
  objective: OBJECTIVE,
  criteria: [{ id: "c1", text: "Done.", judge: "user", ...overrides }],
});

describe("propose_goal's arguments", () => {
  it("trims the objective and each criterion and keeps each judge", () => {
    assert.deepStrictEqual(
      proposalOf(ARGS),
      Result.succeed({
        threadId: thread("thr_goal"),
        approvalId: APPROVAL,
        objective: OBJECTIVE,
        criteria: CRITERIA,
      })
    );
  });

  it("judges a model criterion that names no model on the judge model", () => {
    assert.deepStrictEqual(
      Result.map(
        proposalOf(criterionOf({ judge: "model", rubric: "It is done." })),
        (proposal) => proposal.criteria[0].judge
      ),
      Result.succeed({
        _tag: "model" as const,
        spec: Option.none(),
        rubric: "It is done.",
      })
    );
  });

  it("refuses a model judge without a rubric, and a user judge with model fields", () => {
    assert.deepStrictEqual(
      [
        proposalOf(criterionOf({ judge: "model" })),
        proposalOf(criterionOf({ rubric: "It is done." })),
        proposalOf(criterionOf({ model: "faux/faux-1" })),
      ],
      [
        Result.fail(GOAL_NEEDS_RUBRIC_TEXT(0)),
        Result.fail(GOAL_USER_EXTRAS_TEXT(0)),
        Result.fail(GOAL_USER_EXTRAS_TEXT(0)),
      ]
    );
  });

  it("refuses two criteria with one id, after trimming", () => {
    assert.deepStrictEqual(
      proposalOf({
        objective: OBJECTIVE,
        criteria: [
          { id: "tests", text: "One.", judge: "user" },
          { id: " tests", text: "Two.", judge: "user" },
        ],
      }),
      Result.fail(GOAL_DUPLICATE_TEXT("tests"))
    );
  });

  it("takes only the user or a model as a judge, and at least one criterion", () => {
    const refused = [
      criterionOf({ judge: "command", argv: ["pnpm", "test"] }),
      { objective: OBJECTIVE, criteria: [] },
      { objective: "   ", criteria: ARGS.criteria },
      criterionOf({ id: "has space" }),
    ].map((args) => Result.isFailure(proposalOf(args)));

    assert.deepStrictEqual(refused, [true, true, true, true]);
  });
});

type Propose = (
  proposal: GoalProposal
) => Effect.Effect<void, GoalProposalRefused>;

interface Rig {
  readonly kit: Kit;
  readonly proposed: Queue.Queue<GoalProposal>;
}

const rigWith = Effect.fnUntraced(function* (
  answer: Propose = () => Effect.void
) {
  const proposed = yield* Queue.unbounded<GoalProposal>();
  const operations = Layer.succeed(
    GoalOperations,
    GoalOperations.of({
      propose: (proposal) =>
        Effect.andThen(Queue.offer(proposed, proposal), answer(proposal)),
    })
  );
  const kit = yield* startKit({
    goalTools: GoalTools.layerNoDeps.pipe(Layer.provide(operations)),
  });

  return { kit, proposed } satisfies Rig;
});

const roleSpec = (
  threadId: ThreadId,
  dir: string,
  role: ThreadRole
): ConversationSpec => ({ ...specOf(threadId, dir), role });

const start = Effect.fnUntraced(function* (
  rig: Rig,
  threadId: ThreadId,
  role: ThreadRole = "project"
) {
  const { pi } = yield* rig.kit.current;

  yield* pi.createConversation(roleSpec(threadId, rig.kit.dir, role));
  rig.kit.faux.setResponses([
    toolTurn([[PROPOSE_GOAL_TOOL, ARGS]]),
    textTurn("Going on."),
  ]);
  yield* pi.submitTurn({
    threadId,
    requestId: request(`req_${threadId}`),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some("Set a goal for the release."),
    attachments: [],
  });
});

interface Seen {
  readonly text: string;
  readonly isError: boolean;
  readonly outcome: Option.Option<GoalOutcome>;
}

const resultOf = (entries: ReadonlyArray<EntryRecord>): Option.Option<Seen> =>
  Option.fromUndefinedOr(
    entries
      .flatMap((entry) =>
        entry.kind === "pi.tool-result" ? (entry.model ?? []) : []
      )
      .flatMap((message): ReadonlyArray<Seen> =>
        message.role === "toolResult" && message.toolName === PROPOSE_GOAL_TOOL
          ? [
              {
                text: message.content
                  .flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join("\n"),
                isError: message.isError,
                outcome: Option.map(
                  decodeDetails(message.details),
                  (details) => details.outcome
                ),
              },
            ]
          : []
      )[0]
  );

const codemodeTextOf = (entries: ReadonlyArray<EntryRecord>): string =>
  entries
    .flatMap((entry) =>
      entry.kind === "pi.tool-result" ? (entry.model ?? []) : []
    )
    .flatMap((message) =>
      message.role === "toolResult" && message.toolName === CODEMODE_TOOL
        ? message.content.flatMap((part) =>
            part.type === "text" ? [part.text] : []
          )
        : []
    )
    .join("\n");

const sleepingTools = (pi: PiHarness["Service"]) =>
  Effect.map(
    pi.inspect,
    (inspection) =>
      inspection.tasks.filter(
        (task) =>
          task.record.kind === ToolTask.definition.name &&
          task.record.state.status === "sleeping"
      ).length
  );

const goalAnswer = (
  decision: "accept" | "decline",
  note: Option.Option<string>
): ApprovalSignal => ({
  _tag: "Answered",
  kind: "goal_criteria",
  answer: { _tag: "goal_criteria", decision, note },
});

const answeredWith = (signal: ApprovalSignal, reopen = false) =>
  Effect.gen(function* () {
    const rig = yield* rigWith();
    const threadId = thread("thr_goal_answered");

    yield* start(rig, threadId);

    const proposal = yield* Queue.take(rig.proposed);
    const before = yield* rig.kit.current;
    const parked = yield* sleepingTools(before.pi);
    const { pi } = reopen ? yield* rig.kit.crashAndReopen : before;
    const outcome = yield* pi.signalApproval({
      threadId,
      approvalId: proposal.approvalId,
      key: request(`sig_${threadId}`),
      signal,
    });

    yield* pi.waitForIdle(threadId);

    return {
      proposal,
      parked,
      outcome,
      result: resultOf(yield* pi.readEntries(threadId)),
      proposedAgain: yield* Queue.size(rig.proposed),
    };
  });

describe("propose_goal", () => {
  it.effect(
    "proposes a project thread's goal once, parks, and tells the model the goal is set once the user accepts it",
    () =>
      Effect.gen(function* () {
        const seen = yield* answeredWith(
          goalAnswer("accept", Option.none()),
          true
        );

        assert.deepStrictEqual(
          {
            proposal: {
              threadId: seen.proposal.threadId,
              objective: seen.proposal.objective,
              criteria: seen.proposal.criteria,
            },
            parked: seen.parked,
            outcome: seen.outcome,
            result: seen.result,
            proposedAgain: seen.proposedAgain,
          },
          {
            proposal: {
              threadId: thread("thr_goal_answered"),
              objective: OBJECTIVE,
              criteria: CRITERIA,
            },
            parked: 1,
            outcome: "delivered",
            result: Option.some({
              text: GOAL_ACCEPTED_TEXT(OBJECTIVE, CRITERIA),
              isError: false,
              outcome: Option.some<GoalOutcome>("accepted"),
            }),
            proposedAgain: 0,
          }
        );
      }).pipe(Effect.scoped),
    GOAL_LIMIT
  );

  it.effect(
    "returns the user's note to the model when they decline the goal",
    () =>
      Effect.gen(function* () {
        const seen = yield* answeredWith(
          goalAnswer("decline", Option.some("Leave the notes out."))
        );

        assert.deepStrictEqual(
          seen.result,
          Option.some({
            text: GOAL_DECLINED_TEXT(Option.some("Leave the notes out.")),
            isError: false,
            outcome: Option.some<GoalOutcome>("declined"),
          })
        );
      }).pipe(Effect.scoped),
    GOAL_LIMIT
  );

  it.effect(
    "is offered to a project thread only, and refuses another role's call from code mode without proposing",
    () =>
      Effect.gen(function* () {
        const roles: ReadonlyArray<ThreadRole> = [
          "project",
          "scratch",
          "subagent",
          "workflow_node",
          "judge",
        ];
        const rig = yield* rigWith();
        const { pi } = yield* rig.kit.current;
        const seen = yield* Effect.forEach(roles, (role) =>
          Effect.gen(function* () {
            const threadId = thread(`thr_goal_${role}`);
            const offered: Array<ReadonlyArray<string>> = [];

            yield* pi.createConversation(roleSpec(threadId, rig.kit.dir, role));
            rig.kit.faux.setResponses([
              (context) => {
                offered.push(
                  getCurrentTools(context.messages).map((tool) => tool.name)
                );

                return role === "project"
                  ? textTurn("Nothing to propose.")
                  : toolTurn([
                      [
                        CODEMODE_TOOL,
                        {
                          code: `return await tools.${PROPOSE_GOAL_TOOL}(${JSON.stringify(ARGS)});`,
                        },
                      ],
                    ]);
              },
              textTurn("Going on."),
            ]);
            yield* pi.submitTurn({
              threadId,
              requestId: request(`req_${threadId}`),
              kind: "follow_up",
              inputKind: "user",
              text: Option.some("Set a goal for the release."),
              attachments: [],
            });
            yield* pi.waitForIdle(threadId);

            const said = codemodeTextOf(yield* pi.readEntries(threadId));

            return {
              role,
              offered: (offered[0] ?? []).includes(PROPOSE_GOAL_TOOL),
              refused:
                role === "project" ||
                said.includes(GOAL_REFUSED_ROLE_TEXT(role)),
            };
          })
        );

        assert.deepStrictEqual(
          {
            seen,
            proposed: yield* Queue.size(rig.proposed),
          },
          {
            seen: roles.map((role) => ({
              role,
              offered: role === "project",
              refused: true,
            })),
            proposed: 0,
          }
        );
      }).pipe(Effect.scoped),
    GOAL_LIMIT
  );

  it.effect(
    "says why the brain refused a proposal and parks nothing",
    () =>
      Effect.gen(function* () {
        const message =
          "Criterion notes names faux/faux-1, this thread's own model.";
        const rig = yield* rigWith((proposal) =>
          Effect.fail(
            new GoalProposalRefused({
              approvalId: proposal.approvalId,
              reason: "own_model",
              message,
            })
          )
        );
        const threadId = thread("thr_goal_refused");
        const { pi } = yield* rig.kit.current;

        yield* start(rig, threadId);
        yield* pi.waitForIdle(threadId);

        assert.deepStrictEqual(
          {
            result: resultOf(yield* pi.readEntries(threadId)),
            parked: yield* sleepingTools(pi),
          },
          {
            result: Option.some({
              text: `${message} Nothing was proposed.`,
              isError: true,
              outcome: Option.none(),
            }),
            parked: 0,
          }
        );
      }).pipe(Effect.scoped),
    GOAL_LIMIT
  );
});
