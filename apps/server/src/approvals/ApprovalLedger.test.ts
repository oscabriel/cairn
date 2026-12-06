import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { TaskId } from "@cairn/protocol/Ids";
import { ModelSpec } from "@cairn/protocol/ModelSpecs";
import { ApprovalsDocument, WorkflowLaunch } from "@cairn/protocol/Policy";
import type { ApprovalDecision } from "@cairn/protocol/Policy";
import { DEFAULT_BUDGET } from "@cairn/protocol/Spend";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import type { ConversationId } from "@earendil-works/pi-durable";
import {
  createSession,
  defineDoc,
  defineTask,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { commitWrites } from "@earendil-works/pi-durable/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate, Result, Schema } from "effect";

import {
  Approvals,
  migrateApprovals,
  ThreadMeta,
  ThreadReceipt,
} from "../brain/CairnDocs.ts";
import type {
  ApprovalPayloadState,
  ApprovalRecord,
  ApprovalsState,
  JsonRecord,
} from "../brain/CairnDocs.ts";
import { piTaskId } from "../brain/PiIds.ts";
import {
  ChildDoc,
  EscalationsDoc,
  plainCopy,
  SubagentsDoc,
} from "../brain/SubagentDocs.ts";
import { WorkflowsDoc } from "../brain/WorkflowsDoc.ts";
import { escalateIn, mirrorIdOf } from "../subagents/QuestionRoute.ts";
import { proposedRecord } from "../workflows/WorkflowDocs.ts";
import {
  copyRecord,
  UNDECIDED,
  expirePending,
  applyAnswer,
  heldByRun,
  RELAYED_QUESTION_TOOL,
  cancelStoppedApprovals,
  answerApproval,
  cancelAbandonedApprovals,
} from "./ApprovalLedger.ts";
import type { RecordAnswer } from "./ApprovalLedger.ts";

const context = BACKGROUND_CONTEXT;

const decodeFixture = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Record(
        Schema.String,
        Schema.Record(Schema.String, Schema.Json)
      ),
    })
  )
);

const v1 = decodeFixture(
  readFileSync(
    path.join(import.meta.dirname, "fixtures", "approvals-v1.json"),
    "utf-8"
  )
);

const copied = copyJson(v1);

const fixture: JsonRecord =
  Predicate.isObject(copied) && !Array.isArray(copied) ? copied : {};

const ApprovalsV1 = defineDoc<JsonRecord>({
  kind: "cairn.approvals",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

const decodeDocument = Schema.decodeUnknownResult(ApprovalsDocument);

const IdleTask = defineTask<Record<string, never>, { phase: "idle" }, null>({
  name: "cairn.test.idle",
  version: 1,
  initial: () => ({ phase: "idle" }),
  phases: {
    idle: async () => {
      await Promise.resolve();
    },
  },
  abort: async () => {
    await Promise.resolve();
  },
});

const withSession = async <A>(
  file: string,
  use: (session: ReturnType<typeof createSession>) => Promise<A>
): Promise<A> => {
  const session = createSession(await openNodeSqliteStorage(file));

  try {
    return await use(session);
  } finally {
    await session.close(context);
  }
};

const writeV1Store = async (file: string): Promise<ConversationId> =>
  await withSession(
    file,
    async (session) =>
      await session.commit(async (tx) => {
        const conversation = await tx.createConversation({
          ownership: { kind: "ownerless" },
        });

        const doc = await tx.doc(ApprovalsV1, conversation.id);

        doc.items = fixture.items ?? {};

        return conversation.id;
      }, context)
  );

const byUser = (
  decision: ApprovalDecision,
  reason: Option.Option<string> = Option.none()
): RecordAnswer => ({
  decision,
  by: { kind: "user" },
  reason,
  answers: Option.none(),
  launch: Option.none(),
});

const record = (fields: Partial<ApprovalRecord> = {}): ApprovalRecord => ({
  id: "call-7",
  toolTaskId: 7,
  tool: "ask_user",
  kind: "user-input",
  summary: "Which database?",
  status: "pending",
  askedAt: 1000,
  expiresAt: 2000,
  answeredAt: null,
  run: null,
  executorRequestId: null,
  ...UNDECIDED,
  ...fields,
});

const LAUNCH = WorkflowLaunch.make({
  type: "workflow",
  workflowId: "wf-7",
  name: "kit-flow",
  description: "A kit workflow",
  phases: [],
  scriptHash: "sha256-abc",
  scriptRef: "task-7",
  args: {},
  callSites: [],
  nodes: { count: 1, unbounded: false },
  estimate: null,
  envelope: {
    scriptHash: "sha256-abc",
    maxNodes: 1,
    maxConcurrent: 8,
    models: [
      {
        spec: ModelSpec.make("faux/scripted"),
        readonly: false,
        arms: "host",
      },
    ],
    modes: ["full-access"],
    writes: [],
    budget: DEFAULT_BUDGET,
  },
});

const LAUNCH_PAYLOAD = plainCopy(Schema.encodeSync(WorkflowLaunch)(LAUNCH));

describe("cairn.approvals version 1 to 2", () => {
  it.live(
    "a phase 1 store reads back as version 2, and stays version 2 once written",
    () =>
      Effect.promise(async () => {
        const root = mkdtempSync(path.join(tmpdir(), "cairn-approvals-v1-"));
        const file = path.join(root, "brain.sqlite");

        try {
          const conversationId = await writeV1Store(file);

          const migrated = await withSession(
            file,
            async (session) =>
              await session.snapshot(Approvals, conversationId, context)
          );

          const items = migrated?.items ?? {};

          for (const [id, before] of Object.entries(v1.items)) {
            const after: JsonRecord = { ...items[id] };

            assert.deepStrictEqual<unknown>(
              Object.fromEntries(
                Object.keys(before).map((key) => [key, after[key]])
              ),
              before
            );
          }

          assert.deepStrictEqual(
            Object.values(items).map((item) => [
              item.id,
              item.status,
              item.decidedBy,
              item.answer?.decision ?? null,
            ]),
            [
              [
                "call-11",
                "accepted",
                { kind: "mode", mode: "full-access" },
                "accept",
              ],
              ["call-12", "accepted", { kind: "user" }, "accept"],
              ["call-13", "declined", { kind: "user" }, "decline"],
              ["call-14", "expired", { kind: "expiry" }, null],
              ["call-15", "pending", null, null],
            ]
          );

          for (const item of Object.values(items)) {
            assert.deepInclude(item, {
              payload: null,
              reason: null,
              route: "user",
              escalatedAt: null,
              supersedes: null,
              started: null,
              briefHash: null,
              mirrorOf: null,
            });
          }

          assert.isTrue(Result.isSuccess(decodeDocument(migrated)));

          const outcome = await withSession(
            file,
            async (session) =>
              await Effect.runPromise(
                answerApproval(
                  session,
                  conversationId,
                  "call-15",
                  byUser("decline", Option.some("not today")),
                  1_761_600_500_000
                )
              )
          );

          assert.strictEqual(outcome, "answered");

          const reread = await withSession(file, async (session) => {
            const current = await session.snapshot(
              Approvals,
              conversationId,
              context
            );

            const old = await session
              .snapshot(ApprovalsV1, conversationId, context)
              .then(() => "read")
              .catch(String);

            return { current, old };
          });

          assert.deepInclude(reread.current?.items["call-15"], {
            status: "declined",
            decidedBy: { kind: "user" },
            reason: "not today",
            answeredAt: 1_761_600_500_000,
          });
          assert.match(reread.old, /newer version 3 than 1/u);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      })
  );

  it("keeps every version 1 record, and one no version can read as cancelled", () => {
    const migrated = migrateApprovals(
      { items: { bad: { id: 3, askedAt: 1200 } } },
      1
    );

    assert.deepInclude(migrated.items.bad, {
      id: "bad",
      status: "cancelled",
      decidedBy: { kind: "system", why: "boot" },
      askedAt: 1200,
      answeredAt: 1200,
    });
    assert.include(migrated.items.bad?.summary, '"askedAt":1200');
    assert.isTrue(Result.isSuccess(decodeDocument(migrated)));

    const kept: ApprovalsState = migrateApprovals(fixture, 1);

    assert.deepStrictEqual(Object.keys(kept.items), [
      "call-11",
      "call-12",
      "call-13",
      "call-14",
      "call-15",
    ]);
  });

  it("refuses a version it has no migration from, instead of dropping its records", () => {
    assert.throws(() => {
      migrateApprovals(fixture, 0);
    }, /no migration from version 0/u);
  });
});

describe("an answer to a record", () => {
  const questions: ApprovalPayloadState = {
    type: "questions",
    questions: [
      {
        header: "Database",
        question: "Which one?",
        options: [
          { label: "Postgres", description: null, recommended: true },
          { label: "SQLite", description: null, recommended: false },
        ],
        multiSelect: false,
        allowCustomAnswer: true,
      },
    ],
  };

  it("never changes the payload, whatever the decision", () => {
    const decisions: ReadonlyArray<ApprovalDecision> = [
      "accept",
      "accept_for_thread",
      "accept_sample",
      "decline",
      "revise",
    ];

    const moves = new Set([
      "status",
      "answeredAt",
      "answer",
      "decidedBy",
      "reason",
    ]);

    for (const kind of ["user-input", "brief", "tool-call"] as const) {
      for (const decision of decisions) {
        for (const reason of [Option.none(), Option.some("because")]) {
          const asked = record({ kind, payload: questions });
          const before = copyRecord(asked);

          applyAnswer(asked, byUser(decision, reason), 1500);

          const after: Readonly<JsonRecord> = asked;

          for (const [key, value] of Object.entries(before)) {
            if (!moves.has(key)) {
              assert.deepStrictEqual(
                after[key],
                value,
                `${kind} ${decision}: ${key}`
              );
            }
          }
        }
      }
    }
  });

  it("records who decided and why, once", () => {
    const asked = record();

    assert.strictEqual(
      applyAnswer(asked, byUser("decline", Option.some("use Postgres")), 1500),
      "answered"
    );
    assert.strictEqual(
      applyAnswer(asked, byUser("accept"), 1600),
      "already_settled"
    );
    assert.deepInclude(asked, {
      status: "declined",
      answeredAt: 1500,
      decidedBy: { kind: "user" },
      reason: "use Postgres",
      answer: { decision: "decline", answers: null, note: null, launch: null },
    });
  });

  it("takes answers only for questions, and Send back only for a subagent's brief or a launch", () => {
    const answers = Option.some([
      { index: 0, picks: ["Postgres"], custom: null },
    ]);

    const toolCall = record({ kind: "tool-call" });

    assert.strictEqual(
      applyAnswer(toolCall, { ...byUser("accept"), answers }, 1500),
      "refused_answers"
    );
    assert.strictEqual(
      applyAnswer(toolCall, byUser("revise"), 1500),
      "refused_revise"
    );
    assert.strictEqual(toolCall.status, "pending");

    const question = record({ payload: questions });

    assert.strictEqual(
      applyAnswer(question, { ...byUser("accept"), answers }, 1500),
      "answered"
    );
    assert.deepStrictEqual(question.answer?.answers, [
      { index: 0, picks: ["Postgres"], custom: null },
    ]);

    for (const misfit of [
      [{ index: 0, picks: ["MySQL"], custom: null }],
      [{ index: 0, picks: ["Postgres", "SQLite"], custom: null }],
      [{ index: 1, picks: ["Postgres"], custom: null }],
      [{ index: 0, picks: [], custom: " " }],
      [
        { index: 0, picks: ["Postgres"], custom: null },
        { index: 0, picks: ["SQLite"], custom: null },
      ],
    ]) {
      const misanswered = record({ payload: questions });

      assert.strictEqual(
        applyAnswer(
          misanswered,
          { ...byUser("accept"), answers: Option.some(misfit) },
          1500
        ),
        "refused_answers_invalid",
        JSON.stringify(misfit)
      );
      assert.strictEqual(misanswered.status, "pending");
    }

    const brief = record({ kind: "brief", tool: "subagent_spawn" });

    assert.strictEqual(
      applyAnswer(brief, byUser("revise", Option.some("narrower")), 1500),
      "answered"
    );
    assert.strictEqual(brief.status, "revised");

    const launch = record({
      kind: "brief",
      tool: "workflow_plan",
      payload: LAUNCH_PAYLOAD,
    });

    assert.strictEqual(
      applyAnswer(launch, byUser("revise", Option.some("fewer nodes")), 1500),
      "answered"
    );
    assert.strictEqual(launch.status, "revised");
    assert.strictEqual(launch.reason, "fewer nodes");

    for (const tool of ["workflow_plan", "agent", "verify"]) {
      const other = record({ kind: "brief", tool });

      assert.strictEqual(
        applyAnswer(other, byUser("revise", Option.some("narrower")), 1500),
        "refused_revise",
        tool
      );
      assert.strictEqual(other.status, "pending");
    }

    for (const reason of [Option.none(), Option.some("  ")]) {
      const unsaid = record({ kind: "brief", tool: "subagent_spawn" });

      assert.strictEqual(
        applyAnswer(unsaid, byUser("revise", reason), 1500),
        "refused_revise_reason"
      );
      assert.strictEqual(unsaid.status, "pending");
    }
  });

  it("takes Run on 1 first on a workflow's launch only, and the card's budget edit with Go on a launch or a subagent's brief", () => {
    const payload = LAUNCH_PAYLOAD;

    const edits = Option.some({
      budget: { ...DEFAULT_BUDGET, maxTokens: 5000 },
    });

    for (const other of [
      record({ kind: "brief", tool: "agent" }),
      record({ payload: questions }),
      record({ kind: "tool-call" }),
    ]) {
      assert.strictEqual(
        applyAnswer(other, byUser("accept_sample"), 1500),
        "refused_sample"
      );
      assert.strictEqual(
        applyAnswer(other, { ...byUser("accept"), launch: edits }, 1500),
        "refused_launch"
      );
      assert.strictEqual(other.status, "pending");
    }

    const spawned = record({ kind: "brief", tool: "subagent_spawn" });

    assert.strictEqual(
      applyAnswer(spawned, byUser("accept_sample"), 1500),
      "refused_sample"
    );

    for (const decision of ["decline", "revise"] as const) {
      assert.strictEqual(
        applyAnswer(
          spawned,
          { ...byUser(decision, Option.some("no")), launch: edits },
          1500
        ),
        "refused_launch",
        decision
      );
    }

    assert.strictEqual(
      applyAnswer(spawned, { ...byUser("accept"), launch: edits }, 1500),
      "answered"
    );
    assert.deepStrictEqual(spawned.answer?.launch, {
      budget: { ...DEFAULT_BUDGET, maxTokens: 5000 },
    });

    const declined = record({ kind: "brief", tool: "workflow_plan", payload });

    assert.strictEqual(
      applyAnswer(declined, { ...byUser("decline"), launch: edits }, 1500),
      "refused_launch"
    );

    const sampled = record({ kind: "brief", tool: "workflow_plan", payload });
    const before = copyRecord(sampled);

    assert.strictEqual(
      applyAnswer(sampled, { ...byUser("accept_sample"), launch: edits }, 1500),
      "answered"
    );
    assert.strictEqual(sampled.status, "accepted");
    assert.strictEqual(sampled.answer?.decision, "accept_sample");
    assert.deepStrictEqual(sampled.answer?.launch, {
      budget: { ...DEFAULT_BUDGET, maxTokens: 5000 },
    });
    assert.deepStrictEqual(sampled.payload, before.payload);
  });
});

describe("an answer after a record's expiry", () => {
  it("expires a record nothing waits on, and takes no answer", () => {
    const lapsed = record({
      kind: "criteria",
      tool: "goal_propose_criteria",
    });

    assert.strictEqual(
      applyAnswer(lapsed, byUser("accept"), lapsed.expiresAt + 1),
      "already_settled"
    );
    assert.strictEqual(lapsed.status, "expired");
    assert.deepStrictEqual(lapsed.decidedBy, { kind: "expiry" });
    assert.strictEqual(lapsed.answeredAt, lapsed.expiresAt + 1);
    assert.strictEqual(lapsed.answer, null);
  });

  it("takes an answer to a budget raise past its expiresAt, since a raise never lapses", () => {
    const raise = record({
      toolTaskId: 0,
      kind: "tool-call",
      tool: "budget_raise",
    });

    assert.strictEqual(
      applyAnswer(raise, byUser("accept"), raise.expiresAt + 1),
      "answered"
    );
    assert.strictEqual(raise.status, "accepted");
  });

  it("takes no answer for a record a task waits on, and leaves its expiry to that task", () => {
    const brief = record({ kind: "brief", tool: "subagent_spawn" });

    assert.strictEqual(
      applyAnswer(brief, byUser("accept"), brief.expiresAt),
      "already_settled"
    );
    assert.strictEqual(brief.status, "pending");
  });

  it("takes an answer until its expiry", () => {
    const criteria = record({
      kind: "criteria",
      tool: "goal_propose_criteria",
    });

    assert.strictEqual(
      applyAnswer(criteria, byUser("accept"), criteria.expiresAt - 1),
      "answered"
    );
    assert.strictEqual(criteria.status, "accepted");
  });
});

describe("what a stop cancels", () => {
  it("only records a run holds: an escalated question too, but no brief, criteria or mirror", () => {
    assert.deepStrictEqual(
      [
        record(),
        record({ kind: "tool-call" }),
        record({ kind: "brief" }),
        record({ kind: "criteria" }),
        record({ escalatedAt: 1200 }),
        record({
          toolTaskId: 0,
          mirrorOf: { threadId: "t", approvalId: "call-1" },
        }),
        record({ status: "accepted" }),
      ].map(heldByRun),
      [true, true, false, false, true, false, false]
    );
  });

  it("a workflow's launch and a node's own brief are held by the task that waits on them", () => {
    assert.deepStrictEqual(
      [
        record({
          kind: "brief",
          tool: "workflow_plan",
          payload: LAUNCH_PAYLOAD,
        }),
        record({ kind: "brief", tool: "agent" }),
        record({ kind: "brief", tool: "verify" }),
        record({ kind: "brief", tool: "subagent_spawn" }),
        record({ kind: "brief", tool: "agent", toolTaskId: 0 }),
        record({
          kind: "brief",
          tool: "workflow_plan",
          payload: LAUNCH_PAYLOAD,
          status: "accepted",
        }),
      ].map(heldByRun),
      [true, true, true, false, false, false]
    );
  });

  it.live(
    "only the stopped run's records, and at boot only those whose tool task is gone",
    () =>
      Effect.promise(async () => {
        const root = mkdtempSync(path.join(tmpdir(), "cairn-approvals-own-"));
        const file = path.join(root, "brain.sqlite");

        try {
          await withSession(file, async (session) => {
            const { conversationId, stopped } = await session.commit(
              async (tx) => {
                const conversation = await tx.createConversation({
                  ownership: { kind: "ownerless" },
                });

                const make = async (owner: Option.Option<number>) =>
                  Number(
                    await tx.createTask(
                      IdleTask,
                      {},
                      {
                        conversationId: conversation.id,
                        ownership: Option.match(owner, {
                          onNone: () => ({ kind: "conversation" as const }),
                          onSome: (taskId) => ({
                            kind: "task" as const,
                            taskId: piTaskId(TaskId.make(taskId)),
                          }),
                        }),
                      }
                    )
                  );

                const runA = await make(Option.none());
                const toolA = await make(Option.some(runA));
                const runB = await make(Option.none());
                const toolB = await make(Option.some(runB));
                const doc = await tx.doc(Approvals, conversation.id);

                for (const [id, toolTaskId] of [
                  ["call-a", toolA],
                  ["call-b", toolB],
                  ["call-gone", 9999],
                ] as const) {
                  doc.items[id] = record({
                    id,
                    toolTaskId,
                    kind: "tool-call",
                  });
                }

                return {
                  conversationId: conversation.id,
                  stopped: [piTaskId(TaskId.make(runA))],
                };
              },
              context
            );

            const cancelled = await Effect.runPromise(
              cancelStoppedApprovals(session, conversationId, stopped, 1500)
            );

            assert.deepStrictEqual(cancelled, ["call-a"]);

            const abandoned = await Effect.runPromise(
              cancelAbandonedApprovals(session, conversationId, 1600, "boot")
            );

            assert.deepStrictEqual(abandoned, ["call-gone"]);

            const after = await session.snapshot(
              Approvals,
              conversationId,
              context
            );

            const items = after?.items ?? {};

            assert.deepStrictEqual(
              Object.values(items).map((item) => [
                item.id,
                item.status,
                item.decidedBy,
              ]),
              [
                ["call-a", "cancelled", { kind: "system", why: "run-stopped" }],
                ["call-b", "pending", null],
                ["call-gone", "cancelled", { kind: "system", why: "boot" }],
              ]
            );
          });
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      })
  );

  it.live(
    "the boot repair cancels a launch whose plan task is gone and declines its row",
    () =>
      Effect.promise(async () => {
        const root = mkdtempSync(
          path.join(tmpdir(), "cairn-approvals-launch-")
        );

        const file = path.join(root, "brain.sqlite");

        try {
          await withSession(file, async (session) => {
            const conversationId = await session.commit(async (tx) => {
              const conversation = await tx.createConversation({
                ownership: { kind: "ownerless" },
              });

              const doc = await tx.doc(Approvals, conversation.id);
              const ledger = await tx.doc(WorkflowsDoc, conversation.id);

              doc.items["call-9999"] = record({
                id: "call-9999",
                toolTaskId: 9999,
                tool: "workflow_plan",
                kind: "brief",
                payload: LAUNCH_PAYLOAD,
              });
              ledger.items[LAUNCH.workflowId] = proposedRecord({
                launch: LAUNCH,
                approvalId: "call-9999",
                sample: Option.none(),
              });

              return conversation.id;
            }, context);

            const abandoned = await Effect.runPromise(
              cancelAbandonedApprovals(session, conversationId, 1600, "boot")
            );

            assert.deepStrictEqual(abandoned, ["call-9999"]);

            const ledger = await session.snapshot(
              WorkflowsDoc,
              conversationId,
              context
            );

            const row = ledger?.items[LAUNCH.workflowId];

            assert.strictEqual(row?.state, "declined");
            assert.deepStrictEqual(row?.decidedBy, {
              kind: "system",
              why: "boot",
            });
            assert.strictEqual(row?.decidedAt, 1600);
          });
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      })
  );
});

describe("a question a child's final answer became", () => {
  it.live(
    "a stop cancels it whether or not a run held it, and the boot repair leaves it to its reporter",
    () =>
      Effect.promise(async () => {
        const root = mkdtempSync(path.join(tmpdir(), "cairn-approvals-relay-"));
        const file = path.join(root, "brain.sqlite");

        try {
          await withSession(file, async (session) => {
            const conversationId = await session.commit(async (tx) => {
              const conversation = await tx.createConversation({
                ownership: { kind: "ownerless" },
              });

              const reporter = Number(
                await tx.createTask(
                  IdleTask,
                  {},
                  {
                    conversationId: conversation.id,
                    ownership: { kind: "conversation" },
                  }
                )
              );

              const doc = await tx.doc(Approvals, conversation.id);

              doc.items["subagent-answer-1"] = record({
                id: "subagent-answer-1",
                toolTaskId: reporter,
                tool: RELAYED_QUESTION_TOOL,
                route: "parent",
              });

              return conversation.id;
            }, context);

            assert.deepStrictEqual(
              await Effect.runPromise(
                cancelAbandonedApprovals(session, conversationId, 1500, "boot")
              ),
              []
            );

            assert.deepStrictEqual(
              await Effect.runPromise(
                cancelStoppedApprovals(session, conversationId, [], 1600)
              ),
              ["subagent-answer-1"]
            );

            const after = await session.snapshot(
              Approvals,
              conversationId,
              context
            );

            assert.deepInclude(after?.items["subagent-answer-1"], {
              status: "cancelled",
              decidedBy: { kind: "system", why: "run-stopped" },
            });
          });
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      })
  );
});

const escalatedChildQuestion = async (
  session: ReturnType<typeof createSession>
) => {
  const ids = await session.commit(async (tx) => {
    const parent = await tx.createConversation({
      ownership: { kind: "ownerless" },
    });

    const child = await tx.createConversation({
      ownership: { kind: "ownerless" },
    });

    const meta = await tx.doc(ThreadMeta, child.id);

    meta.threadId = "child-thread";
    await tx.doc(ThreadReceipt, "child-thread", {
      conversationId: child.id,
    });

    const link = await tx.doc(ChildDoc, child.id);

    link.key = "brief-1";
    link.parentConversationId = parent.id;

    const registry = await tx.doc(SubagentsDoc, parent.id);

    registry.items["brief-1"] = {
      threadId: "child-thread",
      conversationId: child.id,
      anchorTaskId: 1,
      briefApprovalId: "brief-1",
      description: "a child",
      dispatch: {
        spec: null,
        resolved: {
          spec: "faux/scripted",
          model: { provider: "faux", modelId: "scripted" },
          thinkingLevel: null,
          priced: false,
        },
        previewed: null,
        dispatchedAt: 1,
      },
      isolation: "shared",
      worktree: null,
      status: "working",
      wake: "answer",
      settlements: [],
      runs: [],
      delivered: 0,
      questions: {},
      inputs: {},
    };

    const toolTaskId = Number(
      await tx.createTask(
        IdleTask,
        {},
        { conversationId: child.id, ownership: { kind: "conversation" } }
      )
    );

    const asked = await tx.doc(Approvals, child.id);

    asked.items["call-9"] = record({
      id: "call-9",
      toolTaskId,
      tool: "ask_parent",
      route: "parent",
    });

    return { parentId: parent.id, childId: child.id, toolTaskId };
  }, context);

  await session.commit(async (tx) => {
    await escalateIn(tx, {
      parentConversationId: ids.parentId,
      childConversationId: ids.childId,
      approvalId: "call-9",
      now: 1100,
      why: "The parent's run ended without settling it.",
    });
  }, context);

  return ids;
};

describe("an escalated question's mirror", () => {
  it.live("is answered only through an open escalation entry", () =>
    Effect.promise(async () => {
      const root = mkdtempSync(path.join(tmpdir(), "cairn-approvals-mirror-"));
      const file = path.join(root, "brain.sqlite");

      try {
        await withSession(file, async (session) => {
          const mirror = record({
            id: "esc-5-call-9",
            toolTaskId: 0,
            mirrorOf: { threadId: "child-thread", approvalId: "call-9" },
          });

          const entry = {
            childThreadId: "child-thread",
            kind: "user-input" as const,
            payload: null,
            askedAt: 1000,
            escalatedAt: 1100,
            why: "The parent's run ended without settling it.",
          };

          const conversationId = await session.commit(async (tx) => {
            const conversation = await tx.createConversation({
              ownership: { kind: "ownerless" },
            });

            const doc = await tx.doc(Approvals, conversation.id);

            doc.items[mirror.id] = copyRecord(mirror);

            return conversation.id;
          }, context);

          const answer = async () =>
            await Effect.runPromise(
              answerApproval(
                session,
                conversationId,
                mirror.id,
                byUser("accept"),
                1500
              )
            );

          assert.strictEqual(await answer(), "not_found");

          await session.commit(async (tx) => {
            const index = await tx.doc(EscalationsDoc, conversationId);

            index.items["call-9"] = { ...entry, status: "resolved" };
          }, context);

          assert.strictEqual(await answer(), "not_found");

          await session.commit(async (tx) => {
            const index = await tx.doc(EscalationsDoc, conversationId);

            index.items["call-9"] = { ...entry, status: "open" };
          }, context);

          assert.strictEqual(await answer(), "answered");

          const after = await session.snapshot(
            Approvals,
            conversationId,
            context
          );

          assert.strictEqual(after?.items[mirror.id]?.status, "accepted");
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    })
  );

  it.live(
    "refuses an answer once the child's question expired, and ends with it",
    () =>
      Effect.promise(async () => {
        const root = mkdtempSync(
          path.join(tmpdir(), "cairn-approvals-mirror-")
        );

        const file = path.join(root, "brain.sqlite");

        try {
          await withSession(file, async (session) => {
            const { parentId, childId } = await session.commit(async (tx) => {
              const parent = await tx.createConversation({
                ownership: { kind: "ownerless" },
              });

              const child = await tx.createConversation({
                ownership: { kind: "ownerless" },
              });

              const meta = await tx.doc(ThreadMeta, child.id);

              meta.threadId = "child-thread";
              await tx.doc(ThreadReceipt, "child-thread", {
                conversationId: child.id,
              });

              const link = await tx.doc(ChildDoc, child.id);

              link.key = "brief-1";
              link.parentConversationId = parent.id;

              const registry = await tx.doc(SubagentsDoc, parent.id);

              registry.items["brief-1"] = {
                threadId: "child-thread",
                conversationId: child.id,
                anchorTaskId: 1,
                briefApprovalId: "brief-1",
                description: "a child",
                dispatch: {
                  spec: null,
                  resolved: {
                    spec: "faux/scripted",
                    model: { provider: "faux", modelId: "scripted" },
                    thinkingLevel: null,
                    priced: false,
                  },
                  previewed: null,
                  dispatchedAt: 1,
                },
                isolation: "shared",
                worktree: null,
                status: "working",
                wake: "answer",
                settlements: [],
                runs: [],
                delivered: 0,
                questions: {},
                inputs: {},
              };

              const asked = await tx.doc(Approvals, child.id);

              asked.items["call-9"] = record({
                id: "call-9",
                toolTaskId: 9,
                tool: "ask_parent",
                route: "parent",
              });

              return { parentId: parent.id, childId: child.id };
            }, context);

            await session.commit(async (tx) => {
              await escalateIn(tx, {
                parentConversationId: parentId,
                childConversationId: childId,
                approvalId: "call-9",
                now: 1100,
                why: "The parent's run ended without settling it.",
              });
            }, context);
            await session.commit(async (tx) => {
              const { items } = await tx.doc(Approvals, childId);
              const question = items["call-9"];

              assert.isDefined(question);
              expirePending(question, 2000);
            }, context);

            const mirrorId = mirrorIdOf(childId, "call-9");

            const outcome = await Effect.runPromise(
              answerApproval(
                session,
                parentId,
                mirrorId,
                byUser("accept"),
                2100
              )
            );

            const parentApprovals = await session.snapshot(
              Approvals,
              parentId,
              context
            );

            const mirror = parentApprovals?.items[mirrorId];

            const registry = await session.snapshot(
              SubagentsDoc,
              parentId,
              context
            );

            const index = await session.snapshot(
              EscalationsDoc,
              parentId,
              context
            );

            assert.strictEqual(outcome, "already_settled");
            assert.strictEqual(mirror?.status, "expired");
            assert.deepStrictEqual(mirror?.decidedBy, { kind: "expiry" });
            assert.strictEqual(
              registry?.items["brief-1"]?.questions["call-9"]?.state,
              "cancelled"
            );
            assert.strictEqual(index?.items["call-9"]?.status, "resolved");
          });
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      })
  );

  it.live(
    "refuses an answer while a stop is ending the child's run, and leaves both records pending",
    () =>
      Effect.promise(async () => {
        const root = mkdtempSync(
          path.join(tmpdir(), "cairn-approvals-mirror-")
        );

        const file = path.join(root, "brain.sqlite");

        try {
          const { parentId, childId, toolTaskId } = await withSession(
            file,
            escalatedChildQuestion
          );

          const storage = await openNodeSqliteStorage(file);

          const task = await storage.task(
            piTaskId(TaskId.make(toolTaskId)),
            context
          );

          assert.isDefined(task);

          if (task !== undefined) {
            await commitWrites(
              storage,
              [{ type: "task", value: { ...task, abortRequested: true } }],
              context
            );
          }

          const session = createSession(storage);

          try {
            const mirrorId = mirrorIdOf(childId, "call-9");

            const outcome = await Effect.runPromise(
              answerApproval(
                session,
                parentId,
                mirrorId,
                byUser("accept"),
                1500
              )
            );

            const parentApprovals = await session.snapshot(
              Approvals,
              parentId,
              context
            );

            const childApprovals = await session.snapshot(
              Approvals,
              childId,
              context
            );

            assert.strictEqual(outcome, "already_settled");
            assert.strictEqual(
              parentApprovals?.items[mirrorId]?.status,
              "pending"
            );
            assert.strictEqual(
              childApprovals?.items["call-9"]?.status,
              "pending"
            );
          } finally {
            await session.close(context);
          }
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      })
  );
});
