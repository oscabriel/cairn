import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { PiHarnessPort, RequestId } from "@cairn/domain/Ports";
import type { ConversationSpec } from "@cairn/domain/Ports";
import { DEFAULT_PERMISSIONS, ModelSpec } from "@cairn/domain/Types";
import type {
  PermissionMode,
  Permissions,
  ThreadRole,
} from "@cairn/domain/Types";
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
  ToolCall,
} from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { defineExtension, MemoryStorage } from "@earendil-works/pi-durable";
import type {
  EntryRecord,
  HarnessSettings,
  Storage,
} from "@earendil-works/pi-durable";
import { NodeServices } from "@effect/platform-node";
import {
  Context,
  Effect,
  Exit,
  Latch,
  Layer,
  Option,
  Queue,
  Ref,
  Scope,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { vi } from "vitest";

import { AttachmentStage } from "../src/attachments/AttachmentStage.ts";
import { AttachmentStore } from "../src/attachments/AttachmentStore.ts";
import {
  Codemode,
  WorkflowGatePort,
  WorkflowNodes,
} from "../src/codemode/Codemode.ts";
import type {
  ApprovedLaunch,
  NodeCall,
  NodeOutcome,
} from "../src/codemode/Codemode.ts";
import {
  WorkflowProposer,
  WorkflowsUnavailable,
} from "../src/codemode/WorkflowPlanTool.ts";
import { SlashCommands } from "../src/context/SlashCommands.ts";
import { HtmlBrowser } from "../src/html/HeadlessChrome.ts";
import { HtmlRender, HtmlRenderRegistrar } from "../src/html/HtmlRender.ts";
import { PublicAddress } from "../src/html/PublicProxy.ts";
import type { AddressOf } from "../src/html/PublicProxy.ts";
import { cairnExtensions } from "../src/pi/CairnExtensions.ts";
import type { OrderedExtension } from "../src/pi/ExtensionOrder.ts";
import { HarnessModels } from "../src/pi/HarnessModels.ts";
import {
  CrashGuardLimit,
  PiHarness,
  PiHarnessSettings,
} from "../src/pi/PiHarness.ts";
import { PiStorage } from "../src/pi/PiStorage.ts";
import { ApprovalGate, ApprovalRequester } from "../src/tools/ApprovalGate.ts";
import type {
  ToolApprovalRequest,
  UserQuestionRequest,
} from "../src/tools/ApprovalGate.ts";
import { CodingTools } from "../src/tools/CodingTools.ts";
import { GOAL_TOOLS_EXTENSION, GoalTools } from "../src/tools/GoalTools.ts";
import { HtmlRenderTools } from "../src/tools/HtmlRenderTools.ts";
import {
  SCHEDULE_TOOLS_EXTENSION,
  ScheduleTools,
} from "../src/tools/ScheduleTools.ts";
import {
  SECRET_TOOLS_EXTENSION,
  SecretTools,
} from "../src/tools/SecretTools.ts";
import {
  SUBAGENT_TOOLS_EXTENSION,
  SubagentOperations,
  SubagentsUnavailable,
  SubagentTools,
} from "../src/tools/SubagentTools.ts";
import type { SubagentSummary } from "../src/tools/SubagentTools.ts";
import {
  THREAD_READ_TOOLS_EXTENSION,
  ThreadReadTools,
} from "../src/tools/ThreadReadTools.ts";
import { TranscriptHub } from "../src/transcript/TranscriptHub.ts";
import { TranscriptStream } from "../src/transcript/TranscriptStream.ts";

export const FAUX_MODEL = ModelSpec.make("faux/faux-1");

export const PROJECT = ProjectId.make("proj_test");

export const thread = (id: string) => ThreadId.make(id);

export const request = (id: string) => RequestId.make(id);

export const tempDir = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(path.join(tmpdir(), "cairn-harness-"))),
  (dir) =>
    Effect.sync(() => {
      rmSync(dir, { recursive: true, force: true });
    })
);

export const homeAt = (home: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      vi.stubEnv("HOME", home);
    }),
    () =>
      Effect.sync(() => {
        vi.unstubAllEnvs();
      })
  );

export const permissionsOf = (
  mode: PermissionMode,
  allow: ReadonlyArray<string> = []
): Permissions => ({ mode, allow });

export const specOf = (
  threadId: ThreadId,
  cwd: string,
  permissions: Permissions = DEFAULT_PERMISSIONS,
  role: ThreadRole = "project"
): ConversationSpec => ({
  threadId,
  projectId: PROJECT,
  lineage: Option.none(),
  role,
  origin: Option.none(),
  projectTitle: Option.none(),
  model: Option.some(FAUX_MODEL),
  workspace: { _tag: "ScratchDir", path: Option.some(cwd) },
  permissions,
});

export const toolTurn = (
  calls: ReadonlyArray<readonly [string, ToolCall["arguments"]]>
): AssistantMessage =>
  fauxAssistantMessage(
    calls.map(([name, args], index) =>
      fauxToolCall(name, args, { id: `call_${String(index)}` })
    ),
    { stopReason: "toolUse" }
  );

export const textTurn = (text: string): AssistantMessage =>
  fauxAssistantMessage([fauxText(text)]);

export interface CrashableStorage {
  readonly storage: Storage;
  crash(): void;
}

const refuse = async () =>
  await Promise.reject(new Error("the brain process stopped"));

const keep = async () => {
  await Promise.resolve();
};

const boundMember = (target: object, property: string | symbol): unknown => {
  const value: unknown = Reflect.get(target, property, target);

  return typeof value === "function" ? value.bind(target) : value;
};

export const crashable = (inner: MemoryStorage): CrashableStorage => {
  const state = { crashed: false };

  const storage = new Proxy(inner, {
    get: (target, property) => {
      if (property === "close") {
        return keep;
      }

      if (state.crashed && (property === "commit" || property === "mintId")) {
        return refuse;
      }

      return boundMember(target, property);
    },
  });

  return {
    storage,
    crash: () => {
      state.crashed = true;
    },
  };
};

export const freshStorage = () => new MemoryStorage();

export interface Recorder {
  readonly requests: Queue.Queue<ToolApprovalRequest>;
  readonly questions: Queue.Queue<UserQuestionRequest>;
  readonly layer: Layer.Layer<ApprovalRequester>;
}

export const recorder = Effect.map(
  Effect.all([
    Queue.unbounded<ToolApprovalRequest>(),
    Queue.unbounded<UserQuestionRequest>(),
  ]),
  ([requests, questions]): Recorder => ({
    requests,
    questions,
    layer: Layer.succeed(
      ApprovalRequester,
      ApprovalRequester.of({
        request: (approval) => Effect.asVoid(Queue.offer(requests, approval)),
        askUser: (question) => Effect.asVoid(Queue.offer(questions, question)),
        askSecret: () => Effect.void,
      })
    ),
  })
);

export interface WorkflowFixture {
  readonly launches: Ref.Ref<ReadonlyMap<string, ApprovedLaunch>>;
  readonly binds: Ref.Ref<ReadonlyArray<string>>;
  readonly nodeCalls: Ref.Ref<ReadonlyArray<NodeCall>>;
  readonly agentGate: Latch.Latch;
  readonly launchAsked: Latch.Latch;
  readonly launchGate: Latch.Latch;
  readonly layer: Layer.Layer<WorkflowGatePort | WorkflowNodes>;
}

const nodeOutcome = (call: NodeCall): NodeOutcome =>
  call.name === "budget"
    ? { status: "ok", value: { spent: 0, remaining: null }, reason: null }
    : {
        status: "ok",
        value: { node: call.name, args: call.args },
        reason: null,
      };

export const workflowFixture = Effect.gen(function* () {
  const launches = yield* Ref.make<ReadonlyMap<string, ApprovedLaunch>>(
    new Map()
  );
  const binds = yield* Ref.make<ReadonlyArray<string>>([]);
  const nodeCalls = yield* Ref.make<ReadonlyArray<NodeCall>>([]);
  const agentGate = yield* Latch.make(true);
  const launchAsked = yield* Latch.make(false);
  const launchGate = yield* Latch.make(true);

  return {
    launches,
    binds,
    nodeCalls,
    agentGate,
    launchAsked,
    launchGate,
    layer: Layer.mergeAll(
      Layer.succeed(
        WorkflowGatePort,
        WorkflowGatePort.of({
          approvedLaunch: (threadId) =>
            Effect.gen(function* () {
              yield* launchAsked.open;
              yield* launchGate.await;

              return Option.fromUndefinedOr(
                (yield* Ref.get(launches)).get(threadId)
              );
            }),
          bind: (workflowId) =>
            Ref.update(binds, (all) => [...all, workflowId]),
          finish: () => Effect.void,
        })
      ),
      Layer.succeed(
        WorkflowNodes,
        WorkflowNodes.of({
          run: (call) =>
            Ref.update(nodeCalls, (all) => [...all, call]).pipe(
              Effect.andThen(
                call.name === "agent" ? agentGate.await : Effect.void
              ),
              Effect.as(nodeOutcome(call))
            ),
        })
      )
    ),
  } satisfies WorkflowFixture;
});

export interface KitOptions {
  readonly storage: Storage;
  readonly faux: FauxProviderHandle;
  readonly requester: Layer.Layer<ApprovalRequester>;
  readonly workflow: Layer.Layer<WorkflowGatePort | WorkflowNodes>;
  readonly guardLimit?: Option.Option<number>;
  readonly harnessModels?: Layer.Layer<HarnessModels>;
  readonly settings?: HarnessSettings;
  readonly attachmentsDirectory?: string;
  readonly htmlRegistrar?: Layer.Layer<HtmlRenderRegistrar>;
  readonly publicAddress?: AddressOf;
  readonly subagents?: Layer.Layer<SubagentOperations>;
  readonly subagentTools?: Layer.Layer<SubagentTools>;
  readonly proposer?: Layer.Layer<WorkflowProposer>;
  readonly secretTools?: Layer.Layer<SecretTools>;
  readonly goalTools?: Layer.Layer<GoalTools>;
  readonly extensions?: ReadonlyArray<OrderedExtension>;
}

const noSubagents = (operation: SubagentsUnavailable["operation"]) =>
  Effect.fail(
    new SubagentsUnavailable({
      operation,
      retryable: false,
      cause: "this kit runs no subagents",
    })
  );

const unavailableOperations = SubagentOperations.of({
  spawn: () => noSubagents("spawn"),
  send: () => noSubagents("send"),
  list: () => noSubagents("list"),
  inspect: () => noSubagents("inspect"),
  stop: () => noSubagents("stop"),
  reply: () => noSubagents("reply"),
  askParent: () => noSubagents("ask_parent"),
  listModels: () => noSubagents("list_models"),
  listLocations: () => noSubagents("list_locations"),
  queue: () => noSubagents("queue"),
});

export const unavailableSubagents = Layer.succeed(
  SubagentOperations,
  unavailableOperations
);

export const listingSubagents = (
  list: Effect.Effect<ReadonlyArray<SubagentSummary>>
) =>
  Layer.succeed(
    SubagentOperations,
    SubagentOperations.of({ ...unavailableOperations, list: () => list })
  );

const noWorkflows = (operation: WorkflowsUnavailable["operation"]) =>
  Effect.fail(
    new WorkflowsUnavailable({
      operation,
      retryable: false,
      cause: "this kit proposes no workflows",
    })
  );

export const unavailableProposer = Layer.succeed(
  WorkflowProposer,
  WorkflowProposer.of({
    propose: () => noWorkflows("propose"),
    status: () => noWorkflows("status"),
  })
);

export const unregisteredSubagentTools = Layer.succeed(
  SubagentTools,
  SubagentTools.of({
    extension: defineExtension({ name: SUBAGENT_TOOLS_EXTENSION, tools: [] }),
  })
);

export const unregisteredScheduleTools = Layer.succeed(
  ScheduleTools,
  ScheduleTools.of({
    extension: defineExtension({ name: SCHEDULE_TOOLS_EXTENSION, tools: [] }),
  })
);

export const unregisteredSecretTools = Layer.succeed(
  SecretTools,
  SecretTools.of({
    extension: defineExtension({ name: SECRET_TOOLS_EXTENSION, tools: [] }),
  })
);

export const unregisteredGoalTools = Layer.succeed(
  GoalTools,
  GoalTools.of({
    extension: defineExtension({ name: GOAL_TOOLS_EXTENSION, tools: [] }),
  })
);

export const unregisteredThreadReadTools = Layer.succeed(
  ThreadReadTools,
  ThreadReadTools.of({
    extension: defineExtension({
      name: THREAD_READ_TOOLS_EXTENSION,
      tools: [],
    }),
  })
);

const acceptingRegistrar = Layer.succeed(
  HtmlRenderRegistrar,
  HtmlRenderRegistrar.of({ register: () => Effect.void })
);

export const sandboxResource = Effect.acquireRelease(
  Effect.sync(
    () => new CodemodeSandbox({ memoryLimitBytes: 64 * 1024 * 1024 })
  ),
  (sandbox) =>
    Effect.promise(async () => {
      await sandbox.close();
    })
);

export const kitLayer = (options: KitOptions, sandbox: CodemodeSandbox) => {
  const models = createModels();

  models.setProvider(options.faux.provider);

  const services = Layer.mergeAll(
    TranscriptHub.layer,
    NodeServices.layer,
    options.requester,
    options.workflow
  );
  const attachments = AttachmentStage.layerNoDeps.pipe(
    Layer.provideMerge(
      AttachmentStore.layerAt(
        options.attachmentsDirectory ??
          mkdtempSync(path.join(tmpdir(), "cairn-attachments-"))
      )
    ),
    Layer.provide(NodeServices.layer)
  );
  const htmlRender = HtmlRender.layerNoDeps.pipe(
    Layer.provide(
      Layer.mergeAll(
        HtmlBrowser.layerNoDeps.pipe(
          Layer.provide(NodeServices.layer),
          Layer.provide(
            Option.match(Option.fromUndefinedOr(options.publicAddress), {
              onNone: () => Layer.empty,
              onSome: (addressOf) => Layer.succeed(PublicAddress, addressOf),
            })
          )
        ),
        options.htmlRegistrar ?? acceptingRegistrar,
        SecureRandom.layerWebCrypto,
        NodeServices.layer,
        attachments
      )
    )
  );
  const tools = Layer.mergeAll(
    CodingTools.layerNoDeps,
    Codemode.layerWithSandbox(sandbox).pipe(
      Layer.provide(options.proposer ?? unavailableProposer)
    ),
    HtmlRenderTools.layerNoDeps.pipe(Layer.provide(htmlRender)),
    options.subagentTools ??
      SubagentTools.layerNoDeps.pipe(
        Layer.provide(options.subagents ?? unavailableSubagents)
      ),
    unregisteredScheduleTools,
    options.secretTools ?? unregisteredSecretTools,
    options.goalTools ?? unregisteredGoalTools,
    unregisteredThreadReadTools
  ).pipe(Layer.provideMerge(services));
  const gated = ApprovalGate.layerNoDeps.pipe(Layer.provideMerge(tools));
  const harness = PiHarness.layerNoDeps.pipe(
    Layer.provide(
      Layer.mergeAll(
        cairnExtensions(options.extensions),
        SlashCommands.layerNoDeps
      )
    ),
    Layer.provideMerge(attachments),
    Layer.provideMerge(gated),
    Layer.provide(
      Layer.mergeAll(
        PiStorage.layerOf(options.storage),
        options.harnessModels ?? HarnessModels.layerStatic(models),
        Layer.succeed(
          CrashGuardLimit,
          options.guardLimit ?? CrashGuardLimit.defaultValue()
        ),
        Layer.succeed(PiHarnessSettings, options.settings ?? {})
      )
    )
  );
  const transcript = TranscriptStream.layerNoDeps.pipe(
    Layer.provideMerge(PiHarness.transcriptSource)
  );

  return Layer.mergeAll(transcript, PiHarness.piHarnessPort).pipe(
    Layer.provideMerge(harness)
  );
};

export type KitServices = Layer.Success<ReturnType<typeof kitLayer>>;

export interface Session {
  readonly pi: PiHarness["Service"];
  readonly port: PiHarnessPort["Service"];
  readonly transcript: TranscriptStream["Service"];
  readonly hub: TranscriptHub["Service"];
  readonly stop: Effect.Effect<void>;
}

export const openSession = (
  options: KitOptions,
  sandbox: CodemodeSandbox
): Effect.Effect<Session> =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const services = yield* Layer.buildWithScope(
      kitLayer(options, sandbox),
      scope
    ).pipe(Effect.orDie);

    return {
      pi: Context.get(services, PiHarness),
      port: Context.get(services, PiHarnessPort),
      transcript: Context.get(services, TranscriptStream),
      hub: Context.get(services, TranscriptHub),
      stop: Scope.close(scope, Exit.void),
    };
  });

export const newFaux = () => fauxProvider();

const callIndexOf = (entry: EntryRecord): number =>
  Number(
    (entry.model ?? [])
      .flatMap((message) =>
        message.role === "toolResult" ? [message.toolCallId] : []
      )[0]
      ?.replace(/^call_/u, "") ?? "0"
  );

const resultTextOf = (entry: EntryRecord): string =>
  (entry.model ?? [])
    .flatMap((message) =>
      message.role === "toolResult"
        ? message.content.flatMap((part) =>
            part.type === "text" ? [part.text] : []
          )
        : []
    )
    .join("\n");

export const toolResultTexts = (
  entries: ReadonlyArray<EntryRecord>
): ReadonlyArray<string> => {
  const blocks: Array<Array<EntryRecord>> = [];
  let open: Array<EntryRecord> = [];

  for (const entry of entries) {
    if (entry.kind === "pi.tool-result") {
      open.push(entry);
    } else if (open.length > 0) {
      blocks.push(open);
      open = [];
    }
  }

  blocks.push(open);

  return blocks.flatMap((block) =>
    block
      .toSorted((left, right) => callIndexOf(left) - callIndexOf(right))
      .map(resultTextOf)
  );
};

export const runTurn = Effect.fnUntraced(function* (
  pi: PiHarness["Service"],
  threadId: ThreadId,
  requestId: string,
  text: string
) {
  const submitted = yield* pi.submitTurn({
    threadId,
    requestId: request(requestId),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some(text),
    attachments: [],
  });

  if (Option.isSome(submitted.submissionId)) {
    yield* pi.awaitSubmission(submitted.submissionId.value);
  }

  yield* pi.waitForIdle(threadId);

  return yield* pi.readEntries(threadId);
});

export interface Kit {
  readonly dir: string;
  readonly faux: FauxProviderHandle;
  readonly approvals: Recorder;
  readonly workflow: WorkflowFixture;
  readonly memory: MemoryStorage;
  readonly session: Ref.Ref<Session>;
  readonly current: Effect.Effect<Session>;
  readonly crashAndReopen: Effect.Effect<Session>;
}

export const startKit = Effect.fnUntraced(function* (
  overrides: Partial<Omit<KitOptions, "storage">> = {}
) {
  const dir = yield* tempDir;
  const sandbox = yield* sandboxResource;
  const faux = overrides.faux ?? newFaux();
  const approvals = yield* recorder;
  const workflow = yield* workflowFixture;
  const memory = freshStorage();
  const options = (storage: Storage): KitOptions => ({
    storage,
    faux,
    requester: approvals.layer,
    workflow: workflow.layer,
    attachmentsDirectory: path.join(dir, ".attachments"),
    ...overrides,
  });
  const process = yield* Ref.make(crashable(memory));
  const first = yield* openSession(
    options((yield* Ref.get(process)).storage),
    sandbox
  );
  const session = yield* Ref.make(first);

  yield* Effect.addFinalizer(() =>
    Effect.flatMap(Ref.get(session), (open) => open.stop)
  );

  const crashAndReopen = Effect.gen(function* () {
    (yield* Ref.get(process)).crash();
    yield* (yield* Ref.get(session)).stop;

    const next = crashable(memory);

    yield* Ref.set(process, next);

    const reopened = yield* openSession(options(next.storage), sandbox);

    yield* Ref.set(session, reopened);

    return reopened;
  });

  return {
    dir,
    faux,
    approvals,
    workflow,
    memory,
    session,
    current: Ref.get(session),
    crashAndReopen,
  } satisfies Kit;
});

export const settle = <A, E, R>(
  probe: Effect.Effect<A, E, R>,
  done: (value: A) => boolean,
  attempts = 400
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const value = yield* probe;

      if (done(value)) {
        return value;
      }

      yield* Effect.promise(async () => {
        await delay(10);
      });
    }

    return yield* probe;
  });
