import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import type { Message } from "@earendil-works/pi-ai";
import type {
  FauxProviderHandle,
  FauxResponseFactory,
} from "@earendil-works/pi-ai/providers/faux";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineSignal,
  defineTool,
  Harness,
} from "@earendil-works/pi-durable";
import type {
  ConversationId,
  ModelRef,
  TaskId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Context, Deferred, Effect, Layer, Schema } from "effect";
import { Type } from "typebox";

import {
  Approval,
  ApprovalId,
  CancelApproval,
  PiSignalFailed,
  PiSignalPort,
  RequestApproval,
  SettledSignal,
  Thread,
  ThreadId,
} from "./SpikeModel.ts";
import type { ApprovalDecision, SignalOutcome } from "./SpikeModel.ts";

export const piContext = BACKGROUND_CONTEXT;

export const RUN_SHELL = "run_shell";

export const SPIKE_MODEL: ModelRef = { provider: "faux", modelId: "scripted" };

export const ApprovalAnsweredSignal = defineSignal({
  name: "cairn.approval-answered",
  version: 1,
  schema: Type.Object({
    decision: Type.Union([
      Type.Literal("accept_once"),
      Type.Literal("accept_for_thread"),
      Type.Literal("decline"),
    ]),
  }),
});

export const CrashPoint = Schema.Literals([
  "after_request_before_park",
  "before_pi_signal",
  "after_memo_before_complete",
]);
export type CrashPoint = typeof CrashPoint.Type;

export const SpikeBoundary = Context.Reference<{
  readonly reach: (point: CrashPoint) => Promise<void>;
}>("cairn/domain-sqlite/kill-gate/SpikeBoundary", {
  defaultValue: () => ({ reach: async () => {} }),
});

export const threadIdOf = (conversationId: ConversationId) =>
  ThreadId.make(`thread-${String(conversationId)}`);

export const approvalIdOf = (taskId: TaskId) =>
  ApprovalId.make(`approval-${String(taskId)}`);

export const commandIdOf = (taskId: TaskId) => `${RUN_SHELL}-${String(taskId)}`;

export const piTaskId = (id: number) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  id as TaskId;

export const readMarkers = async (file: string) => {
  const text = await readFile(file, { encoding: "utf-8", flag: "a+" });

  return text.split("\n").filter((line) => line.length > 0);
};

const textOf = (message: Message | undefined) => {
  if (message === undefined || message.role !== "user") {
    return "";
  }

  return typeof message.content === "string"
    ? message.content
    : message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
};

export const commandScript: FauxResponseFactory = (context) =>
  context.messages.at(-1)?.role === "toolResult"
    ? fauxAssistantMessage("The command ran.")
    : fauxAssistantMessage(
        fauxToolCall(RUN_SHELL, {
          command: textOf(
            context.messages.findLast((message) => message.role === "user")
          ),
        }),
        { stopReason: "toolUse" }
      );

export interface ToolDomainBridge {
  readonly allowsTool: (
    threadId: ThreadId,
    toolName: string
  ) => Promise<boolean>;
  readonly requestApproval: (request: {
    readonly approvalId: ApprovalId;
    readonly threadId: ThreadId;
    readonly toolTaskId: number;
    readonly toolName: string;
  }) => Promise<void>;
  readonly cancelApproval: (approvalId: ApprovalId) => Promise<void>;
}

export class ToolDomain extends Context.Service<ToolDomain, ToolDomainBridge>()(
  "cairn/domain-sqlite/kill-gate/ToolDomain"
) {
  static readonly layer = Layer.effect(
    ToolDomain,
    Effect.gen(function* () {
      const approvals = yield* Approval;
      const threads = yield* Thread;
      const boundary = yield* SpikeBoundary;
      const context = yield* Effect.context();
      const run = Effect.runPromiseWith(context);

      return ToolDomain.of({
        allowsTool: async (threadId, toolName) =>
          await run(
            threads
              .get(threadId)
              .pipe(
                Effect.map((thread) =>
                  thread.permissions.allow.includes(toolName)
                )
              )
          ),
        requestApproval: async (request) => {
          await run(
            approvals.send(new RequestApproval(request), {
              commandId: `request-${request.approvalId}`,
            })
          );
          await boundary.reach("after_request_before_park");
        },
        cancelApproval: async (approvalId) => {
          await run(
            approvals.send(new CancelApproval({ approvalId }), {
              commandId: `cancel-${approvalId}`,
            })
          );
        },
      });
    })
  );
}

const RunShellParameters = Type.Object({ command: Type.String() });

export const makeRunShellTool = (
  domain: ToolDomainBridge,
  markerFile: string,
  boundary: (typeof SpikeBoundary)["Service"]
) =>
  defineTool({
    name: RUN_SHELL,
    description: "Run a shell command once a person approves it",
    parameters: RunShellParameters,
    replay: "safe",
    async execute(args, api, context) {
      const approvalId = approvalIdOf(api.taskId);
      const answer = await api.readSignal(
        ApprovalAnsweredSignal,
        approvalId,
        context
      );

      if (answer === undefined) {
        const threadId = threadIdOf(api.conversationId);
        const allowed = await domain.allowsTool(threadId, RUN_SHELL);
        const gate = await api.memo(
          "cairn.gate",
          allowed ? "allowed" : "ask",
          context
        );

        if (gate === "ask") {
          await domain.requestApproval({
            approvalId,
            threadId,
            toolTaskId: Number(api.taskId),
            toolName: RUN_SHELL,
          });

          return {
            kind: "sleep",
            signals: [ApprovalAnsweredSignal.key(approvalId)],
            checkpoint: { approvalId },
          };
        }
      } else if (answer.kind === "expired") {
        return {
          output: [{ type: "text", text: "No answer came for the approval." }],
          isError: true,
        };
      } else if (answer.value.decision === "decline") {
        return {
          output: [{ type: "text", text: "The command was declined." }],
          isError: true,
        };
      }

      const effectKey = await api.memo(
        "cairn.effect",
        commandIdOf(api.taskId),
        context
      );
      const done = await api.memo<boolean>("cairn.effect.done", context);

      if (done !== true) {
        await appendFile(markerFile, `${effectKey} ${args.command}\n`);
        await api.memo("cairn.effect.done", true, context);
        await boundary.reach("after_memo_before_complete");
      }

      return { output: [{ type: "text", text: `ran: ${args.command}` }] };
    },
    async cancel(_args, api) {
      await domain.cancelApproval(approvalIdOf(api.taskId));
    },
  });

const SCRIPTED_REPLIES = 1024;

export class SpikePiConfig extends Context.Service<
  SpikePiConfig,
  { readonly dataDir: string; readonly script?: FauxResponseFactory }
>()("cairn/domain-sqlite/kill-gate/SpikePiConfig") {}

export class HarnessSlot extends Context.Service<
  HarnessSlot,
  Deferred.Deferred<Harness>
>()("cairn/domain-sqlite/kill-gate/HarnessSlot") {
  static readonly layer = Layer.effect(HarnessSlot, Deferred.make<Harness>());
}

const isSettled = Schema.is(SettledSignal);

export const settledOrFailed =
  (toolTaskId: number) =>
  (outcome: SignalOutcome): Effect.Effect<SettledSignal, PiSignalFailed> =>
    isSettled(outcome)
      ? Effect.succeed(outcome)
      : Effect.fail(
          new PiSignalFailed({
            toolTaskId,
            message: `pi-durable answered the approval signal with ${outcome}`,
          })
        );

export const PiSignalPortLive = Layer.effect(
  PiSignalPort,
  Effect.gen(function* () {
    const slot = yield* HarnessSlot;
    const boundary = yield* SpikeBoundary;

    return PiSignalPort.of({
      signalApproval: (toolTaskId, approvalId, decision: ApprovalDecision) =>
        Deferred.await(slot).pipe(
          Effect.tap(() =>
            Effect.promise(async () => {
              await boundary.reach("before_pi_signal");
            })
          ),
          Effect.flatMap((harness) =>
            Effect.tryPromise({
              try: async () =>
                await harness.signal(
                  piTaskId(toolTaskId),
                  ApprovalAnsweredSignal,
                  approvalId,
                  { decision },
                  piContext
                ),
              catch: (cause) =>
                new PiSignalFailed({ toolTaskId, message: String(cause) }),
            })
          ),
          Effect.flatMap(settledOrFailed(toolTaskId))
        ),
    });
  })
);

export class SpikePiHarness extends Context.Service<
  SpikePiHarness,
  {
    readonly harness: Harness;
    readonly faux: FauxProviderHandle;
    readonly storageFile: string;
    readonly markerFile: string;
  }
>()("cairn/domain-sqlite/kill-gate/SpikePiHarness") {
  static readonly layer = Layer.effect(
    SpikePiHarness,
    Effect.gen(function* () {
      const { dataDir, script } = yield* SpikePiConfig;
      const domain = yield* ToolDomain;
      const slot = yield* HarnessSlot;
      const boundary = yield* SpikeBoundary;
      const storageFile = path.join(dataDir, "brain.sqlite");
      const markerFile = path.join(dataDir, "effects.log");

      const faux = fauxProvider({
        provider: SPIKE_MODEL.provider,
        models: [{ id: SPIKE_MODEL.modelId }],
      });

      if (script !== undefined) {
        faux.setResponses(
          Array.from({ length: SCRIPTED_REPLIES }, () => script)
        );
      }

      const models = createModels();

      models.setProvider(faux.provider);

      const registry = createRegistry();

      registry.install(
        defineExtension({
          name: "cairn-kill-gate",
          tools: [makeRunShellTool(domain, markerFile, boundary)],
        })
      );

      const harness = yield* Effect.acquireRelease(
        Effect.promise(
          async () =>
            await Harness.open(
              await openNodeSqliteStorage(storageFile),
              { models, registry },
              piContext
            )
        ),
        (open) =>
          Effect.promise(async () => {
            await open.close(piContext);
          })
      );

      yield* Deferred.succeed(slot, harness);

      harness.resume();

      return SpikePiHarness.of({ harness, faux, storageFile, markerFile });
    })
  );
}
