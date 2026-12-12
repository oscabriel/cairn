import type { ThreadId } from "@cairn/domain/Ids";
import type { ApprovalSignal, ConversationSpec } from "@cairn/domain/Ports";
import {
  ASK_PARENT_TOOL,
  ASK_USER_TOOL,
  askUserOfDetails,
} from "@cairn/domain/SubagentTools";
import { ThreadRole } from "@cairn/domain/Types";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { AssistantMessage, FauxResponseStep } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { ToolTask } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue } from "effect";

import { rolePromptText } from "../src/context/RolePrompt.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { ASK_USER_REFUSED_TEXT } from "../src/tools/SubagentTools.ts";
import {
  permissionsOf,
  request,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const ASK_LIMIT = testLimit(20_000);

const QUESTION = "Which branch should the release go out from?";

const TEN_CHOICES = Array.from(
  { length: 10 },
  (_, index) => `branch ${String(index + 1)}`
);

const roleSpec = (
  threadId: ThreadId,
  dir: string,
  role: ThreadRole
): ConversationSpec => ({ ...specOf(threadId, dir), role });

const answer = (decision: "answer" | "decline", text: string) =>
  ({
    _tag: "Answered",
    kind: "question",
    answer: {
      _tag: "question",
      decision,
      text,
      reason: Option.none(),
      answers: Option.none(),
    },
  }) satisfies ApprovalSignal;

const submit = (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  requestId: string,
  text: string
) =>
  pi.submitTurn({
    threadId,
    requestId: request(requestId),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some(text),
    attachments: [],
  });

interface Result {
  readonly name: string;
  readonly text: string;
  readonly details: unknown;
  readonly isError: boolean;
}

const resultsOf = (
  entries: ReadonlyArray<EntryRecord>
): ReadonlyArray<Result> =>
  entries
    .flatMap((entry) =>
      entry.kind === "pi.tool-result" ? (entry.model ?? []) : []
    )
    .flatMap((message): ReadonlyArray<Result> =>
      message.role === "toolResult"
        ? [
            {
              name: message.toolName,
              text: message.content
                .flatMap((part) => (part.type === "text" ? [part.text] : []))
                .join("\n"),
              details: message.details,
              isError: message.isError,
            },
          ]
        : []
    );

const sleepingTools = (pi: PiHarness["Service"]) =>
  Effect.map(pi.inspect, (inspection) =>
    inspection.tasks
      .map((task) => task.record)
      .filter(
        (record) =>
          record.kind === ToolTask.definition.name &&
          record.state.status === "sleeping"
      )
  );

const offeredThen =
  (
    offered: Array<ReadonlyArray<string>>,
    reply: AssistantMessage
  ): FauxResponseStep =>
  (context) => {
    offered.push(getCurrentTools(context.messages).map((tool) => tool.name));

    return reply;
  };

const askTurn = toolTurn([
  [ASK_USER_TOOL, { question: QUESTION, options: ["main", "release"] }],
]);

const CODEMODE_TOOL = "codemode";

const scriptedAsk = toolTurn([
  [
    CODEMODE_TOOL,
    {
      code: `return await tools.${ASK_USER_TOOL}({ question: ${JSON.stringify(QUESTION)} });`,
    },
  ],
]);

const askedAndAnswered = Effect.fnUntraced(function* (
  role: ThreadRole,
  signal: ApprovalSignal
) {
  const kit = yield* startKit();
  const { pi } = yield* kit.current;
  const threadId = thread(`thr_ask_user_${role}`);
  const offered: Array<ReadonlyArray<string>> = [];

  yield* pi.createConversation(roleSpec(threadId, kit.dir, role));
  kit.faux.setResponses([offeredThen(offered, askTurn), textTurn("Going on.")]);
  yield* submit(pi, threadId, "req_ask", "Ship it.");

  const asked = yield* Queue.take(kit.approvals.questions);
  const parked = yield* sleepingTools(pi);
  const outcome = yield* pi.signalApproval({
    threadId,
    approvalId: asked.approvalId,
    key: request("sig_ask"),
    signal,
  });

  yield* pi.waitForIdle(threadId);

  const [result] = resultsOf(yield* pi.readEntries(threadId));

  return {
    asked,
    parked: parked.length,
    outcome,
    result,
    offered: offered[0] ?? [],
    stillAsked: yield* Queue.size(kit.approvals.questions),
  };
});

const namesAskUser = (role: ThreadRole): boolean =>
  rolePromptText(role, Option.none(), Option.none()).includes(
    `\`${ASK_USER_TOOL}\``
  );

describe("ask_user", () => {
  it("is named in the role section of the threads it is offered to, and no other", () => {
    assert.deepStrictEqual(ThreadRole.literals.filter(namesAskUser), [
      "project",
      "scratch",
    ]);
  });

  for (const role of ["project", "scratch"] as const) {
    it.effect(
      `lets a ${role} thread ask the user, waits, and returns the answer`,
      () =>
        Effect.gen(function* () {
          const seen = yield* askedAndAnswered(
            role,
            answer("answer", "Ship from main.")
          );

          assert.include(seen.offered, ASK_USER_TOOL);
          assert.strictEqual(seen.asked.threadId, `thr_ask_user_${role}`);
          assert.strictEqual(seen.asked.question, QUESTION);
          assert.deepStrictEqual(seen.asked.options, ["main", "release"]);
          assert.match(seen.asked.approvalId, /^tool\.t\d+$/u);
          assert.strictEqual(seen.parked, 1);
          assert.strictEqual(seen.outcome, "delivered");
          assert.strictEqual(seen.stillAsked, 0);
          assert.isFalse(seen.result?.isError);
          assert.strictEqual(seen.result?.name, ASK_USER_TOOL);
          assert.strictEqual(
            seen.result?.text,
            "The user answered: Ship from main."
          );
          assert.deepStrictEqual(
            askUserOfDetails(seen.result?.details),
            Option.some({
              approvalId: seen.asked.approvalId,
              status: "answered",
              answer: Option.some("Ship from main."),
            })
          );
        }).pipe(Effect.scoped),
      ASK_LIMIT
    );
  }

  it.effect(
    "returns the user's reason when they decline",
    () =>
      Effect.gen(function* () {
        const seen = yield* askedAndAnswered(
          "project",
          answer("decline", "Ask me after the freeze.")
        );

        assert.isFalse(seen.result?.isError);
        assert.include(
          seen.result?.text,
          "The user declined your question: Ask me after the freeze."
        );
        assert.deepStrictEqual(
          Option.map(askUserOfDetails(seen.result?.details), (d) => d.status),
          Option.some("declined")
        );
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );

  it.effect(
    "says the question was cancelled when a stop cancels it",
    () =>
      Effect.gen(function* () {
        const seen = yield* askedAndAnswered("project", {
          _tag: "Cancelled",
          reason: "run_stopped",
        });

        assert.include(
          seen.result?.text,
          "Your question was cancelled before the user answered it (your run was stopped)."
        );
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );

  it.effect(
    "refuses a single choice or ten choices, and asks nothing",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_ask_user_bounds");

        yield* pi.createConversation(roleSpec(threadId, kit.dir, "project"));
        kit.faux.setResponses([
          toolTurn([
            [ASK_USER_TOOL, { question: QUESTION, options: ["main"] }],
            [ASK_USER_TOOL, { question: QUESTION, options: TEN_CHOICES }],
          ]),
          textTurn("Going on."),
        ]);
        yield* submit(pi, threadId, "req_bounds", "Ship it.");
        yield* pi.waitForIdle(threadId);

        const results = resultsOf(yield* pi.readEntries(threadId));

        assert.deepStrictEqual(
          results.map((found) => [found.name, found.isError]),
          [
            [ASK_USER_TOOL, true],
            [ASK_USER_TOOL, true],
          ]
        );
        assert.strictEqual(yield* Queue.size(kit.approvals.questions), 0);
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );

  for (const role of ["subagent", "workflow_node", "judge"] as const) {
    it.effect(
      `does not offer ask_user to a ${role}, and refuses its call without asking`,
      () =>
        Effect.gen(function* () {
          const kit = yield* startKit();
          const { pi } = yield* kit.current;
          const threadId = thread(`thr_ask_user_refused_${role}`);
          const offered: Array<ReadonlyArray<string>> = [];

          yield* pi.createConversation({
            ...roleSpec(threadId, kit.dir, role),
            permissions: permissionsOf("full-access"),
          });
          kit.faux.setResponses([
            offeredThen(offered, scriptedAsk),
            textTurn("Going on."),
          ]);
          yield* submit(pi, threadId, "req_refused", "Ship it.");
          yield* pi.waitForIdle(threadId);

          const [result] = resultsOf(yield* pi.readEntries(threadId));

          assert.notInclude(offered[0] ?? [], ASK_USER_TOOL);
          assert.strictEqual(result?.name, CODEMODE_TOOL);
          assert.include(
            result?.text,
            ASK_USER_REFUSED_TEXT(ASK_USER_TOOL, role)
          );
          assert.strictEqual(yield* Queue.size(kit.approvals.questions), 0);

          if (role !== "judge") {
            assert.include(offered[0] ?? [], ASK_PARENT_TOOL);
          }
        }).pipe(Effect.scoped),
      ASK_LIMIT
    );
  }
});
