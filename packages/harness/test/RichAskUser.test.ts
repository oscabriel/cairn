import { ApprovalId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import {
  ASK_PARENT_TOOL,
  ASK_USER_TOOL,
  askUserOfDetails,
} from "@cairn/domain/SubagentTools";
import type { AssistantMessage, FauxResponseStep } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { ToolTask } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Result } from "effect";

import { noteText } from "../src/pi/PiHarness.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { toolArgumentsDecoder } from "../src/tools/SchemaParams.ts";
import {
  ASK_USER_UNBLOCKED_TEXT,
  AskParentArgs,
  AskUserArgs,
} from "../src/tools/SubagentTools.ts";
import {
  request,
  specOf,
  startKit,
  textTurn,
  thread,
  toolTurn,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const ASK_LIMIT = testLimit(20_000);

const LEAD = "How should the release go?";

const richArgs = {
  question: LEAD,
  questions: [
    {
      header: "Branch",
      question: "Which branch should it go out from?",
      options: [
        { label: "main", description: "What is merged today" },
        { label: "release" },
      ],
    },
    {
      header: "Targets",
      question: "Where should it go?",
      options: [{ label: "web" }, { label: "cli" }, { label: "docs" }],
      multi_select: true,
      allow_custom: false,
    },
  ],
  blocking: false,
};

const submit = (pi: PiHarness["Service"], threadId: ThreadId) =>
  pi.submitTurn({
    threadId,
    requestId: request("req_rich"),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some("Ship it."),
    attachments: [],
  });

const toolResultsOf = (entries: ReadonlyArray<EntryRecord>) =>
  entries
    .flatMap((entry) =>
      entry.kind === "pi.tool-result" ? (entry.model ?? []) : []
    )
    .flatMap((message) =>
      message.role === "toolResult"
        ? [
            {
              text: message.content
                .flatMap((part) => (part.type === "text" ? [part.text] : []))
                .join("\n"),
              details: message.details,
            },
          ]
        : []
    );

const seeing =
  (seen: Array<string>, reply: AssistantMessage): FauxResponseStep =>
  (context) => {
    seen.push(JSON.stringify(context.messages));

    return reply;
  };

describe("ask_user with several questions", () => {
  it.effect(
    "puts every part on the card and, without blocking, returns at once while the run goes on",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_rich_unblocked");

        yield* pi.createConversation({
          ...specOf(threadId, kit.dir),
          role: "project",
        });
        kit.faux.setResponses([
          toolTurn([[ASK_USER_TOOL, richArgs]]),
          textTurn("Working on the rest."),
        ]);
        yield* submit(pi, threadId);

        const asked = yield* Queue.take(kit.approvals.questions);

        yield* pi.waitForIdle(threadId);

        const inspection = yield* pi.inspect;
        const sleeping = inspection.tasks.filter(
          (task) =>
            task.record.kind === ToolTask.definition.name &&
            task.record.state.status === "sleeping"
        );
        const [result] = toolResultsOf(yield* pi.readEntries(threadId));

        assert.strictEqual(asked.question, LEAD);
        assert.isFalse(asked.blocking);
        assert.deepStrictEqual(
          asked.questions,
          Option.some([
            {
              header: "Branch",
              question: "Which branch should it go out from?",
              options: [
                { label: "main", description: "What is merged today" },
                { label: "release", description: "" },
              ],
              multiSelect: false,
              allowCustom: true,
            },
            {
              header: "Targets",
              question: "Where should it go?",
              options: [
                { label: "web", description: "" },
                { label: "cli", description: "" },
                { label: "docs", description: "" },
              ],
              multiSelect: true,
              allowCustom: false,
            },
          ])
        );
        assert.strictEqual(sleeping.length, 0);
        assert.strictEqual(result?.text, ASK_USER_UNBLOCKED_TEXT);
        assert.deepStrictEqual(
          askUserOfDetails(result?.details),
          Option.some({
            approvalId: asked.approvalId,
            status: "asked",
            answer: Option.none(),
          })
        );
        assert.strictEqual(kit.faux.state.callCount, 2);
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );

  it.effect(
    "wakes the thread with the answer when it arrives as a note",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_rich_answered");
        const seen: Array<string> = [];
        const note = {
          _tag: "QuestionAnswered" as const,
          approvalId: ApprovalId.make("tool.t7"),
          question: LEAD,
          decision: "answer" as const,
          text: "Branch: main\nTargets: web, cli",
          reason: Option.none(),
        };

        yield* pi.createConversation(specOf(threadId, kit.dir));
        kit.faux.setResponses([seeing(seen, textTurn("Shipping main."))]);

        const submitted = yield* pi.deliverNote({
          threadId,
          requestId: request("req_rich_note"),
          note,
          wake: true,
        });

        yield* pi.awaitSubmission(submitted);
        yield* pi.waitForIdle(threadId);

        assert.strictEqual(kit.faux.state.callCount, 1);
        assert.include(
          noteText(note),
          "Answer:\nBranch: main\nTargets: web, cli"
        );
        assert.include(
          seen[0] ?? "",
          JSON.stringify(noteText(note)).slice(1, -1)
        );
        assert.include(
          noteText({ ...note, decision: "decline", text: "Not this week" }),
          "Reason: Not this week"
        );
      }).pipe(Effect.scoped),
    ASK_LIMIT
  );
});

describe("question arguments", () => {
  const both = {
    question: LEAD,
    options: ["main", "release"],
    questions: richArgs.questions,
  };

  it("refuses flat options together with questions, saying to pick one", () => {
    const user = toolArgumentsDecoder(ASK_USER_TOOL, AskUserArgs)(both);
    const parent = toolArgumentsDecoder(ASK_PARENT_TOOL, AskParentArgs)(both);

    assert.isTrue(Result.isFailure(user));
    assert.isTrue(Result.isFailure(parent));
    assert.include(
      Result.isFailure(user) ? user.failure.message : "",
      "options or questions, not both"
    );
    assert.include(
      Result.isFailure(parent) ? parent.failure.message : "",
      "options or questions, not both"
    );
  });

  it("accepts flat options alone and questions alone", () => {
    const decode = toolArgumentsDecoder(ASK_USER_TOOL, AskUserArgs);

    assert.isTrue(
      Result.isSuccess(decode({ question: LEAD, options: ["a", "b"] }))
    );
    assert.isTrue(Result.isSuccess(decode(richArgs)));
  });
});
