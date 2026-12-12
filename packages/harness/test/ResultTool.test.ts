import { ThreadId } from "@cairn/domain/Ids";
import {
  SUBAGENT_SPAWN_TOOL,
  SUBMIT_RESULT_TOOL,
  submitResultOfDetails,
} from "@cairn/domain/SubagentTools";
import { ModelSpec } from "@cairn/domain/Types";
import type { ThreadRole } from "@cairn/domain/Types";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type {
  AssistantMessage,
  FauxProviderHandle,
  FauxResponseStep,
  Message,
  ToolCall,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type {
  Conversation,
  EntryRecord,
  Extension,
} from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Predicate, Ref } from "effect";
import type { Schema } from "effect";

import { ThreadDoc } from "../src/pi/ThreadDoc.ts";
import {
  SubagentOperations,
  SubagentsUnavailable,
  SubagentTools,
} from "../src/tools/SubagentTools.ts";
import type { SpawnSubagentRequest } from "../src/tools/SubagentTools.ts";
import {
  acceptedResultOf,
  freshRequest,
  NUDGE_TEXT,
  readResultRequest,
  resultSchemaProblem,
  writeResultRequest,
} from "../src/tools/TypedResult.ts";
import { recorder } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const RESULT_LIMIT = testLimit(30_000);

const PARENT = ThreadId.make("thread-result-parent");

const CHILD = ThreadId.make("subagent-result-child");

const FAUX = ModelSpec.make("faux/faux-1");

const COUNT_SCHEMA: Schema.JsonObject = {
  type: "object",
  properties: {
    count: { type: "integer" },
    files: { type: "array", items: { type: "string" } },
  },
  required: ["count", "files"],
  additionalProperties: false,
};

const unavailable = Effect.fail(
  new SubagentsUnavailable({
    operation: "list",
    retryable: false,
    cause: "this fake only spawns",
  })
);

const fakeOperations = (
  spawned: Ref.Ref<ReadonlyArray<SpawnSubagentRequest>>
) =>
  Layer.succeed(
    SubagentOperations,
    SubagentOperations.of({
      spawn: (request) =>
        Effect.as(
          Ref.update(spawned, (all) => [...all, request]),
          {
            childThreadId: request.childThreadId,
            title: request.title,
            model: FAUX,
            workspaceKind: "ProjectCheckout" as const,
            mode: "auto" as const,
            status: "starting" as const,
          }
        ),
      send: () => unavailable,
      list: () => unavailable,
      inspect: () => unavailable,
      stop: () => unavailable,
      reply: () => unavailable,
      askParent: () => unavailable,
      listModels: () => unavailable,
      queue: () => unavailable,
    })
  );

interface Rig {
  readonly harness: Harness;
  readonly extension: Extension;
  readonly faux: FauxProviderHandle;
  readonly spawned: Ref.Ref<ReadonlyArray<SpawnSubagentRequest>>;
}

const rig = Effect.gen(function* () {
  const spawned = yield* Ref.make<ReadonlyArray<SpawnSubagentRequest>>([]);
  const services = yield* Layer.build(
    SubagentTools.layerNoDeps.pipe(
      Layer.provide(
        Layer.mergeAll(fakeOperations(spawned), (yield* recorder).layer)
      )
    )
  );
  const { extension } = Context.get(services, SubagentTools);
  const faux = fauxProvider();
  const harness = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const models = createModels();
      const registry = createRegistry();

      models.setProvider(faux.provider);
      registry.install(extension);

      const opened = await Harness.open(
        new MemoryStorage(),
        { models, registry },
        BACKGROUND_CONTEXT
      );

      opened.resume();

      return opened;
    }),
    (opened) =>
      Effect.ignore(
        Effect.tryPromise(async () => {
          await opened.close(BACKGROUND_CONTEXT);
        })
      )
  );

  return { harness, extension, faux, spawned } satisfies Rig;
});

const openThread = (current: Rig, threadId: ThreadId, role: ThreadRole) =>
  Effect.promise(async () => {
    const model = current.faux.getModel();

    return await current.harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: model.provider, modelId: model.id } },
        init: async (tx, conversationId) => {
          const doc = await tx.doc(ThreadDoc, conversationId);

          doc.threadId = threadId;
          doc.role = role;
        },
      },
      BACKGROUND_CONTEXT
    );
  });

const askFor = (current: Rig, threadId: ThreadId, schema: Schema.JsonObject) =>
  Effect.promise(async () => {
    await current.harness.commit(
      async (tx) =>
        await writeResultRequest(
          tx,
          threadId,
          freshRequest(Option.some(schema))
        ),
      BACKGROUND_CONTEXT
    );
  });

const requestOf = (current: Rig, threadId: ThreadId) =>
  Effect.promise(
    async () =>
      await readResultRequest(current.harness, threadId, BACKGROUND_CONTEXT)
  );

const submitTurn = (args: ToolCall["arguments"]): AssistantMessage =>
  fauxAssistantMessage(
    [fauxToolCall(SUBMIT_RESULT_TOOL, args, { id: "call_0" })],
    {
      stopReason: "toolUse",
    }
  );

const toolTurn = (
  name: string,
  args: ToolCall["arguments"]
): AssistantMessage =>
  fauxAssistantMessage([fauxToolCall(name, args, { id: "call_0" })], {
    stopReason: "toolUse",
  });

const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

const run = (
  current: Rig,
  conversation: Conversation,
  steps: ReadonlyArray<FauxResponseStep>
) =>
  Effect.gen(function* () {
    current.faux.setResponses([...steps]);

    yield* Effect.promise(async () => {
      await conversation.submit(
        { type: "input", content: "Count the files." },
        BACKGROUND_CONTEXT
      );
      await conversation.waitForIdle(BACKGROUND_CONTEXT);
    });

    return yield* Effect.promise(async () => {
      const view = await conversation.context(BACKGROUND_CONTEXT);

      return view.entries;
    });
  });

const textOfContent = (
  content:
    | string
    | ReadonlyArray<{ readonly type: string; readonly text?: string }>
): string =>
  Predicate.isString(content)
    ? content
    : content.map((part) => part.text ?? "").join("");

interface Seen {
  readonly name: string;
  readonly text: string;
  readonly isError: boolean;
  readonly details: unknown;
}

const resultsOf = (entries: ReadonlyArray<EntryRecord>): ReadonlyArray<Seen> =>
  entries.flatMap((entry) =>
    (entry.model ?? []).flatMap((message): ReadonlyArray<Seen> =>
      message.role === "toolResult"
        ? [
            {
              name: message.toolName,
              text: textOfContent(message.content),
              isError: message.isError,
              details: message.details,
            },
          ]
        : []
    )
  );

const nudgesOf = (entries: ReadonlyArray<EntryRecord>): number =>
  entries.filter((entry) =>
    (entry.model ?? []).some(
      (message) =>
        message.role === "user" &&
        textOfContent(message.content).trim() === NUDGE_TEXT
    )
  ).length;

const answersOf = (
  entries: ReadonlyArray<EntryRecord>
): ReadonlyArray<string> =>
  entries.flatMap((entry) =>
    (entry.model ?? []).flatMap((message) =>
      message.role === "assistant"
        ? message.content.flatMap((part) =>
            part.type === "text" ? [part.text] : []
          )
        : []
    )
  );

const VALID = {
  result: { count: 3, files: ["a.ts", "b.ts", "c.ts"] },
  divergence: "None",
};

const INVALID = { result: { count: "three", files: ["a.ts"] } };

describe("the result tool", () => {
  it.effect(
    "accepts a value that fits the schema, stores it, and ends the run",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;

        yield* askFor(current, CHILD, COUNT_SCHEMA);

        const child = yield* openThread(current, CHILD, "subagent");
        const entries = yield* run(current, child, [
          submitTurn(VALID),
          textTurn("never asked for"),
        ]);
        const [seen] = resultsOf(entries);

        assert.isDefined(seen);
        assert.isFalse(seen.isError);
        assert.include(seen.text, "Result accepted.");
        assert.deepStrictEqual(
          submitResultOfDetails(seen.details),
          Option.some({ ...VALID, attempt: 1 })
        );
        assert.deepStrictEqual(
          entries.flatMap((entry) => Option.toArray(acceptedResultOf(entry))),
          [{ value: VALID.result, divergence: "None" }]
        );
        assert.strictEqual(current.faux.getPendingResponseCount(), 1);
        assert.isTrue((yield* requestOf(current, CHILD)).accepted);
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );

  it.effect(
    "refuses a value that does not fit, naming the failing path, and takes a fixed one",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;

        yield* askFor(current, CHILD, COUNT_SCHEMA);

        const child = yield* openThread(current, CHILD, "subagent");
        const entries = yield* run(current, child, [
          submitTurn(INVALID),
          submitTurn({ ...VALID, result: JSON.stringify(VALID.result) }),
        ]);
        const seen = resultsOf(entries);

        assert.strictEqual(seen.length, 2);
        assert.isTrue(seen[0]?.isError);
        assert.include(seen[0]?.text, "attempt 1 of 2");
        assert.include(seen[0]?.text, "result.count");
        assert.notInclude(seen[0]?.text, "result.files");
        assert.isFalse(seen[1]?.isError);
        assert.deepStrictEqual(
          Option.map(submitResultOfDetails(seen[1]?.details), (found) => [
            found.result,
            found.attempt,
          ]),
          Option.some([VALID.result, 2])
        );
        assert.strictEqual(nudgesOf(entries), 0);
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );

  it.effect(
    "nudges a run that ends without a result once, and the nudge counts as an attempt",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;

        yield* askFor(current, CHILD, COUNT_SCHEMA);

        const child = yield* openThread(current, CHILD, "subagent");
        const entries = yield* run(current, child, [
          textTurn("There are three files."),
          submitTurn(INVALID),
          textTurn("I could not make it fit."),
          textTurn("never asked for"),
        ]);
        const seen = resultsOf(entries);

        assert.strictEqual(nudgesOf(entries), 1);
        assert.strictEqual(seen.length, 1);
        assert.include(seen[0]?.text, "attempt 2 of 2");
        assert.include(seen[0]?.text, "No attempts are left");
        assert.deepStrictEqual(answersOf(entries), [
          "There are three files.",
          "I could not make it fit.",
        ]);
        assert.strictEqual(current.faux.getPendingResponseCount(), 1);
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );

  it.effect(
    "refuses a third attempt and nudges no run that used both",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;

        yield* askFor(current, CHILD, COUNT_SCHEMA);

        const child = yield* openThread(current, CHILD, "subagent");
        const entries = yield* run(current, child, [
          submitTurn(INVALID),
          submitTurn(INVALID),
          submitTurn(VALID),
          textTurn("Three files, in plain text."),
          textTurn("never asked for"),
        ]);
        const seen = resultsOf(entries);

        assert.deepStrictEqual(
          seen.map((result) => result.isError),
          [true, true, true]
        );
        assert.include(seen[1]?.text, "attempt 2 of 2");
        assert.include(seen[2]?.text, "no attempts are left");
        assert.strictEqual(nudgesOf(entries), 0);
        assert.isFalse((yield* requestOf(current, CHILD)).accepted);
        assert.strictEqual(current.faux.getPendingResponseCount(), 1);
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );

  it.effect(
    "refuses a submission nobody asked for and nudges nobody",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;
        const child = yield* openThread(current, CHILD, "subagent");
        const entries = yield* run(current, child, [
          submitTurn(VALID),
          textTurn("Done."),
          textTurn("never asked for"),
        ]);
        const [seen] = resultsOf(entries);

        assert.isTrue(seen?.isError);
        assert.include(seen?.text, "did not ask this run for a typed result");
        assert.strictEqual(nudgesOf(entries), 0);
        assert.strictEqual(current.faux.getPendingResponseCount(), 1);
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );

  it.effect(
    "shows the child the schema its parent asked for",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;
        const offered: Array<unknown> = [];
        const capture: FauxResponseStep = (context) => {
          offered.push(
            ...context.messages.flatMap((message: Message) =>
              message.role === "system"
                ? (message.toolsAdded ?? []).filter(
                    (tool) => tool.name === SUBMIT_RESULT_TOOL
                  )
                : []
            )
          );

          return submitTurn(VALID);
        };

        yield* askFor(current, CHILD, COUNT_SCHEMA);

        const child = yield* openThread(current, CHILD, "subagent");

        yield* run(current, child, [capture]);

        const [tool] = offered;

        assert.isTrue(Predicate.isObject(tool));
        assert.deepNestedPropertyVal(
          tool,
          "parameters.properties.result",
          COUNT_SCHEMA
        );
        assert.include(
          Predicate.isObject(tool) && "description" in tool
            ? String(tool.description)
            : "",
          "Your parent asked this run for a typed result"
        );
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );
});

describe("output_schema on subagent_spawn", () => {
  it.effect(
    "asks the new child's run for a typed result",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;
        const parent = yield* openThread(current, PARENT, "project");
        const entries = yield* run(current, parent, [
          toolTurn(SUBAGENT_SPAWN_TOOL, {
            title: "Count files",
            task: "Count the files.",
            output_schema: COUNT_SCHEMA,
          }),
          textTurn("Started."),
        ]);
        const [spawned] = yield* Ref.get(current.spawned);

        assert.isDefined(spawned);
        assert.isFalse(resultsOf(entries)[0]?.isError);
        assert.deepStrictEqual(
          (yield* requestOf(current, spawned.childThreadId)).schema,
          Option.some(COUNT_SCHEMA)
        );
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );

  it.effect(
    "refuses a schema whose root is a union and starts nothing",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;
        const parent = yield* openThread(current, PARENT, "project");
        const entries = yield* run(current, parent, [
          toolTurn(SUBAGENT_SPAWN_TOOL, {
            title: "Count files",
            task: "Count the files.",
            output_schema: {
              anyOf: [{ type: "string" }, { type: "integer" }],
            },
          }),
          textTurn("Refused."),
        ]);
        const [seen] = resultsOf(entries);

        assert.isTrue(seen?.isError);
        assert.include(seen?.text, "root is a union");
        assert.include(seen?.text, "No subagent was started.");
        assert.deepStrictEqual(yield* Ref.get(current.spawned), []);
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );
});

describe("an output_schema the brain checks", () => {
  const nested = (depth: number): Schema.JsonObject =>
    depth === 0
      ? { type: "string" }
      : { type: "object", properties: { inner: nested(depth - 1) } };

  it("takes an ordinary object schema", () => {
    assert.isTrue(Option.isNone(resultSchemaProblem(COUNT_SCHEMA)));
  });

  it("refuses a schema nested too deep, one too large, and one it cannot compile", () => {
    assert.include(
      Option.getOrElse(resultSchemaProblem(nested(9)), () => ""),
      "nests more than 8"
    );
    assert.include(
      Option.getOrElse(
        resultSchemaProblem({
          type: "object",
          description: "x".repeat(17_000),
        }),
        () => ""
      ),
      "the limit is 16384"
    );
    assert.include(
      Option.getOrElse(
        resultSchemaProblem({ type: "string", pattern: "(" }),
        () => ""
      ),
      "not a JSON Schema"
    );
  });
});
