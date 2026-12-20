import { ApprovalId, ThreadId } from "@cairn/domain/Ids";
import { SUBAGENT_SEND_TOOL } from "@cairn/domain/SubagentTools";
import type { SubagentSendDetails } from "@cairn/domain/SubagentTools";
import { DisplayText, ModelSpec, Title } from "@cairn/domain/Types";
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
  awaitsAnswerText,
  busyText,
  SEND_DESCRIPTION,
  SendArgs,
  sendLevelText,
  sendModelText,
  sendText,
  stillStoppingText,
  SubagentAwaitsAnswer,
  SubagentBusy,
  SubagentLevelUnsupported,
  SubagentOperations,
  SubagentsUnavailable,
  SubagentTools,
} from "../src/tools/SubagentTools.ts";
import type {
  SendToSubagentError,
  SendToSubagentRequest,
} from "../src/tools/SubagentTools.ts";
import { recorder } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const CHILD = ThreadId.make("subagent-send-child");

const PARENT = ThreadId.make("thread-send-parent");

const SIDE = ModelSpec.make("openai/gpt-side");

const QUESTION = ApprovalId.make("tool.question-7");

const TOOL_LIMIT = testLimit(30_000);

const decodeArgs = toolArgumentsDecoder(SUBAGENT_SEND_TOOL, SendArgs);

const failureOf = <A>(result: Result.Result<A, { message: string }>): string =>
  Result.match(result, {
    onFailure: (invalid) => invalid.message,
    onSuccess: () => "",
  });

const details = (
  overrides: Partial<SubagentSendDetails> = {}
): SubagentSendDetails => ({
  childThreadId: CHILD,
  title: Option.some(Title.make("Read the parser")),
  delivery: "started",
  model: Option.none(),
  freshContext: false,
  onHand: Option.none(),
  ...overrides,
});

const awaiting = (withUser: boolean) =>
  new SubagentAwaitsAnswer({
    threadId: CHILD,
    question: {
      approvalId: QUESTION,
      question: DisplayText.make("Which branch?"),
    },
    withUser,
  });

describe("subagent_send arguments", () => {
  it("decodes a plain follow-up with no mode, fresh context or model", () => {
    const decoded = decodeArgs({ thread_id: CHILD, message: "More." });

    assert.isTrue(Result.isSuccess(decoded));
    assert.deepStrictEqual(Result.getOrThrow(decoded), {
      thread_id: CHILD,
      message: "More.",
    });
  });

  it("decodes a restart with a fresh context on another model, trimming the model", () => {
    const decoded = decodeArgs({
      thread_id: CHILD,
      message: "Start over.",
      mode: "restart",
      fresh_context: true,
      model: `  ${SIDE} `,
    });

    assert.deepStrictEqual(Result.getOrThrow(decoded), {
      thread_id: CHILD,
      message: "Start over.",
      mode: "restart",
      fresh_context: true,
      model: SIDE,
    });
  });

  it("refuses an unknown mode, a fresh_context that is not a boolean and a model that is not a spec", () => {
    const refused = [
      { thread_id: CHILD, message: "x", mode: "interrupt" },
      { thread_id: CHILD, message: "x", fresh_context: "yes" },
      { thread_id: CHILD, message: "x", model: "   " },
    ].map((args) => failureOf(decodeArgs(args)));

    for (const text of refused) {
      assert.notStrictEqual(text, "");
    }
  });

  it("tells the model what restart, fresh_context and model do, and where a question is answered", () => {
    for (const phrase of [
      '"restart"',
      "fresh_context",
      "model",
      "subagent_reply",
    ]) {
      assert.include(SEND_DESCRIPTION, phrase);
    }
  });
});

describe("subagent_send texts", () => {
  it("says a restart stopped the earlier work without waking the parent, and names a new model and a fresh context", () => {
    const text = sendText(
      details({
        delivery: "restarted",
        model: Option.some(SIDE),
        freshContext: true,
      })
    );

    assert.include(
      text,
      `Sent to subagent "Read the parser" (${CHILD}) on ${SIDE} without its earlier conversation; its earlier work was stopped without waking this thread, and it started working on this message.`
    );
  });

  it("says nothing of a model or context when neither changed", () => {
    assert.include(
      sendText(details({ delivery: "queued" })),
      `Sent to subagent "Read the parser" (${CHILD}); it reads it after its current answer.`
    );
  });

  it("points a parent at subagent_reply with the question's id while the question is its own", () => {
    const text = awaitsAnswerText(awaiting(false));

    assert.include(text, "Nothing was sent");
    assert.include(text, `approval_id ${QUESTION}`);
    assert.include(text, "The question: Which branch?");
    assert.include(
      text,
      `Answer it with subagent_reply and approval_id ${QUESTION}`
    );
    assert.include(text, "Never guess an answer.");
    assert.include(text, 'mode "restart"');
  });

  it("says a question that has gone to the user is the user's to answer", () => {
    const text = awaitsAnswerText(awaiting(true));

    assert.include(text, "The question has gone to the user");
    assert.notInclude(text, "Answer it with subagent_reply");
  });

  it("explains a refused fresh context, a stop that did not finish and a model that cannot run", () => {
    const busy = new SubagentBusy({ threadId: CHILD, reason: "fresh_context" });

    assert.include(busyText(busy), 'mode "restart"');
    assert.include(busyText(busy), "Nothing was sent");
    assert.include(stillStoppingText(CHILD), 'mode "follow_up"');
    assert.include(
      sendModelText(SIDE, "its provider is failing"),
      `Model ${SIDE} cannot run this subagent now: its provider is failing. Nothing was sent and its model was not changed.`
    );

    const level = sendLevelText(
      new SubagentLevelUnsupported({
        model: ModelSpec.make(`${SIDE}:max`),
        level: "max",
        levels: ["low", "high"],
      })
    );

    assert.include(level, "its levels are low, high");
    assert.include(level, "Nothing was sent and its model was not changed.");
    assert.notInclude(level, "No subagent was started");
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
      cause: "this test reaches only send",
    })
  );

const sendOnly = (
  requests: Ref.Ref<ReadonlyArray<SendToSubagentRequest>>,
  answer: (
    request: SendToSubagentRequest
  ) => Effect.Effect<SubagentSendDetails, SendToSubagentError>
) =>
  Layer.succeed(
    SubagentOperations,
    SubagentOperations.of({
      spawn: () => unavailable("spawn"),
      send: (request) =>
        Effect.andThen(
          Ref.update(requests, (all) => [...all, request]),
          answer(request)
        ),
      list: () => unavailable("list"),
      inspect: () => unavailable("inspect"),
      stop: () => unavailable("stop"),
      reply: () => unavailable("reply"),
      askParent: () => unavailable("ask_parent"),
      listModels: () => unavailable("list_models"),
      listLocations: () => unavailable("list_locations"),
      queue: () => unavailable("queue"),
    })
  );

const callSend = Effect.fnUntraced(function* (
  args: JsonObject,
  answer: (
    request: SendToSubagentRequest
  ) => Effect.Effect<SubagentSendDetails, SendToSubagentError>
) {
  const requests = yield* Ref.make<ReadonlyArray<SendToSubagentRequest>>([]);
  const services = yield* Layer.build(
    SubagentTools.layerNoDeps.pipe(
      Layer.provide(
        Layer.mergeAll(sendOnly(requests, answer), (yield* recorder).layer)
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
            doc.role = "project";
          },
        },
        BACKGROUND_CONTEXT
      )
  );

  faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall(SUBAGENT_SEND_TOOL, args, { id: "call_0" })],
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

describe("subagent_send tool", () => {
  it.effect(
    "passes a restart, a fresh context and a model on, and reports them",
    () =>
      Effect.gen(function* () {
        const { seen, requests } = yield* callSend(
          {
            thread_id: CHILD,
            message: "Start over on the lexer.",
            mode: "restart",
            fresh_context: true,
            model: SIDE,
          },
          (request) =>
            Effect.succeed(
              details({
                delivery: "restarted",
                model: request.model,
                freshContext: request.freshContext,
              })
            )
        );
        const [request] = requests;

        assert.strictEqual(requests.length, 1);
        assert.strictEqual(request?.mode, "restart");
        assert.isTrue(request?.freshContext);
        assert.deepStrictEqual(request?.model, Option.some(SIDE));
        assert.strictEqual(seen[0]?.isError, false);
        assert.include(seen[0]?.text ?? "", `on ${SIDE}`);
        assert.include(seen[0]?.text ?? "", "its earlier work was stopped");
      }).pipe(Effect.scoped),
    TOOL_LIMIT
  );

  it.effect(
    "sends a follow-up that keeps its context and model when neither is named",
    () =>
      Effect.gen(function* () {
        const { requests } = yield* callSend(
          { thread_id: CHILD, message: "More." },
          () => Effect.succeed(details())
        );

        assert.deepStrictEqual(
          requests.map((request) => ({
            mode: request.mode,
            freshContext: request.freshContext,
            model: request.model,
          })),
          [{ mode: "follow_up", freshContext: false, model: Option.none() }]
        );
      }).pipe(Effect.scoped),
    TOOL_LIMIT
  );

  it.effect(
    "turns a child's waiting question into a refusal that names subagent_reply",
    () =>
      Effect.gen(function* () {
        const { seen } = yield* callSend(
          { thread_id: CHILD, message: "More." },
          () => Effect.fail(awaiting(false))
        );

        assert.deepStrictEqual(seen, [
          { text: awaitsAnswerText(awaiting(false)), isError: true },
        ]);
      }).pipe(Effect.scoped),
    TOOL_LIMIT
  );
});
