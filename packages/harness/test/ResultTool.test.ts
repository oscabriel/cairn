import { ThreadId } from "@cairn/domain/Ids";
import {
  SUBAGENT_SEND_TOOL,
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
import {
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Predicate,
  Ref,
} from "effect";
import type { Schema } from "effect";

import { runIdOfTask, taskIdOfRun } from "../src/pi/PiHarness.ts";
import { ThreadDoc } from "../src/pi/ThreadDoc.ts";
import {
  SubagentOperations,
  SubagentsUnavailable,
  SubagentTools,
} from "../src/tools/SubagentTools.ts";
import type {
  SendToSubagentRequest,
  SpawnSubagentRequest,
} from "../src/tools/SubagentTools.ts";
import {
  acceptedResultOf,
  askRunForResult,
  freshRequest,
  MAX_OWED_RUNS,
  NUDGE_TEXT,
  readResultRequest,
  ResultRequestDoc,
  resultSchemaProblem,
  runOwesResult,
  writeResultRequest,
} from "../src/tools/TypedResult.ts";
import type {
  ResultRequest,
  ResultRequestState,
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
    cause: "this fake only spawns and sends",
  })
);

const refusal = new SubagentsUnavailable({
  operation: "send",
  retryable: false,
  cause: "this fake refuses",
});

interface SentSeen {
  readonly request: SendToSubagentRequest;
  readonly asked: ResultRequest;
}

interface Calls {
  readonly spawned: Ref.Ref<ReadonlyArray<SpawnSubagentRequest>>;
  readonly sent: Ref.Ref<ReadonlyArray<SentSeen>>;
}

const fakeOperations = (
  calls: Calls,
  opened: Deferred.Deferred<Harness>,
  refuses: boolean
) =>
  Layer.succeed(
    SubagentOperations,
    SubagentOperations.of({
      spawn: (request) =>
        Effect.gen(function* () {
          yield* Ref.update(calls.spawned, (all) => [...all, request]);

          if (refuses) {
            return yield* refusal;
          }

          return {
            childThreadId: request.childThreadId,
            title: request.title,
            model: Option.some(FAUX),
            workspaceKind: "ProjectCheckout" as const,
            place: Option.none(),
            handTitle: Option.none(),
            mode: "auto" as const,
            status: "starting" as const,
          };
        }),
      send: (request) =>
        Effect.gen(function* () {
          const harness = yield* Deferred.await(opened);
          const asked = yield* Effect.promise(
            async () =>
              await readResultRequest(
                harness,
                request.childThreadId,
                BACKGROUND_CONTEXT
              )
          );

          yield* Ref.update(calls.sent, (all) => [...all, { request, asked }]);

          if (refuses) {
            return yield* refusal;
          }

          return {
            childThreadId: request.childThreadId,
            title: Option.none(),
            delivery: "started" as const,
            model: Option.none(),
            freshContext: false,
            onHand: Option.none(),
          };
        }),
      list: () => unavailable,
      inspect: () => unavailable,
      stop: () => unavailable,
      reply: () => unavailable,
      askParent: () => unavailable,
      listModels: () => unavailable,
      listLocations: () => unavailable,
      queue: () => unavailable,
    })
  );

interface Rig {
  readonly harness: Harness;
  readonly extension: Extension;
  readonly faux: FauxProviderHandle;
  readonly spawned: Ref.Ref<ReadonlyArray<SpawnSubagentRequest>>;
  readonly sent: Ref.Ref<ReadonlyArray<SentSeen>>;
}

const rigWith = Effect.fnUntraced(function* (refuses: boolean) {
  const calls: Calls = {
    spawned: yield* Ref.make<ReadonlyArray<SpawnSubagentRequest>>([]),
    sent: yield* Ref.make<ReadonlyArray<SentSeen>>([]),
  };
  const opened = yield* Deferred.make<Harness>();
  const services = yield* Layer.build(
    SubagentTools.layerNoDeps.pipe(
      Layer.provide(
        Layer.mergeAll(
          fakeOperations(calls, opened, refuses),
          (yield* recorder).layer
        )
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

      const started = await Harness.open(
        new MemoryStorage(),
        { models, registry },
        BACKGROUND_CONTEXT
      );

      started.resume();

      return started;
    }),
    (started) =>
      Effect.ignore(
        Effect.tryPromise(async () => {
          await started.close(BACKGROUND_CONTEXT);
        })
      )
  );

  yield* Deferred.succeed(opened, harness);

  return {
    harness,
    extension,
    faux,
    spawned: calls.spawned,
    sent: calls.sent,
  } satisfies Rig;
});

const rig = rigWith(false);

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

const setRequest = (current: Rig, threadId: ThreadId, request: ResultRequest) =>
  Effect.promise(async () => {
    await current.harness.commit(
      async (tx) => await writeResultRequest(tx, threadId, request),
      BACKGROUND_CONTEXT
    );
  });

const askFor = (current: Rig, threadId: ThreadId, schema: Schema.JsonObject) =>
  setRequest(current, threadId, freshRequest(Option.some(schema)));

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

const OTHER_SCHEMA: Schema.JsonObject = {
  type: "object",
  properties: { answer: { type: "string" } },
  required: ["answer"],
};

const OWED: ResultRequest = {
  schema: Option.some(OTHER_SCHEMA),
  calls: 1,
  nudgeCounted: false,
  accepted: false,
};

const sendTo = (current: Rig, schema: Option.Option<Schema.JsonObject>) =>
  Effect.gen(function* () {
    const parent = yield* openThread(current, PARENT, "project");

    return yield* run(current, parent, [
      toolTurn(SUBAGENT_SEND_TOOL, {
        thread_id: CHILD,
        message: "Count them again.",
        ...Option.match(schema, {
          onNone: () => ({}),
          onSome: (found) => ({ output_schema: found }),
        }),
      }),
      textTurn("Sent."),
    ]);
  });

describe("output_schema on subagent_send", () => {
  it.effect(
    "hands the schema to the operation that starts the run, and leaves the request alone until it does",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;

        yield* setRequest(current, CHILD, OWED);

        const entries = yield* sendTo(current, Option.some(COUNT_SCHEMA));
        const [seen] = yield* Ref.get(current.sent);

        assert.isFalse(resultsOf(entries)[0]?.isError);
        assert.deepStrictEqual(
          seen?.request.outputSchema,
          Option.some(COUNT_SCHEMA)
        );
        assert.deepStrictEqual(seen?.asked, OWED);
        assert.deepStrictEqual(yield* requestOf(current, CHILD), OWED);
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );

  it.effect(
    "hands no schema on when the parent passes none, so the operation decides what the run owes",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;

        yield* setRequest(current, CHILD, OWED);
        yield* sendTo(current, Option.none());

        const [seen] = yield* Ref.get(current.sent);

        assert.deepStrictEqual(seen?.request.outputSchema, Option.none());
        assert.deepStrictEqual(yield* requestOf(current, CHILD), OWED);
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );

  it.effect(
    "a refused send never touches the request of the thread it named",
    () =>
      Effect.gen(function* () {
        const current = yield* rigWith(true);

        yield* setRequest(current, CHILD, OWED);

        const entries = yield* sendTo(current, Option.some(COUNT_SCHEMA));
        const [seen] = yield* Ref.get(current.sent);

        assert.isTrue(resultsOf(entries)[0]?.isError);
        assert.deepStrictEqual(seen?.asked, OWED);
        assert.deepStrictEqual(yield* requestOf(current, CHILD), OWED);
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );
});

const OWING = ThreadId.make("thr_owing");

const taskOf = (task: number) =>
  Option.getOrThrow(taskIdOfRun(runIdOfTask(task)));

const askRun = (
  current: Rig,
  task: number,
  schema: Option.Option<Schema.JsonObject>
) =>
  Effect.promise(async () => {
    await current.harness.commit(async (tx) => {
      await askRunForResult(tx, OWING, taskOf(task), schema);
    }, BACKGROUND_CONTEXT);
  });

const owing = (current: Rig, tasks: ReadonlyArray<number>) =>
  Effect.forEach(tasks, (task) =>
    Effect.promise(
      async () =>
        await runOwesResult(
          current.harness,
          OWING,
          taskOf(task),
          BACKGROUND_CONTEXT
        )
    )
  );

const storeAs = (current: Rig, change: (state: ResultRequestState) => void) =>
  Effect.promise(async () => {
    await current.harness.commit(async (tx) => {
      change(await tx.doc(ResultRequestDoc, OWING, null));
    }, BACKGROUND_CONTEXT);
  });

const TYPED = Option.some(COUNT_SCHEMA);

describe("what each run of a thread owed", () => {
  it.effect(
    "reads a request stored before runs were kept, and keeps what its run owed once another run starts",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;

        yield* askFor(current, OWING, COUNT_SCHEMA);
        yield* storeAs(current, (state) => {
          Reflect.deleteProperty(state, "firstRunTask");
          Reflect.deleteProperty(state, "owedRuns");
        });

        const stored = yield* owing(current, [5]);

        yield* askRun(current, 10, Option.none());

        assert.deepStrictEqual(
          { stored, after: yield* owing(current, [5, 10]) },
          { stored: [true], after: [true, false] }
        );
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );

  it.effect(
    "keeps consecutive runs that owed one as one range, and no more than the newest ranges",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;
        const ranges = Effect.promise(async () => {
          const state = await current.harness.snapshot(
            ResultRequestDoc,
            OWING,
            BACKGROUND_CONTEXT
          );

          return state?.owedRuns.length;
        });

        for (const task of [10, 20, 30]) {
          yield* askRun(current, task, TYPED);
        }

        const owedByLast = yield* owing(current, [30]);

        yield* askRun(current, 40, Option.none());

        const joined = yield* ranges;

        for (let index = 0; index < MAX_OWED_RUNS; index += 1) {
          yield* askRun(current, 100 + index * 2, TYPED);
          yield* askRun(current, 101 + index * 2, Option.none());
        }

        assert.deepStrictEqual(
          {
            owedByLast,
            joined,
            kept: yield* ranges,
            newest: yield* owing(current, [
              100,
              101,
              98 + MAX_OWED_RUNS * 2,
              99 + MAX_OWED_RUNS * 2,
            ]),
          },
          {
            owedByLast: [true],
            joined: 1,
            kept: MAX_OWED_RUNS,
            newest: [true, false, true, false],
          }
        );
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );
});

describe("a result request written for no run in particular", () => {
  it.effect(
    "covers every run before the next, in place of what earlier requests kept",
    () =>
      Effect.gen(function* () {
        const current = yield* rig;

        yield* askRun(current, 10, TYPED);
        yield* askRun(current, 20, Option.none());

        const kept = yield* owing(current, [10, 20]);

        yield* setRequest(current, OWING, freshRequest(Option.none()));
        yield* askRun(current, 30, Option.none());

        assert.deepStrictEqual(
          { kept, after: yield* owing(current, [10, 20, 30]) },
          { kept: [true, false], after: [false, false, false] }
        );
      }).pipe(Effect.scoped),
    RESULT_LIMIT
  );
});

describe("a refused subagent_spawn", () => {
  it.effect(
    "leaves no request for the child it did not start",
    () =>
      Effect.gen(function* () {
        const current = yield* rigWith(true);
        const parent = yield* openThread(current, PARENT, "project");
        const entries = yield* run(current, parent, [
          toolTurn(SUBAGENT_SPAWN_TOOL, {
            title: "Count files",
            task: "Count the files.",
            output_schema: COUNT_SCHEMA,
          }),
          textTurn("Refused."),
        ]);
        const [spawned] = yield* Ref.get(current.spawned);

        assert.isDefined(spawned);
        assert.isTrue(resultsOf(entries)[0]?.isError);
        assert.deepStrictEqual(
          (yield* requestOf(current, spawned.childThreadId)).schema,
          Option.none()
        );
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
