import { ApprovalId, CriterionId, JudgeRunId } from "@cairn/domain/Ids";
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
import { DateTime, Effect, Layer, Option, Queue, Result, Schema } from "effect";

import type { PiHarness } from "../src/pi/PiHarness.ts";
import {
  GOAL_DECLINED_TEXT,
  GOAL_DUPLICATE_TEXT,
  GOAL_NEEDS_RUBRIC_TEXT,
  GOAL_REFUSED_ROLE_TEXT,
  GoalChecks,
  goalCheckText,
  GoalOperations,
  GoalProposalDetails,
  GoalProposalRefused,
  goalProposalOf,
  GoalTools,
  ProposeGoalArgs,
  verdictNoteText,
} from "../src/tools/GoalTools.ts";
import type { GoalOutcome, GoalProposal } from "../src/tools/GoalTools.ts";
import { toolParameters } from "../src/tools/SchemaParams.ts";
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
    {
      id: "build",
      text: "The build passes.",
      judge: "command",
      argv: ["pnpm", "build"],
    },
  ],
};

const USER_CRITERION: CriterionSpec = {
  id: tests,
  text: "The test suite passes.",
  judge: { _tag: "user" },
};

const MODEL_CRITERION: CriterionSpec = {
  id: notes,
  text: "The release notes name every change.",
  judge: {
    _tag: "model",
    spec: Option.some(ModelSpec.make("opencode-go/judge-1")),
    rubric: "The notes list each merged change.",
  },
};

const COMMAND_CRITERION: CriterionSpec = {
  id: CriterionId.make("build"),
  text: "The build passes.",
  judge: {
    _tag: "command",
    argv: ["pnpm", "build"],
    expectExit: 0,
    timeoutSec: 600,
  },
};

const CRITERIA: Arr.NonEmptyReadonlyArray<CriterionSpec> = [
  USER_CRITERION,
  MODEL_CRITERION,
  COMMAND_CRITERION,
];

const ACCEPTED_TEXT = [
  'The user accepted the goal "Ship the release". It is now this thread\'s goal, with 3 criteria:',
  "- tests (the user): The test suite passes.",
  "- notes (a model judge on opencode-go/judge-1): The release notes name every change.",
  "- build (the command pnpm build): The build passes.",
  "Work toward it. A criterion is met only when its judge records a verdict: call goal_check when the work is ready for its model and command judges, and tell the user when one they judge is ready to mark on the goal panel.",
].join("\n");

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

  it("judges a command criterion with its argv, exit code and time limit, defaulting to exit 0 within 600 seconds", () => {
    assert.deepStrictEqual(
      [
        criterionOf({ judge: "command", argv: ["pnpm", "test"] }),
        criterionOf({
          judge: "command",
          argv: ["sh", "-c", "exit 3"],
          expect_exit: 3,
          timeout_sec: 3600,
        }),
      ].map((args) =>
        Result.map(proposalOf(args), (proposal) => proposal.criteria[0].judge)
      ),
      [
        Result.succeed({
          _tag: "command" as const,
          argv: ["pnpm", "test"] as const,
          expectExit: 0,
          timeoutSec: 600,
        }),
        Result.succeed({
          _tag: "command" as const,
          argv: ["sh", "-c", "exit 3"] as const,
          expectExit: 3,
          timeoutSec: 3600,
        }),
      ]
    );
  });

  it("refuses a model judge without a rubric, a command judge without argv, and fields that belong to another judge", () => {
    assert.deepStrictEqual(
      [
        proposalOf(criterionOf({ judge: "model" })),
        proposalOf(criterionOf({ judge: "command" })),
        proposalOf(criterionOf({ rubric: "It is done." })),
        proposalOf(criterionOf({ model: "faux/faux-1", timeout_sec: 60 })),
        proposalOf(
          criterionOf({
            judge: "model",
            rubric: "It is done.",
            argv: ["pnpm", "test"],
          })
        ),
        proposalOf(
          criterionOf({
            judge: "command",
            argv: ["pnpm", "test"],
            rubric: "It is done.",
          })
        ),
      ],
      [
        Result.fail(GOAL_NEEDS_RUBRIC_TEXT(0)),
        Result.fail(
          'criteria[0].argv: a command judge needs the command as an argv list, such as ["pnpm", "test"]. It runs without a shell in the thread\'s folder. Nothing was proposed.'
        ),
        Result.fail(
          "criteria[0]: rubric is not for a criterion the user judges. Drop it, or change the judge. Nothing was proposed."
        ),
        Result.fail(
          "criteria[0]: model, timeout_sec are not for a criterion the user judges. Drop them, or change the judge. Nothing was proposed."
        ),
        Result.fail(
          "criteria[0]: argv is not for a model judge. Drop it, or change the judge. Nothing was proposed."
        ),
        Result.fail(
          "criteria[0]: rubric is not for a command judge. Drop it, or change the judge. Nothing was proposed."
        ),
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

  it("takes only the user, a model or a command as a judge, at least one criterion, and a command within its limits", () => {
    const refused = [
      criterionOf({ judge: "verifier" }),
      { objective: OBJECTIVE, criteria: [] },
      { objective: "   ", criteria: ARGS.criteria },
      criterionOf({ id: "has space" }),
      criterionOf({ judge: "command", argv: [] }),
      criterionOf({ judge: "command", argv: ["pnpm", ""] }),
      criterionOf({ judge: "command", argv: ["pnpm"], timeout_sec: 3601 }),
      criterionOf({ judge: "command", argv: ["pnpm"], expect_exit: 256 }),
    ].map((args) => Result.isFailure(proposalOf(args)));

    assert.deepStrictEqual(refused, [
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it("describes its criteria once, with no positional items a strict provider would refuse", () => {
    const schema = JSON.stringify(toolParameters(ProposeGoalArgs));

    assert.deepStrictEqual(
      {
        prefixItems: schema.includes("prefixItems"),
        rubricDescriptions: schema.split("Model judges only, and required")
          .length,
      },
      { prefixItems: false, rubricDescriptions: 2 }
    );
  });

  it("tells the model what the user said when they decline, with or without a note", () => {
    assert.deepStrictEqual(
      [
        GOAL_DECLINED_TEXT(Option.none()),
        GOAL_DECLINED_TEXT(Option.some("Leave the notes out.")),
      ],
      [
        "The user declined the goal, so no goal was set. Ask the user what they want before proposing another.",
        'The user declined the goal, so no goal was set. Their note: "Leave the notes out." Propose a revised goal that does what the note says, or ask the user what they want.',
      ]
    );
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
  const checks = Layer.succeed(
    GoalChecks,
    GoalChecks.of({ check: () => Effect.succeed([]) })
  );
  const kit = yield* startKit({
    goalTools: GoalTools.layerNoDeps.pipe(
      Layer.provide(Layer.merge(operations, checks))
    ),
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
    "proposes a project thread's goal, parks through a crash, and tells the model the goal is set once the user accepts it",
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
              text: ACCEPTED_TEXT,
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
            text: 'The user declined the goal, so no goal was set. Their note: "Leave the notes out." Propose a revised goal that does what the note says, or ask the user what they want.',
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

describe("goal_check's words", () => {
  it("lists the runs it queued and names the criteria it left alone", () => {
    const [user, model, command] = [
      USER_CRITERION,
      MODEL_CRITERION,
      COMMAND_CRITERION,
    ];

    assert.deepStrictEqual(
      [
        goalCheckText([
          { criterion: command, status: "queued" },
          { criterion: model, status: "already_queued" },
          { criterion: user, status: "user" },
        ]),
        goalCheckText([{ criterion: user, status: "user" }]),
      ],
      [
        [
          "Queued 1 judge run:\n- build (the command pnpm build): The build passes.",
          "Each leaves a verdict note in this conversation when it ends, and only that verdict sets the criterion met or not met. The note does not wake this thread: go on with your work, or end your turn and tell the user the goal is being checked.",
          "Already being judged, so not queued again: notes. Its verdict note is still to come.",
          "Judged by the user, so not queued: tests. Tell the user when it is ready to mark on the goal panel.",
        ].join("\n\n"),
        [
          "No judge run was queued.",
          "Judged by the user, so not queued: tests. Tell the user when it is ready to mark on the goal panel.",
        ].join("\n\n"),
      ]
    );
  });

  it("says what a verdict note's judge found, and when nothing was recorded", () => {
    const verdict = {
      ok: true,
      judge: "model" as const,
      judgeRunId: Option.some(JudgeRunId.make("judge.4.1")),
      evidence: {
        exitCode: Option.none(),
        outputTail: Option.none(),
        commit: Option.none(),
        model: Option.some(ModelSpec.make("opencode-go/judge-1")),
        note: Option.some("The notes list all six changes."),
      },
      at: DateTime.makeUnsafe(0),
    };
    const note = {
      _tag: "Verdict" as const,
      judgeRunId: JudgeRunId.make("judge.4.1"),
      criterionId: notes,
      criterion: "The release notes name every change.",
      verdict,
      recorded: true,
    };

    assert.deepStrictEqual(
      [
        verdictNoteText(note),
        verdictNoteText({
          ...note,
          recorded: false,
          verdict: {
            ...verdict,
            ok: false,
            judge: "command",
            evidence: {
              ...verdict.evidence,
              exitCode: Option.some(1),
              outputTail: Option.some("2 problems"),
              note: Option.none(),
            },
          },
        }),
      ],
      [
        [
          'Cairn note: judge run judge.4.1 found criterion notes ("The release notes name every change.") met.\nJudge: a model judge on opencode-go/judge-1.',
          "Evidence: The notes list all six changes.",
        ].join("\n\n"),
        [
          'Cairn note: judge run judge.4.1 found criterion notes ("The release notes name every change.") not met. Nothing was recorded: the goal changed or a later check replaced this run after it was queued. Call goal_check again for the criterion as it stands.\nJudge: its command, which exited 1.',
          "Output ends:\n2 problems",
        ].join("\n\n"),
      ]
    );
  });
});
