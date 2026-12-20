import { ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { SUBAGENT_QUEUE_TOOL } from "@cairn/domain/SubagentTools";
import type { ThreadRole } from "@cairn/domain/Types";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { FauxProviderHandle } from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type { Extension, JsonObject } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Ref, Result } from "effect";

import { ThreadDoc } from "../src/pi/ThreadDoc.ts";
import { toolArgumentsDecoder } from "../src/tools/SchemaParams.ts";
import {
  isSentByParent,
  QUEUE_PREVIEW_LIMIT,
  QUEUE_READ_LIMIT,
  queueAnswerOf,
  QueueArgs,
  queueCommandOf,
  sendRequestIdOf,
} from "../src/tools/SubagentQueue.ts";
import type {
  QueuedMessage,
  QueueSubagentRequest,
  SubagentQueueCommand,
  SubagentQueueResult,
} from "../src/tools/SubagentQueue.ts";
import {
  DELEGATING_REFUSED_TEXT,
  SubagentOperations,
  SubagentsUnavailable,
  SubagentTools,
} from "../src/tools/SubagentTools.ts";
import { recorder } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const CHILD = ThreadId.make("subagent-queue-child");

const PARENT = ThreadId.make("thread-queue-parent");

const EDIT_ID = RequestId.make("subagent-send:edit-key");

const TOOL_LIMIT = testLimit(30_000);

const decodeArgs = toolArgumentsDecoder(SUBAGENT_QUEUE_TOOL, QueueArgs);

const commandOf = (
  args: unknown
): Result.Result<SubagentQueueCommand, string> =>
  Result.flatMap(
    Result.mapError(decodeArgs(args), (invalid) => invalid.message),
    (decoded) => queueCommandOf(decoded, EDIT_ID)
  );

const failureOf = <A>(result: Result.Result<A, string>): string =>
  Result.match(result, {
    onFailure: (text) => text,
    onSuccess: () => "",
  });

const message = (
  item: number,
  owner: QueuedMessage["owner"],
  text: string,
  mode: QueuedMessage["mode"] = "followUp"
): QueuedMessage => ({ item, owner, mode, text });

const QUEUE: ReadonlyArray<QueuedMessage> = [
  message(4, "parent", "Check the parser too."),
  message(5, "user", "Also update the README."),
  message(6, "note", "Subagent other settled."),
  message(7, "brain", "Scheduled task Nightly: run the tests."),
];

const resultOf = (
  overrides: Partial<SubagentQueueResult> = {}
): SubagentQueueResult => ({
  childThreadId: CHILD,
  title: Option.some("Read the parser"),
  working: true,
  outcome: "listed",
  queue: QUEUE,
  target: Option.none(),
  newItem: Option.none(),
  ...overrides,
});

const LIST: SubagentQueueCommand = { _tag: "List" };

describe("subagent_queue arguments", () => {
  it("decodes a list call, trimming the thread id, and ignores an item", () => {
    const decoded = decodeArgs({ thread_id: `  ${CHILD} `, action: "list" });

    assert.isTrue(
      Result.isSuccess(decoded) && decoded.success.thread_id === CHILD
    );
    assert.deepStrictEqual(
      commandOf({ thread_id: CHILD, action: "list", item: 4 }),
      Result.succeed(LIST)
    );
  });

  it("refuses a negative or fractional item, an unknown action and a missing action", () => {
    const refused = [
      { thread_id: CHILD, action: "read", item: -1 },
      { thread_id: CHILD, action: "read", item: 1.5 },
      { thread_id: CHILD, action: "move", item: 1 },
      { thread_id: CHILD },
    ].map((args) => failureOf(commandOf(args)));

    for (const text of refused) {
      assert.include(text, "The subagent_queue arguments do not match");
    }
  });

  it("asks for an item for every action but list, and does nothing without it", () => {
    for (const action of ["read", "withdraw", "promote", "edit"] as const) {
      const text = failureOf(
        commandOf(
          action === "edit"
            ? { thread_id: CHILD, action, text: "New text." }
            : { thread_id: CHILD, action }
        )
      );

      assert.strictEqual(
        text,
        `${action} needs item: the message's number, as subagent_queue's list gave it. Nothing was done.`
      );
    }
  });

  it("needs text for edit, refuses text on any other action, and carries the edit's request id", () => {
    assert.strictEqual(
      failureOf(commandOf({ thread_id: CHILD, action: "edit", item: 4 })),
      "edit needs text: the whole new text for the message. Nothing was done."
    );
    assert.include(
      failureOf(
        commandOf({
          thread_id: CHILD,
          action: "withdraw",
          item: 4,
          text: "Changed my mind.",
        })
      ),
      "text is only for edit, and withdraw does not change a message's text, so nothing was done."
    );
    assert.deepStrictEqual(
      commandOf({
        thread_id: CHILD,
        action: "edit",
        item: 4,
        text: "  Check the lexer instead.  ",
      }),
      Result.succeed({
        _tag: "Edit",
        item: 4,
        text: "Check the lexer instead.",
        requestId: EDIT_ID,
      })
    );
  });

  it("counts a parent's send, and the same send after a move, as the parent's, and nothing else", () => {
    assert.isTrue(isSentByParent(sendRequestIdOf("k1")));
    assert.isTrue(isSentByParent("subagent-send:k1:moved:12"));
    assert.isFalse(isSentByParent("scheduled:task-1:2026-12-10T08:00"));
    assert.isFalse(isSentByParent("subagent-spawn:subagent-k1"));
    assert.isFalse(isSentByParent("web-request-7"));
  });
});

describe("subagent_queue answers", () => {
  it("lists the queue in reading order with whose each message is, and cuts a long one", () => {
    const long = "x".repeat(QUEUE_PREVIEW_LIMIT + 50);
    const answer = queueAnswerOf(
      resultOf({
        queue: [...QUEUE, message(8, "parent", long, "steer")],
        working: false,
      }),
      LIST
    );
    const lines = answer.text.split("\n");

    assert.deepStrictEqual(lines.slice(0, 5), [
      `5 message(s) queued for subagent "Read the parser" (${CHILD}), in the order it reads them:`,
      '- item 4 (yours, follow-up): "Check the parser too."',
      `- item 5 (the user's, follow-up): "Also update the README."`,
      '- item 6 (a Cairn note, follow-up): "Subagent other settled."',
      '- item 7 (from Cairn, not yours, follow-up): "Scheduled task Nightly: run the tests."',
    ]);
    assert.include(lines[5], "- item 8 (yours, steer):");
    assert.include(
      lines[5],
      `[cut at 400 of ${String(QUEUE_PREVIEW_LIMIT + 50)} characters; read it whole with action \\"read\\"]`
    );
    assert.notInclude(lines[5], "x".repeat(QUEUE_PREVIEW_LIMIT + 1));
    assert.include(
      answer.text,
      "It is not working, so these wait as a held queue until it runs again."
    );
    assert.include(answer.text, "Only your own messages can be changed");
    assert.isFalse(answer.failed);
    assert.strictEqual(answer.details.queued, 5);
  });

  it("says plainly when nothing is queued", () => {
    assert.strictEqual(
      queueAnswerOf(resultOf({ queue: [] }), LIST).text,
      `Nothing is queued for subagent "Read the parser" (${CHILD}).`
    );
  });

  it("reads one message whole, the user's too, up to its limit", () => {
    const whole = "y".repeat(QUEUE_READ_LIMIT + 10);
    const answer = queueAnswerOf(
      resultOf({
        outcome: "read",
        target: Option.some(message(5, "user", whole)),
      }),
      { _tag: "Read", item: 5 }
    );

    assert.isTrue(
      answer.text.startsWith(
        `Item 5 (the user's, follow-up), queued for subagent "Read the parser" (${CHILD}):\n`
      )
    );
    assert.include(answer.text, "y".repeat(QUEUE_READ_LIMIT));
    assert.notInclude(answer.text, "y".repeat(QUEUE_READ_LIMIT + 1));
    assert.include(
      answer.text,
      `[Cut at 16,000 of ${(QUEUE_READ_LIMIT + 10).toLocaleString("en-US")} characters.]`
    );
    assert.isFalse(answer.failed);
  });

  it("leaves the user's message, a note and Cairn's prompt alone, and says whose each is", () => {
    const texts = (["user", "note", "brain"] as const).map((owner) => {
      const answer = queueAnswerOf(
        resultOf({
          outcome: "not_yours",
          target: Option.some(message(5, owner, "Theirs.")),
        }),
        { _tag: "Withdraw", item: 5 }
      );

      assert.isTrue(answer.failed);

      return answer.text;
    });

    assert.deepStrictEqual(texts, [
      `Item 5 in subagent "Read the parser" (${CHILD})'s queue is the user's own message. Only messages this thread sent can be changed; if the user's should change, tell the user. It was left as it is.`,
      `Item 5 in subagent "Read the parser" (${CHILD})'s queue is a note Cairn delivered, not a message this thread sent, so only Cairn places or withdraws it. It was left as it is.`,
      `Item 5 in subagent "Read the parser" (${CHILD})'s queue was queued by Cairn, such as a scheduled task's prompt, not by this thread, so it is not yours to change. It was left as it is.`,
    ]);
  });

  it("turns a message that is gone and a held queue into a sentence that says nothing was done", () => {
    const name = `subagent "Read the parser" (${CHILD})`;
    const answers = [
      queueAnswerOf(resultOf({ outcome: "not_found" }), {
        _tag: "Withdraw",
        item: 9,
      }),
      queueAnswerOf(resultOf({ outcome: "already_placed" }), {
        _tag: "Promote",
        item: 4,
      }),
      queueAnswerOf(resultOf({ outcome: "settled" }), {
        _tag: "Withdraw",
        item: 4,
      }),
      queueAnswerOf(resultOf({ outcome: "idle", working: false }), {
        _tag: "Promote",
        item: 4,
      }),
      queueAnswerOf(resultOf({ outcome: "idle", working: false }), {
        _tag: "Edit",
        item: 4,
        text: "New text.",
        requestId: EDIT_ID,
      }),
    ];

    assert.isTrue(answers.every((answer) => answer.failed));
    assert.deepStrictEqual(
      answers.map((answer) => answer.text),
      [
        `Subagent ${name.slice("subagent ".length)} has no queued message numbered 9, so nothing was done. A note riding on a settlement wake or a queued reset is not a message and cannot be changed. Call subagent_queue with action "list" for the current numbers.`,
        `Item 4 has already reached ${name}'s conversation, so it can no longer change and nothing was done. Send a correction with subagent_send if it needs one.`,
        `Item 4 is no longer queued for ${name}: it was withdrawn, moved or answered already, so nothing was done. Call subagent_queue with action "list" for the current queue.`,
        `Subagent ${name.slice("subagent ".length)} is not working: its queue is held until it runs again, so there is no run to steer and nothing was done. Withdraw item 4, or leave it for when the subagent runs again.`,
        `Subagent ${name.slice("subagent ".length)} is not working: its queue is held until it runs again, and editing item 4 would start it again, so nothing was done. Withdraw the message, and send a new one with subagent_send only if it should run now; that starts it with the held messages first.`,
      ]
    );
  });

  it("reports a change with the queue after it, and an edited message's new number", () => {
    const after = [QUEUE[1], QUEUE[2], QUEUE[3]].flatMap((one) =>
      one === undefined ? [] : [one]
    );
    const withdrawn = queueAnswerOf(
      resultOf({ outcome: "withdrawn", queue: after }),
      { _tag: "Withdraw", item: 4 }
    );
    const promoted = queueAnswerOf(resultOf({ outcome: "promoted" }), {
      _tag: "Promote",
      item: 4,
    });
    const edited = queueAnswerOf(
      resultOf({
        outcome: "edited",
        queue: [...after, message(11, "parent", "Check the lexer instead.")],
        newItem: Option.some(11),
      }),
      {
        _tag: "Edit",
        item: 4,
        text: "Check the lexer instead.",
        requestId: EDIT_ID,
      }
    );

    assert.isTrue(
      withdrawn.text.startsWith(
        `Withdrew item 4 from subagent "Read the parser" (${CHILD})'s queue; it will not read it.\n\n3 message(s) queued`
      )
    );
    assert.isTrue(
      promoted.text.startsWith(
        `Item 4 is now a steer: subagent "Read the parser" (${CHILD}) reads it at its next step instead of after its current answer.`
      )
    );
    assert.isTrue(
      edited.text.startsWith(
        `Replaced item 4: your new text is queued for subagent "Read the parser" (${CHILD}) as item 11, at the end of its queue.`
      )
    );
    assert.include(
      edited.text,
      '- item 11 (yours, follow-up): "Check the lexer instead."'
    );
    assert.isFalse(withdrawn.failed || promoted.failed || edited.failed);
    assert.deepStrictEqual(edited.details, {
      childThreadId: CHILD,
      action: "edit",
      outcome: "edited",
      item: Option.some(4),
      newItem: Option.some(11),
      queued: 4,
    });
  });

  it("says an edited steer is still a steer", () => {
    const edited = queueAnswerOf(
      resultOf({
        outcome: "edited",
        queue: [message(11, "parent", "Check the lexer instead.", "steer")],
        target: Option.some(message(4, "parent", "Check the parser.", "steer")),
        newItem: Option.some(11),
      }),
      {
        _tag: "Edit",
        item: 4,
        text: "Check the lexer instead.",
        requestId: EDIT_ID,
      }
    );

    assert.isTrue(
      edited.text.startsWith(
        `Replaced item 4: your new text is queued for subagent "Read the parser" (${CHILD}) as item 11, still a steer it reads at its next step.`
      )
    );
    assert.isFalse(edited.failed);
  });

  it("says a half-done edit withdrew the old message and did not queue the new text", () => {
    const unsent = queueAnswerOf(
      resultOf({
        outcome: "edit_unsent",
        queue: [QUEUE[1], QUEUE[3]].flatMap((one) =>
          one === undefined ? [] : [one]
        ),
        target: Option.some(message(4, "parent", "Check the parser too.")),
      }),
      {
        _tag: "Edit",
        item: 4,
        text: "Check the lexer instead.",
        requestId: EDIT_ID,
      }
    );

    assert.isTrue(
      unsent.text.startsWith(
        `Withdrew item 4 from subagent "Read the parser" (${CHILD})'s queue, but Cairn could not queue your new text, so the subagent will read neither. Send the new text with subagent_send.\n\n2 message(s) queued`
      )
    );
    assert.isTrue(unsent.failed);
    assert.strictEqual(unsent.details.outcome, "edit_unsent");
  });
});

const openHarness = (extension: Extension, faux: FauxProviderHandle) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const models = createModels();
      const registry = createRegistry();

      models.setProvider(faux.provider);
      registry.install(extension);

      const harness = await Harness.open(
        new MemoryStorage(),
        { models, registry },
        BACKGROUND_CONTEXT
      );

      harness.resume();

      return harness;
    }),
    (harness) =>
      Effect.promise(async () => {
        await harness.close(BACKGROUND_CONTEXT);
      })
  );

interface Seen {
  readonly text: string;
  readonly isError: boolean;
}

const unavailable = (operation: SubagentsUnavailable["operation"]) =>
  Effect.fail(
    new SubagentsUnavailable({
      operation,
      retryable: false,
      cause: "this test reaches only the queue",
    })
  );

const queueOnly = (requests: Ref.Ref<ReadonlyArray<QueueSubagentRequest>>) =>
  Layer.succeed(
    SubagentOperations,
    SubagentOperations.of({
      spawn: () => unavailable("spawn"),
      send: () => unavailable("send"),
      list: () => unavailable("list"),
      inspect: () => unavailable("inspect"),
      stop: () => unavailable("stop"),
      reply: () => unavailable("reply"),
      askParent: () => unavailable("ask_parent"),
      listModels: () => unavailable("list_models"),
      listLocations: () => unavailable("list_locations"),
      queue: (request) =>
        Effect.as(
          Ref.update(requests, (all) => [...all, request]),
          resultOf({
            outcome: request.command._tag === "Edit" ? "edited" : "listed",
            newItem:
              request.command._tag === "Edit" ? Option.some(11) : Option.none(),
          })
        ),
    })
  );

const callQueue = Effect.fnUntraced(function* (
  role: ThreadRole,
  ...calls: ReadonlyArray<JsonObject>
) {
  const requests = yield* Ref.make<ReadonlyArray<QueueSubagentRequest>>([]);
  const services = yield* Layer.build(
    SubagentTools.layerNoDeps.pipe(
      Layer.provide(
        Layer.mergeAll(queueOnly(requests), (yield* recorder).layer)
      )
    )
  );
  const { extension } = Context.get(services, SubagentTools);
  const faux = fauxProvider();
  const harness = yield* openHarness(extension, faux);
  const model = faux.getModel();
  const conversation = yield* Effect.promise(
    async () =>
      await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: { model: { provider: model.provider, modelId: model.id } },
          init: async (tx, conversationId) => {
            const doc = await tx.doc(ThreadDoc, conversationId);

            doc.threadId = PARENT;
            doc.role = role;
          },
        },
        BACKGROUND_CONTEXT
      )
  );

  faux.setResponses([
    fauxAssistantMessage(
      calls.map((args, index) =>
        fauxToolCall(SUBAGENT_QUEUE_TOOL, args, { id: `call_${String(index)}` })
      ),
      { stopReason: "toolUse" }
    ),
    fauxAssistantMessage([fauxText("done")]),
  ]);

  const seen = yield* Effect.promise(async () => {
    await conversation.submit(
      { type: "input", content: "go" },
      BACKGROUND_CONTEXT
    );
    await conversation.waitForIdle(BACKGROUND_CONTEXT);

    const view = await conversation.context(BACKGROUND_CONTEXT);

    return view.entries
      .filter((entry) => entry.kind === "pi.tool-result")
      .flatMap((entry) => entry.model ?? [])
      .flatMap((said): ReadonlyArray<Seen> =>
        said.role === "toolResult"
          ? [
              {
                text: said.content
                  .flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join("\n"),
                isError: said.isError,
              },
            ]
          : []
      );
  });

  return { seen, requests: yield* Ref.get(requests) };
});

const editCall = (text: string): JsonObject => ({
  thread_id: CHILD,
  action: "edit",
  item: 4,
  text,
});

describe("subagent_queue tool", () => {
  it.effect(
    "refuses a subagent's call without reaching the queue",
    () =>
      Effect.gen(function* () {
        const { seen, requests } = yield* callQueue("subagent", {
          thread_id: CHILD,
          action: "list",
        });

        assert.deepStrictEqual(seen, [
          {
            text: DELEGATING_REFUSED_TEXT(SUBAGENT_QUEUE_TOOL, "subagent"),
            isError: true,
          },
        ]);
        assert.deepStrictEqual(requests, []);
      }).pipe(Effect.scoped),
    TOOL_LIMIT
  );

  it.effect(
    "passes a project thread's edit on under a request id that counts as the parent's send",
    () =>
      Effect.gen(function* () {
        const { seen, requests } = yield* callQueue("project", {
          thread_id: CHILD,
          action: "edit",
          item: 4,
          text: "Check the lexer instead.",
        });
        const [request] = requests;

        assert.strictEqual(requests.length, 1);
        assert.strictEqual(request?.callerThreadId, PARENT);
        assert.strictEqual(request?.childThreadId, CHILD);
        assert.isTrue(
          request?.command._tag === "Edit" &&
            request.command.text === "Check the lexer instead." &&
            isSentByParent(request.command.requestId) &&
            request.command.requestId !== EDIT_ID
        );
        assert.strictEqual(seen.length, 1);
        assert.isFalse(seen[0]?.isError);
        assert.include(seen[0]?.text, "as item 11, at the end of its queue.");
      }).pipe(Effect.scoped),
    TOOL_LIMIT
  );

  it.effect(
    "gives every edit its own fresh request id",
    () =>
      Effect.gen(function* () {
        const { requests } = yield* callQueue(
          "project",
          editCall("Check the lexer instead."),
          editCall("Check the tests instead.")
        );
        const ids = requests.flatMap((request) =>
          request.command._tag === "Edit" ? [request.command.requestId] : []
        );

        assert.strictEqual(ids.length, 2);
        assert.notStrictEqual(ids[0], ids[1]);
        assert.isTrue(
          ids.every(
            (id) =>
              isSentByParent(id) &&
              id.length > sendRequestIdOf("").length &&
              id !== EDIT_ID
          )
        );
      }).pipe(Effect.scoped),
    TOOL_LIMIT
  );

  it.effect(
    "answers a call that is missing its item without reaching the queue",
    () =>
      Effect.gen(function* () {
        const { seen, requests } = yield* callQueue("scratch", {
          thread_id: CHILD,
          action: "withdraw",
        });

        assert.deepStrictEqual(seen, [
          {
            text: "withdraw needs item: the message's number, as subagent_queue's list gave it. Nothing was done.",
            isError: true,
          },
        ]);
        assert.deepStrictEqual(requests, []);
      }).pipe(Effect.scoped),
    TOOL_LIMIT
  );
});
