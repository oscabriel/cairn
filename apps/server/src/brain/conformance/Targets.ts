import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ThreadId } from "@cairn/protocol/Ids";
import type { Context as AiContext, Message } from "@earendil-works/pi-ai";
import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { ProviderDoc } from "@earendil-works/pi-durable";
import {
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Schema,
  Scope,
} from "effect";

import { ServerConfig } from "../../Config.ts";
import { Database } from "../../db/Database.ts";
import { migrations } from "../../db/Migrations.ts";
import { Subagents } from "../../subagents/Subagents.ts";
import { DEFAULT_TOOL_OPTIONS } from "../../subagents/SubagentTools.ts";
import type { SubagentToolOptions } from "../../subagents/SubagentTools.ts";
import { ChildWorkspaces } from "../../workspaces/ChildWorkspaces.ts";
import { Brain } from "../Brain.ts";
import type { BrainSession } from "../Brain.ts";
import { BrainConfig } from "../BrainConfig.ts";
import { brainExtensions } from "../BrainTestKit.ts";
import { BRIEF_TTL_MILLIS, BriefTtl } from "../BriefTtl.ts";
import { ThreadMeta } from "../CairnDocs.ts";
import { messageText } from "../CommitFeed.ts";
import { durable } from "../Durable.ts";
import { FauxModels } from "../FauxModels.ts";
import { HarnessSeam } from "../HarnessSeam.ts";
import { PiDurableHarness } from "../PiDurableHarness.ts";
import {
  ScriptedBoot,
  ScriptedHarness,
  ScriptedModel,
  ScriptedStore,
} from "../ScriptedHarness.ts";
import { SubagentFaults } from "../SubagentFaults.ts";
import type { SubagentFaultSet } from "../SubagentFaults.ts";
import {
  conformanceTools,
  scriptedConformanceTools,
} from "./ConformanceTools.ts";
import type { ResponseScript, SeenRequest } from "./ResponseScript.ts";

export interface ConformanceTarget {
  readonly seam: Effect.Effect<HarnessSeam["Service"]>;
  readonly resume: Effect.Effect<void>;
  readonly restart: Effect.Effect<void>;
}

interface Instance {
  readonly seam: HarnessSeam["Service"];
  readonly resume: Effect.Effect<void>;
}

export type MakeTarget = (
  script: ResponseScript,
  faults: SubagentFaultSet
) => Effect.Effect<ConformanceTarget, never, Scope.Scope>;

const FAUX_STEPS = 64;

const CONVERSATION_SCAN = 256;

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const threadOfSession = (
  session: BrainSession,
  known: Map<string, ThreadId>,
  sessionId: string
) =>
  Effect.gen(function* () {
    const cached = known.get(sessionId);

    if (cached !== undefined) {
      return Option.some(cached);
    }

    const { harness } = session;

    const page = yield* durable(
      "scan-conversations",
      async (context) =>
        await harness.commit(
          async (tx) => await tx.scanConversations({}, CONVERSATION_SCAN),
          context
        )
    );

    for (const conversation of page.items) {
      const [provider, meta] = yield* durable(
        "thread-of-session",
        async (context) =>
          await Promise.all([
            harness.snapshot(ProviderDoc, conversation.id, context),
            harness.snapshot(ThreadMeta, conversation.id, context),
          ])
      );

      const thread = decodeThreadId(meta?.threadId);

      if (provider !== undefined && Option.isSome(thread)) {
        known.set(provider.sessionId, thread.value);
      }
    }

    return Option.fromUndefinedOr(known.get(sessionId));
  }).pipe(Effect.orElseSucceed(() => Option.none<ThreadId>()));

const firstInputOf = (messages: ReadonlyArray<Message>) => {
  const first = messages.find((message) => message.role === "user");

  return first === undefined ? "" : messageText(first);
};

const seenOf = (request: AiContext): SeenRequest => ({
  tools: [
    ...new Set([
      ...getCurrentTools(request.messages).map((tool) => tool.name),
      ...(request.tools ?? []).map((tool) => tool.name),
    ]),
  ],
  firstInput: firstInputOf(request.messages),
});

const restartable = Effect.fnUntraced(function* (
  open: Effect.Effect<Instance, never, Scope.Scope>
) {
  const outer = yield* Effect.scope;

  const openOne = Effect.gen(function* () {
    const scope = yield* Scope.fork(outer);
    const instance = yield* open.pipe(Scope.provide(scope));

    return { scope, instance };
  });

  const current = yield* Ref.make(yield* openOne);

  return {
    seam: Effect.map(Ref.get(current), ({ instance }) => instance.seam),
    resume: Effect.flatMap(Ref.get(current), ({ instance }) => instance.resume),
    restart: Effect.gen(function* () {
      const { scope } = yield* Ref.get(current);

      yield* Scope.close(scope, Exit.void);
      yield* Ref.set(current, yield* openOne);
    }),
  } satisfies ConformanceTarget;
});

export const childWorkspacesAt = (dataDir: string) =>
  ChildWorkspaces.layer.pipe(
    Layer.provide(Database.layerTest(migrations)),
    Layer.provide(ServerConfig.layerWith({ dataDir })),
    Layer.orDie
  );

export const piDurableLayer = (
  dataDir: string,
  faults: SubagentFaultSet,
  tuning: SubagentToolOptions = DEFAULT_TOOL_OPTIONS
) =>
  PiDurableHarness.layer.pipe(
    Layer.provide(
      brainExtensions({
        extra: [conformanceTools],
        subagents: Subagents.layerWith(faults, tuning),
      })
    ),
    Layer.provideMerge(
      FauxModels.layer({
        tokensPerSecond: 2000,
        tokensPerDelta: 64,
        settings: {
          retry: { enabled: false },
          compaction: { keepRecentTokens: 1 },
        },
      })
    ),
    Layer.provideMerge(childWorkspacesAt(dataDir)),
    Layer.provide(BrainConfig.layerFrom(dataDir))
  );

export const piDurableTargetWith =
  (tuning: SubagentToolOptions): MakeTarget =>
  (script, faults) =>
    Effect.gen(function* () {
      const dataDir = mkdtempSync(path.join(tmpdir(), "cairn-conformance-"));
      const layer = piDurableLayer(dataDir, faults, tuning);

      return yield* restartable(
        Effect.gen(function* () {
          const context = yield* Layer.build(layer);
          const { faux } = Context.get(context, FauxModels);
          const brain = Context.get(context, Brain);
          const run = Effect.runPromiseWith(yield* Effect.context());
          const known = new Map<string, ThreadId>();

          const askingThread = (sessionId: string | undefined) =>
            Effect.gen(function* () {
              const session = yield* Effect.option(brain.session);

              if (sessionId === undefined || Option.isNone(session)) {
                return Option.none<ThreadId>();
              }

              return yield* threadOfSession(session.value, known, sessionId);
            });

          faux.setResponses(
            Array.from(
              { length: FAUX_STEPS },
              () => async (request, options) =>
                await run(
                  Effect.gen(function* () {
                    const thread = yield* askingThread(options?.sessionId);

                    return yield* script.next(
                      Option.fromUndefinedOr(options?.signal),
                      thread,
                      seenOf(request)
                    );
                  })
                )
            )
          );

          return {
            seam: Context.get(context, HarnessSeam),
            resume: brain.resume.pipe(Effect.orDie),
          };
        }).pipe(Effect.orDie)
      );
    });

export const piDurableTarget: MakeTarget =
  piDurableTargetWith(DEFAULT_TOOL_OPTIONS);

export const scriptedTargetWith =
  (briefTtlMillis: number = BRIEF_TTL_MILLIS): MakeTarget =>
  (script, faults) =>
    Effect.gen(function* () {
      const store = yield* Layer.build(ScriptedStore.layer);

      const model = Layer.succeed(
        ScriptedModel,
        ScriptedModel.of({
          answer: (request) =>
            script.next(Option.none(), Option.some(request.threadId), {
              tools: request.tools,
              firstInput: firstInputOf(request.messages),
            }),
        })
      );

      const layer = ScriptedHarness.layerNoDeps.pipe(
        Layer.provide(Layer.succeedContext(store)),
        Layer.provide(model),
        Layer.provide(scriptedConformanceTools),
        Layer.provide(Layer.succeed(SubagentFaults, faults)),
        Layer.provide(Layer.succeed(BriefTtl, briefTtlMillis))
      );

      return yield* restartable(
        Effect.map(Layer.build(layer), (context) => ({
          seam: Context.get(context, HarnessSeam),
          resume: Context.get(context, ScriptedBoot).resume,
        }))
      );
    });

export const scriptedTarget: MakeTarget = scriptedTargetWith();
