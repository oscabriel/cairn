import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ConnectedProvider } from "@cairn/domain/aggregates/ProviderAccount";
import {
  AccountId,
  ApprovalId,
  AttachmentId,
  BrainId,
  RunId,
} from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import { PROPOSE_PLAN_TOOL } from "@cairn/domain/PlanTools";
import {
  HarnessFailed,
  HarnessNote,
  NO_RUN_OUTCOME,
} from "@cairn/domain/Ports";
import type { ConversationSpec } from "@cairn/domain/Ports";
import {
  DELEGATED_TOOLS,
  DELEGATING_TOOLS,
  GOAL_TOOLS,
  ReportDetails,
  SCHEDULE_TOOLS,
  SUBAGENT_TOOLS,
  WORKFLOW_TOOLS,
} from "@cairn/domain/SubagentTools";
import {
  AttachmentRef,
  DEFAULT_PERMISSIONS,
  ModelSpec,
  NOTHING_PREPARED,
  SETTLEMENT_INLINE_LIMIT,
  Title,
} from "@cairn/domain/Types";
import type { ThreadRole } from "@cairn/domain/Types";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  getCurrentSystemMessage,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import type {
  Context as AiContext,
  FauxProviderHandle,
  FauxResponseFactory,
} from "@earendil-works/pi-ai";
import {
  AgentDoc,
  defineExtension,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import type { EntryRecord, ToolRegistration } from "@earendil-works/pi-durable";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  Ref,
  Result,
  Schema,
  Stream,
} from "effect";

import { AttachmentStage } from "../src/attachments/AttachmentStage.ts";
import { AttachmentStore } from "../src/attachments/AttachmentStore.ts";
import { AgentDir, contextExtension } from "../src/context/ContextSections.ts";
import { ROLE_SECTION } from "../src/context/RolePrompt.ts";
import { SlashCommands } from "../src/context/SlashCommands.ts";
import { durable } from "../src/pi/Durable.ts";
import { HarnessExtensions } from "../src/pi/ExtensionOrder.ts";
import { HarnessModels } from "../src/pi/HarnessModels.ts";
import {
  freshLiveCursor,
  liveDeltasOf,
  noteText,
  PiHarness,
  PiHarnessSettings,
  runIdOfTask,
  WAKES_PAUSED_TEXT,
} from "../src/pi/PiHarness.ts";
import type { LiveCursor, RetryBasis } from "../src/pi/PiHarness.ts";
import { PiStorage } from "../src/pi/PiStorage.ts";
import { ThreadDoc } from "../src/pi/ThreadDoc.ts";
import { ProviderAccounts } from "../src/providers/ProviderAccounts.ts";
import { ProviderPlaceHook } from "../src/providers/ProviderPlace.ts";
import type { ProviderPlace } from "../src/providers/ProviderPlace.ts";
import {
  ExtraProviders,
  ProviderRegistry,
} from "../src/providers/ProviderRegistry.ts";
import { BASH, WRITE_FILE } from "../src/tools/CodingTools.ts";
import { PROJECT_WORK_TOOLS } from "../src/tools/RoleGate.ts";
import { toJsonValue, toolParameters } from "../src/tools/SchemaParams.ts";
import { projectEntry } from "../src/transcript/TranscriptProjection.ts";
import { CredentialVault } from "../src/vault/CredentialVault.ts";
import { PNG_1X1 } from "./AttachmentsKit.ts";
import {
  homeAt,
  newFaux,
  permissionsOf,
  request,
  runTurn,
  specOf,
  startKit,
  tempDir,
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
  unregisteredSubagentTools,
} from "./PiTestKit.ts";

const RESTING_RETRY: RetryBasis = { maxAttempts: 4, nowMs: 0 };

const attached = (
  id: string,
  name: string,
  mimeType: string,
  kind: AttachmentRef["kind"]
): AttachmentRef => ({
  id: AttachmentId.make(id),
  name,
  mimeType,
  sizeBytes: 64,
  kind,
  sha256: "0".repeat(64),
});

const encodeRef = Schema.encodeSync(AttachmentRef);

const visibleKinds = (entries: ReadonlyArray<EntryRecord>) =>
  entries.map((entry) => entry.kind).filter((kind) => kind !== "pi.system");

const goAccount: ConnectedProvider = {
  _tag: "Connected",
  provider: "opencode-go",
  label: "opencode-go account",
  authKind: "api",
  source: "vault",
  keyPrefix: Option.none(),
  baseUrl: Option.none(),
  health: "ok",
  availableModels: [],
  enabledModels: [],
  usageReading: "unsupported",
  planWindows: [],
  connectedAt: DateTime.makeUnsafe(0),
  probedAt: Option.none(),
};

const ReportArgs = Schema.Struct({
  summary: Schema.String,
  status: Schema.Literals(["done", "partial", "blocked"]),
  artifacts: Schema.Array(Schema.String),
});

const decodeReportArgs = Schema.decodeUnknownResult(ReportArgs);

const encodeReport = toJsonValue(ReportDetails);

const standInTool = (name: string): ToolRegistration => ({
  name,
  description: `Stands in for ${name}.`,
  parameters: toolParameters(Schema.Struct({})),
  execute: async () => {
    await Promise.resolve();

    return { output: [{ type: "text", text: `${name} ran.` }] };
  },
});

const reportTool: ToolRegistration = {
  name: "report",
  description: "Stands in for report.",
  parameters: toolParameters(ReportArgs),
  execute: async (args) => {
    await Promise.resolve();

    const decoded = decodeReportArgs(args);

    return Result.isSuccess(decoded)
      ? {
          output: [{ type: "text", text: "Report recorded." }],
          details: encodeReport(decoded.success),
        }
      : {
          output: [{ type: "text", text: "Report refused." }],
          isError: true,
        };
  },
};

const subagentToolsStandIn = defineExtension({
  name: "test.subagent-tools",
  tools: [
    ...SUBAGENT_TOOLS.filter((name) => name !== "report").map(standInTool),
    reportTool,
    standInTool("plain_tool"),
  ],
});

const openRoleKit = Effect.fnUntraced(function* (faux: FauxProviderHandle) {
  const dir = yield* tempDir;
  const models = createModels();

  models.setProvider(faux.provider);

  const extensions = Layer.effect(
    HarnessExtensions,
    Effect.map(contextExtension, (context) =>
      HarnessExtensions.of({
        extensions: [
          { key: "codingTools", extension: subagentToolsStandIn },
          { key: "context", extension: context },
        ],
      })
    )
  );
  const attachments = AttachmentStage.layerNoDeps.pipe(
    Layer.provide(AttachmentStore.layerAt(path.join(dir, ".attachments")))
  );
  const harness = PiHarness.layerNoDeps.pipe(
    Layer.provide(
      Layer.mergeAll(
        extensions,
        SlashCommands.layerNoDeps,
        attachments,
        PiStorage.layerOf(new MemoryStorage()),
        HarnessModels.layerStatic(models),
        Layer.succeed(PiHarnessSettings, {})
      )
    ),
    Layer.provide(NodeServices.layer)
  );
  const services = yield* Layer.build(harness);

  return { dir, pi: Context.get(services, PiHarness) };
});

const roleSpec = (
  threadId: ReturnType<typeof thread>,
  dir: string,
  role: ThreadRole
): ConversationSpec => ({ ...specOf(threadId, dir), role });

const offeredTools = (pi: PiHarness["Service"], threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* pi.conversationOf(threadId);
    const agent = yield* durable("agent", async (context) => {
      const handle = await pi.harness.conversation(conversationId, context);

      return handle === undefined ? undefined : await handle.agent(context);
    });

    return (agent?.tools ?? []).map((tool) => tool.name);
  });

const storedModelTools = (pi: PiHarness["Service"], threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* pi.conversationOf(threadId);
    const agent = yield* durable(
      "agent-doc",
      async (context) =>
        await pi.harness.snapshot(AgentDoc, conversationId, context)
    );

    return agent?.modelTools;
  });

const storedThread = (pi: PiHarness["Service"], threadId: ThreadId) =>
  Effect.gen(function* () {
    const conversationId = yield* pi.conversationOf(threadId);

    return yield* durable(
      "thread-doc",
      async (context) =>
        await pi.harness.snapshot(ThreadDoc, conversationId, context)
    );
  });

const subagentToolsOffered = (offered: ReadonlyArray<string>) =>
  offered.filter((name) => SUBAGENT_TOOLS.includes(name)).toSorted();

const sorted = (names: ReadonlyArray<string>) => [...names].toSorted();

const SCRATCH_TOOLS = DELEGATING_TOOLS.filter(
  (name) => !SCHEDULE_TOOLS.includes(name) && !GOAL_TOOLS.includes(name)
);

const lastRunOf = (entries: ReadonlyArray<EntryRecord>): RunId => {
  const last = entries.findLast(
    (entry) => entry.kind === "pi.assistant" && entry.byTaskId !== undefined
  );

  return runIdOfTask(Number(last?.byTaskId ?? -1));
};

const roleSectionOf = (context: AiContext): Option.Option<string> =>
  Option.flatMap(
    Option.fromUndefinedOr(getCurrentSystemMessage(context.messages)),
    (system) => Option.fromNullishOr(system.sections?.[ROLE_SECTION])
  );

const lastUserOf = (context: AiContext) =>
  JSON.stringify(
    context.messages.findLast((message) => message.role === "user")?.content
  );

const toolNamesOf = (context: AiContext): ReadonlyArray<string> =>
  getCurrentTools(context.messages).map((tool) => tool.name);

const decodeNote = Schema.decodeUnknownSync(HarnessNote);

const settlementOf = (fields: Record<string, unknown>) =>
  decodeNote({
    _tag: "Settlement",
    childThreadId: "thr_kid",
    runId: "run-7",
    outcome: "completed",
    errorClass: null,
    check: null,
    ...fields,
  });

const onMac = {
  workspace: { _tag: "HandFolder", hand: "mac", folder: "/Users/me/work" },
};

const stoppedWith = (parentStop: Record<string, unknown> | null) =>
  noteText(settlementOf({ outcome: "stopped", parentStop }));

const fullSettlement = settlementOf({
  outcome: "failed",
  errorClass: "provider_error",
  check: { status: "not_met", detail: "exit code 1" },
  title: "Map the parser",
  workspace: {
    _tag: "GitWorktree",
    baseRef: "main",
    branch: "cairn/map-parser",
    path: "/work/trees/map-parser",
  },
  summary: {
    text: "Found the parser in src/parse.ts.",
    from: "report",
    status: "partial",
    truncated: true,
  },
  errorDetail: "the provider fell over",
  wakesPaused: true,
});

describe(PiHarness, () => {
  it.effect("runs a multi-turn conversation on the faux provider", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_multi");

      yield* pi.createConversation(specOf(threadId, kit.dir));
      kit.faux.setResponses([textTurn("first answer"), textTurn("second")]);

      yield* runTurn(pi, threadId, "req_1", "hello");
      const entries = yield* runTurn(pi, threadId, "req_2", "again");

      assert.deepStrictEqual(visibleKinds(entries), [
        "cairn.user",
        "pi.assistant",
        "cairn.user",
        "pi.assistant",
      ]);
      assert.deepStrictEqual(entries[0]?.data, {
        from: "user",
        requestId: "req_1",
      });
      assert.strictEqual(kit.faux.state.callCount, 2);
    }).pipe(Effect.scoped)
  );

  it.effect("keeps one turn for a repeated request id", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_dedupe");

      yield* pi.createConversation(specOf(threadId, kit.dir));
      kit.faux.setResponses([textTurn("once"), textTurn("twice")]);

      yield* runTurn(pi, threadId, "req_same", "hello");
      const entries = yield* runTurn(pi, threadId, "req_same", "hello");

      assert.deepStrictEqual(visibleKinds(entries), [
        "cairn.user",
        "pi.assistant",
      ]);
      assert.strictEqual(kit.faux.state.callCount, 1);
    }).pipe(Effect.scoped)
  );

  it.effect("opens a thread once and rebinds its permissions", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_open");
      const first = yield* pi.createConversation(specOf(threadId, kit.dir));
      const second = yield* pi.createConversation(
        specOf(threadId, kit.dir, { mode: "approval-required", allow: [] })
      );

      assert.strictEqual(first, second);
      assert.strictEqual(yield* pi.conversationOf(threadId), first);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "asks the model and thinking level a thread names, changes to and falls back on",
    () =>
      Effect.gen(function* () {
        const faux = fauxProvider({
          models: [
            { id: "faux-1", reasoning: true },
            { id: "faux-2", reasoning: true },
          ],
        });
        const kit = yield* startKit({ faux });
        const { pi } = yield* kit.current;
        const parent = thread("thr_model_parent");
        const child = thread("thr_model_child");
        const lineage = Option.some({
          parentThreadId: parent,
          rootThreadId: parent,
          relation: "subagent" as const,
        });
        const asked: Array<ReadonlyArray<string | undefined>> = [];
        const answer: FauxResponseFactory = (
          _context,
          options,
          _state,
          model
        ) => {
          asked.push([model.id, options?.reasoning]);

          return textTurn("done");
        };

        yield* pi.createConversation({
          ...specOf(parent, kit.dir),
          model: Option.some(ModelSpec.make("faux/faux-1:high")),
        });
        yield* pi.createConversation({
          ...specOf(child, kit.dir),
          lineage,
          model: Option.none(),
        });
        faux.setResponses([answer, answer, answer, answer]);
        yield* runTurn(pi, child, "req_1", "inherit");
        yield* pi.setModel({
          threadId: child,
          lineage,
          model: Option.some(ModelSpec.make("faux/faux-2:low")),
        });
        yield* runTurn(pi, child, "req_2", "named");
        yield* pi.setModel({
          threadId: child,
          lineage,
          model: Option.some(ModelSpec.make("faux/faux-2")),
        });
        yield* runTurn(pi, child, "req_3", "no level");
        yield* pi.setModel({ threadId: child, lineage, model: Option.none() });
        yield* runTurn(pi, child, "req_4", "cleared");
        yield* pi.setModel({
          threadId: child,
          lineage,
          model: Option.some(ModelSpec.make("faux/faux-gone:low")),
        });

        const conversationId = yield* pi.conversationOf(child);
        const stated = yield* durable("agent", async (context) => {
          const handle = await pi.harness.conversation(conversationId, context);

          return await handle?.agent(context);
        });

        assert.deepStrictEqual(asked, [
          ["faux-1", "high"],
          ["faux-2", "low"],
          ["faux-2", undefined],
          ["faux-1", "high"],
        ]);
        assert.deepStrictEqual(
          [stated?.model, stated?.thinkingLevel],
          [{ provider: "faux", modelId: "faux-gone" }, "low"]
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses to open a thread with no model of its own or its parent's",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_no_model");

        const refused = yield* Effect.flip(
          pi.createConversation({
            ...specOf(threadId, kit.dir),
            model: Option.none(),
          })
        );
        const opened = yield* Effect.flip(pi.conversationOf(threadId));

        assert.deepStrictEqual(
          [refused._tag, opened._tag],
          ["NoModelConfigured", "ThreadNotOpen"]
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "refuses a message or a steer to a conversation with no model, before anything is admitted",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_lost_model");

        yield* pi.createConversation(specOf(threadId, kit.dir));
        const conversationId = yield* pi.conversationOf(threadId);
        yield* durable("clear-model", async (context) => {
          const handle = await pi.harness.conversation(conversationId, context);

          await handle?.configure(
            { model: null, thinkingLevel: null },
            context
          );
        });

        const sent = yield* Effect.flip(
          pi.submitTurn({
            threadId,
            requestId: request("req_lost"),
            kind: "follow_up",
            inputKind: "user",
            text: Option.some("hello"),
            attachments: [],
          })
        );
        const steered = yield* Effect.flip(
          pi.steer({
            threadId,
            requestId: request("req_steer"),
            text: "now",
            attachments: [],
          })
        );
        const inspection = yield* pi.inspect;

        assert.deepStrictEqual(
          {
            sent: sent._tag,
            steered: steered._tag,
            entries: visibleKinds(yield* pi.readEntries(threadId)),
            submissions: inspection.submissions.length,
            asked: kit.faux.state.callCount,
          },
          {
            sent: "NoModelConfigured",
            steered: "NoModelConfigured",
            entries: [],
            submissions: 0,
            asked: 0,
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "steers a working run with a brain input, and leaves an idle conversation alone",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_brain_steer");
        const started = Promise.withResolvers<undefined>();
        const release = Promise.withResolvers<undefined>();
        const seen: Array<string> = [];

        yield* pi.createConversation(specOf(threadId, kit.dir));

        const idle = yield* pi.steerAsBrain({
          threadId,
          requestId: request("req_steer_idle"),
          text: "Nothing is running.",
        });
        const idleSubmissions = (yield* pi.inspect).submissions.length;

        kit.faux.setResponses([
          async () => {
            started.resolve(undefined);
            await release.promise;

            return textTurn("first");
          },
          (context) => {
            seen.push(lastUserOf(context));

            return textTurn("second");
          },
        ]);

        const submitted = yield* pi.submitTurn({
          threadId,
          requestId: request("req_steer_go"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("go"),
          attachments: [],
        });

        yield* Effect.promise(async () => {
          await started.promise;
        });

        const steered = yield* pi.steerAsBrain({
          threadId,
          requestId: request("req_steer_busy"),
          text: "Use the other file.",
        });

        release.resolve(undefined);

        if (Option.isSome(submitted.submissionId)) {
          yield* pi.awaitSubmission(submitted.submissionId.value);
        }

        if (Option.isSome(steered)) {
          yield* pi.awaitSubmission(steered.value);
        }

        yield* pi.waitForIdle(threadId);

        const turns = (yield* pi.readEntries(threadId)).filter(
          (entry) => entry.kind === "pi.user" || entry.kind === "cairn.user"
        );

        assert.deepStrictEqual(
          {
            idle: Option.isNone(idle),
            idleSubmissions,
            steered: Option.isSome(steered),
            turns: turns.map((entry) => [entry.kind, entry.data]),
            seen,
          },
          {
            idle: true,
            idleSubmissions: 0,
            steered: true,
            turns: [
              ["cairn.user", { from: "user", requestId: "req_steer_go" }],
              ["pi.user", undefined],
            ],
            seen: [JSON.stringify("Use the other file.")],
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect("compacts a conversation into a summary entry", () =>
    Effect.gen(function* () {
      const kit = yield* startKit({
        settings: { compaction: { keepRecentTokens: 1 } },
      });
      const { pi } = yield* kit.current;
      const threadId = thread("thr_compact");

      yield* pi.createConversation(specOf(threadId, kit.dir));
      kit.faux.setResponses([
        textTurn("first"),
        textTurn("second"),
        textTurn("The user said hello twice."),
      ]);
      yield* runTurn(pi, threadId, "req_1", "hello");
      yield* runTurn(pi, threadId, "req_2", "hello again");

      const settled = yield* pi.compact(threadId, Option.none());
      const entries = yield* pi.readEntries(threadId);

      console.log(
        JSON.stringify(settled.state),
        entries.map((e) => e.kind)
      );

      assert.strictEqual(settled.state.status, "terminal");
      assert.isTrue(entries.some((entry) => entry.kind === "pi.compaction"));
    }).pipe(Effect.scoped)
  );

  it.effect("forks a conversation into a new thread at an entry", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const parent = thread("thr_parent");
      const child = thread("thr_child");

      yield* pi.createConversation(specOf(parent, kit.dir));
      kit.faux.setResponses([textTurn("one"), textTurn("two")]);
      const firstTurn = yield* runTurn(pi, parent, "req_1", "first");
      yield* runTurn(pi, parent, "req_2", "second");

      const at = firstTurn.at(-1);

      assert.isDefined(at);

      if (at === undefined) {
        return;
      }

      const forked = yield* pi.fork(parent, at.id, specOf(child, kit.dir));
      const parentEntries = yield* pi.readEntries(parent);
      const childEntries = yield* pi.readEntries(child);

      assert.notStrictEqual(forked, yield* pi.conversationOf(parent));
      assert.strictEqual(yield* pi.conversationOf(child), forked);
      assert.deepStrictEqual(visibleKinds(childEntries), [
        "cairn.user",
        "pi.assistant",
      ]);
      assert.strictEqual(visibleKinds(parentEntries).length, 4);
    }).pipe(Effect.scoped)
  );

  it.effect("gives the model the instruction files pi reads", () =>
    Effect.gen(function* () {
      const faux = newFaux();
      const agentDir = mkdtempSync(path.join(tmpdir(), "cairn-agent-dir-"));
      const sent: Array<string> = [];
      const threadId = thread("thr_context");
      const projectThread = thread("thr_context_project");
      const record = (context: AiContext) => {
        sent.push(JSON.stringify(context.messages));

        return textTurn("done");
      };

      yield* homeAt(agentDir);
      writeFileSync(path.join(agentDir, "APPEND_SYSTEM.md"), "Answer briefly.");
      writeFileSync(path.join(agentDir, "SYSTEM.md"), "You tend a garden.");
      mkdirSync(path.join(agentDir, "skills", "prune-roses"), {
        recursive: true,
      });
      writeFileSync(
        path.join(agentDir, "skills", "prune-roses", "SKILL.md"),
        "---\nname: prune-roses\ndescription: Prunes the roses.\n---\n\nCut above a bud.\n"
      );

      const nested = yield* Effect.gen(function* () {
        const kit = yield* startKit({ faux });
        const { pi } = yield* kit.current;
        const beds = path.join(kit.dir, "beds");

        mkdirSync(beds);
        writeFileSync(path.join(kit.dir, "AGENTS.md"), "Water the beds daily.");
        yield* pi.createConversation(
          specOf(threadId, beds, DEFAULT_PERMISSIONS, "scratch")
        );
        yield* pi.createConversation(specOf(projectThread, beds));
        faux.setResponses([record, record]);
        yield* runTurn(pi, threadId, "req_1", "hello");
        yield* runTurn(pi, projectThread, "req_2", "hello");

        return beds;
      }).pipe(Effect.provideService(AgentDir, Option.some(agentDir)));

      const [prompt = "", projectPrompt = ""] = sent;

      const order = [
        "You tend a garden.",
        "<addendum>",
        "Answer briefly.",
        "<project_context>",
        "Water the beds daily.",
        "<skills>",
        "<name>prune-roses</name>",
        JSON.stringify(`<cwd>\n${nested}\n</cwd>`).slice(1, -1),
      ].map((part) => prompt.indexOf(part));

      assert.notInclude(order, -1);
      assert.deepStrictEqual(
        order,
        order.toSorted((left, right) => left - right)
      );
      assert.deepStrictEqual(
        {
          projectContext: projectPrompt.includes("Water the beds daily."),
          skills: projectPrompt.includes("<name>prune-roses</name>"),
        },
        { projectContext: true, skills: false }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("expands a typed skill command before the model sees it", () =>
    Effect.gen(function* () {
      const faux = newFaux();
      const agentDir = mkdtempSync(path.join(tmpdir(), "cairn-agent-dir-"));
      const skillDir = path.join(agentDir, "skills", "prune-roses");
      const sent: Array<string> = [];
      const threadId = thread("thr_slash");

      yield* homeAt(agentDir);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        path.join(skillDir, "SKILL.md"),
        "---\nname: prune-roses\ndescription: Prunes the roses.\n---\n\nCut above a bud.\n"
      );

      const entries = yield* Effect.gen(function* () {
        const kit = yield* startKit({ faux });
        const { pi } = yield* kit.current;

        yield* pi.createConversation(specOf(threadId, kit.dir));
        faux.setResponses([
          (context) => {
            sent.push(
              context.messages
                .filter((message) => message.role === "user")
                .map((message) => JSON.stringify(message.content))
                .join("\n")
            );

            return textTurn("done");
          },
          textTurn("again"),
          (context) => {
            sent.push(
              JSON.stringify(
                context.messages.findLast((message) => message.role === "user")
                  ?.content
              )
            );

            return textTurn("mentioned");
          },
        ]);
        yield* runTurn(
          pi,
          threadId,
          "req_1",
          "/skill:prune-roses the old ones"
        );
        yield* runTurn(pi, threadId, "req_2", "/not-a-command stays");
        yield* runTurn(
          pi,
          threadId,
          "req_3",
          "use $prune-roses then keep $PATH"
        );

        return yield* pi.readEntries(threadId);
      }).pipe(Effect.provideService(AgentDir, Option.some(agentDir)));

      const [typed = "", mentioned = ""] = sent;

      assert.deepStrictEqual(
        entries
          .filter((entry) => entry.kind === "cairn.user")
          .map((entry) => entry.data),
        [
          {
            from: "user",
            requestId: "req_1",
            typed: "/skill:prune-roses the old ones",
          },
          { from: "user", requestId: "req_2" },
          {
            from: "user",
            requestId: "req_3",
            typed: "use $prune-roses then keep $PATH",
          },
        ]
      );

      assert.include(mentioned, "Cut above a bud.");
      assert.include(mentioned, "use $prune-roses then keep $PATH");

      assert.include(typed, "Cut above a bud.");
      assert.include(typed, "References are relative to");
      assert.include(typed, "the old ones");
      assert.notInclude(typed, "/skill:prune-roses");
    }).pipe(Effect.scoped)
  );

  it.effect("tells the provider a thread's folder before each request", () =>
    Effect.gen(function* () {
      const faux = newFaux();
      const told = yield* Ref.make<
        ReadonlyArray<readonly [ProviderPlace, number]>
      >([]);
      const threadId = thread("thr_place");

      const dir = yield* Effect.gen(function* () {
        const kit = yield* startKit({ faux });
        const { pi } = yield* kit.current;

        yield* pi.createConversation(specOf(threadId, kit.dir));
        faux.setResponses([textTurn("one"), textTurn("two")]);
        yield* runTurn(pi, threadId, "req_1", "first");
        yield* runTurn(pi, threadId, "req_2", "second");

        return kit.dir;
      }).pipe(
        Effect.provideService(ProviderPlaceHook, (place) =>
          Ref.update(told, (all) => [
            ...all,
            [place, faux.state.callCount] as const,
          ])
        )
      );

      const places = yield* Ref.get(told);
      const sessionId = places[0]?.[0].sessionId ?? "";

      assert.isAbove(sessionId.length, 0);
      assert.deepStrictEqual(places, [
        [{ sessionId, cwd: dir, threadId: Option.some(threadId) }, 0],
        [{ sessionId, cwd: dir, threadId: Option.some(threadId) }, 1],
      ]);
    }).pipe(Effect.scoped)
  );

  it.effect("runs a fork's tools in the fork's own workspace", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const parent = thread("thr_fork_parent");
      const child = thread("thr_fork_child");
      const worktree = mkdtempSync(path.join(tmpdir(), "cairn-fork-"));
      const full = permissionsOf("full-access");

      yield* pi.createConversation(specOf(parent, kit.dir, full, "scratch"));
      kit.faux.setResponses([textTurn("one")]);

      const firstTurn = yield* runTurn(pi, parent, "req_1", "first");
      const at = firstTurn.at(-1);

      assert.isDefined(at);

      if (at === undefined) {
        return;
      }

      yield* pi.fork(parent, at.id, specOf(child, worktree, full, "scratch"));
      kit.faux.setResponses([
        toolTurn([[WRITE_FILE, { path: "fork.txt", content: "forked\n" }]]),
        toolTurn([[BASH, { command: "pwd; cat fork.txt" }]]),
        textTurn("done"),
      ]);

      const texts = toolResultTexts(
        yield* runTurn(pi, child, "req_2", "write")
      );

      assert.include(texts[0], "Wrote");
      assert.include(texts[1], worktree);
      assert.include(texts[1], "forked");
      assert.strictEqual(
        readFileSync(path.join(worktree, "fork.txt"), "utf-8"),
        "forked\n"
      );
      assert.isFalse(existsSync(path.join(kit.dir, "fork.txt")));
    }).pipe(Effect.scoped)
  );

  it.effect("publishes every committed entry on the commit feed", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_feed");
      const conversationId = yield* pi.createConversation(
        specOf(threadId, kit.dir)
      );
      const commits = yield* pi.commits;
      const collecting = yield* commits.pipe(
        Stream.flatMap((publication) =>
          Stream.fromIterable(
            publication.changes.flatMap((change) =>
              change.type === "entry" ? [change.value] : []
            )
          )
        ),
        Stream.filter((entry) => entry.conversationId === conversationId),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped
      );

      kit.faux.setResponses([textTurn("hi")]);
      yield* runTurn(pi, threadId, "req_1", "hello");

      const entries = yield* Fiber.join(collecting);

      assert.deepStrictEqual(
        entries.map((entry) => entry.kind),
        ["cairn.user", "pi.system", "pi.assistant"]
      );
    }).pipe(Effect.scoped)
  );

  it.effect("sends attachments to the model and keeps them on the entry", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_attach");
      const directory = path.join(kit.dir, ".attachments");
      const sent: Array<ReadonlyArray<unknown>> = [];
      const image = attached("att-image", "dot.png", "image/png", "image");
      const notes = attached("att-notes", "notes.md", "text/markdown", "text");

      writeFileSync(path.join(directory, "att-image.prepared"), PNG_1X1);
      writeFileSync(path.join(directory, "att-notes"), "nonce heron-55");
      yield* pi.createConversation(specOf(threadId, kit.dir));
      kit.faux.setResponses([
        (context) => {
          sent.push(
            context.messages.flatMap((message) =>
              message.role === "user" && Array.isArray(message.content)
                ? message.content
                : []
            )
          );

          return textTurn("seen");
        },
      ]);

      const submitted = yield* pi.submitTurn({
        threadId,
        requestId: request("req_attach"),
        kind: "follow_up",
        inputKind: "user",
        text: Option.some("what are these?"),
        attachments: [
          {
            ref: image,
            preparation: {
              ...NOTHING_PREPARED,
              preparedMimeType: Option.some("image/png"),
            },
          },
          {
            ref: notes,
            preparation: { ...NOTHING_PREPARED, textChars: Option.some(14) },
          },
        ],
      });

      if (Option.isSome(submitted.submissionId)) {
        yield* pi.awaitSubmission(submitted.submissionId.value);
      }

      yield* pi.waitForIdle(threadId);

      const entries = yield* pi.readEntries(threadId);
      const user = entries.find((entry) => entry.kind === "cairn.user");
      const blocks = JSON.stringify(sent[0] ?? []);

      assert.deepStrictEqual(user?.data, {
        from: "user",
        requestId: "req_attach",
        typed: "what are these?",
        attachments: [encodeRef(image), encodeRef(notes)],
      });
      assert.include(blocks, '"type":"image"');
      assert.include(blocks, "what are these?");
      assert.include(blocks, "nonce heron-55");
      assert.include(blocks, path.join(directory, "att-image"));
    }).pipe(Effect.scoped)
  );

  it.effect("implements the domain harness port", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi, port } = yield* kit.current;
      const threadId = thread("thr_port");
      const spec = specOf(threadId, kit.dir);

      yield* port.open(spec);
      yield* port.open(spec);
      kit.faux.setResponses([textTurn("hi")]);
      yield* port.submitTurn({
        threadId,
        requestId: request("req_port_1"),
        kind: "initial",
        inputKind: "user",
        text: Option.some("hello"),
        attachments: [],
      });
      yield* pi.waitForIdle(threadId);
      yield* port.deliverNote({
        threadId,
        requestId: request("req_note_1"),
        note: {
          _tag: "Settlement",
          childThreadId: thread("thr_kid"),
          runId: RunId.make("run_1"),
          outcome: "completed",
          errorClass: Option.none(),
          handEnding: Option.none(),
          corrects: Option.none(),
          check: Option.none(),
          title: Option.none(),
          workspace: Option.none(),
          summary: Option.none(),
          result: Option.none(),
          resultMissing: false,
          changes: Option.none(),
          errorDetail: Option.none(),
          wakesPaused: false,
          parentStop: Option.none(),
        },
        wake: false,
      });

      const entries = yield* pi.readEntries(threadId);
      const note = entries.find((entry) => entry.kind === "cairn.note");
      const outcome = yield* port.signalApproval({
        threadId,
        approvalId: ApprovalId.make("tool.t999999"),
        key: request("req_signal_1"),
        signal: { _tag: "Expired" },
      });
      const unknown = yield* Effect.exit(
        port.submitTurn({
          threadId: thread("thr_missing"),
          requestId: request("req_missing"),
          kind: "initial",
          inputKind: "user",
          text: Option.some("anyone?"),
          attachments: [],
        })
      );

      yield* port.abort(threadId, { _tag: "Conversation", keepQueue: true });

      assert.isDefined(note);
      assert.include(JSON.stringify(note?.model), "Cairn note");
      assert.include(outcome, "not_found");
      assert.isTrue(Exit.isFailure(unknown));

      if (Exit.isFailure(unknown)) {
        const failure = unknown.cause.reasons.find(
          (reason) => reason._tag === "Fail"
        );

        assert.isTrue(
          failure !== undefined &&
            failure._tag === "Fail" &&
            failure.error instanceof HarnessFailed &&
            failure.error.operation === "submit" &&
            !failure.error.retryable
        );
      }
    }).pipe(Effect.scoped)
  );

  it.effect("wakes the brain when a note asks for it", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_wake");

      yield* pi.createConversation(specOf(threadId, kit.dir));
      kit.faux.setResponses([textTurn("noted")]);

      const submitted = yield* pi.deliverNote({
        threadId,
        requestId: request("req_wake"),
        note: {
          _tag: "Settlement",
          childThreadId: thread("thr_kid"),
          runId: RunId.make("run_2"),
          outcome: "failed",
          errorClass: Option.some("provider_error"),
          handEnding: Option.none(),
          corrects: Option.none(),
          check: Option.none(),
          title: Option.none(),
          workspace: Option.none(),
          summary: Option.none(),
          result: Option.none(),
          resultMissing: false,
          changes: Option.none(),
          errorDetail: Option.none(),
          wakesPaused: false,
          parentStop: Option.none(),
        },
        wake: true,
      });

      yield* pi.awaitSubmission(submitted);
      yield* pi.waitForIdle(threadId);

      const entries = yield* pi.readEntries(threadId);

      assert.deepStrictEqual(visibleKinds(entries), [
        "cairn.note",
        "pi.assistant",
      ]);
      assert.strictEqual(kit.faux.state.callCount, 1);
    }).pipe(Effect.scoped)
  );

  it.effect("resolves models through the provider registry", () =>
    Effect.gen(function* () {
      const go = fauxProvider({
        provider: "opencode-go",
        models: [{ id: "gpt-6-luna" }],
      });
      const vault = Layer.effect(
        CredentialVault,
        Effect.gen(function* () {
          const seeded = yield* CredentialVault;

          yield* seeded.setProvider(AccountId.make("acct_go"), {
            _tag: "ApiKey",
            key: Redacted.make("sk-go-0123456789abcdef"),
          });

          return seeded;
        })
      ).pipe(Layer.provide(CredentialVault.layerMemory), Layer.orDie);
      const models = HarnessModels.layerProviderRegistry.pipe(
        Layer.provide(ProviderRegistry.layerNoDeps),
        Layer.provide(
          Layer.mergeAll(
            ProviderAccounts.layerStatic([
              { accountId: AccountId.make("acct_go"), account: goAccount },
            ]),
            vault,
            Layer.succeed(ExtraProviders, [go.provider])
          )
        )
      );
      const kit = yield* startKit({ faux: go, harnessModels: models });
      const { pi } = yield* kit.current;
      const threadId = thread("thr_registry");

      yield* pi.createConversation({
        ...specOf(threadId, kit.dir),
        model: Option.some(ModelSpec.make("opencode-go/gpt-6-luna")),
      });
      go.setResponses([textTurn("routed")]);

      const entries = yield* runTurn(pi, threadId, "req_1", "hello");

      assert.deepStrictEqual(visibleKinds(entries), [
        "cairn.user",
        "pi.assistant",
      ]);
      assert.strictEqual(go.state.callCount, 1);

      const reopened = yield* kit.crashAndReopen;

      yield* reopened.pi.primeModels;
      go.setResponses([textTurn("routed again")]);
      yield* runTurn(reopened.pi, threadId, "req_2", "still there?");

      assert.strictEqual(go.state.callCount, 2);
    }).pipe(Effect.scoped)
  );

  it("reads the live tool round and a running compaction once each change", () => {
    const cursor = freshLiveCursor();
    const streaming = liveDeltasOf(
      cursor,
      {
        generation: {
          message: {
            content: [
              {
                type: "toolCall",
                id: "call-1",
                name: "bash",
                arguments: { command: "ls" },
              },
            ],
          },
        },
      },
      RESTING_RETRY
    );
    const running = liveDeltasOf(
      cursor,
      {
        generation: {
          message: {
            content: [
              {
                type: "toolCall",
                id: "call-1",
                name: "bash",
                arguments: { command: "ls" },
              },
            ],
          },
        },
        tools: [{ callId: "call-1", name: "bash", status: "running" }],
        compactions: [{}],
      },
      RESTING_RETRY
    );
    const unchanged = liveDeltasOf(
      cursor,
      {
        generation: {
          message: {
            content: [
              {
                type: "toolCall",
                id: "call-1",
                name: "bash",
                arguments: { command: "ls" },
              },
            ],
          },
        },
        tools: [{ callId: "call-1", name: "bash", status: "running" }],
        compactions: [{}],
      },
      RESTING_RETRY
    );
    const settled = liveDeltasOf(cursor, {}, RESTING_RETRY);

    assert.deepStrictEqual(streaming, [
      {
        _tag: "ToolSlots",
        tools: [
          {
            callId: "call-1",
            name: "bash",
            status: "pending",
            argsPreview: '{"command":"ls"}',
          },
        ],
      },
    ]);
    assert.deepStrictEqual(running, [
      {
        _tag: "ToolSlots",
        tools: [
          {
            callId: "call-1",
            name: "bash",
            status: "running",
            argsPreview: '{"command":"ls"}',
          },
        ],
      },
      { _tag: "Compaction", active: true },
    ]);
    assert.deepStrictEqual(unchanged, []);
    assert.deepStrictEqual(settled, [
      { _tag: "ToolSlots", tools: [] },
      { _tag: "Compaction", active: false },
    ]);
  });

  it("reads live token deltas as suffixes of the streamed message", () => {
    const cursor: LiveCursor = freshLiveCursor();
    const first = liveDeltasOf(
      cursor,
      {
        generation: {
          message: {
            content: [{ type: "text", text: "Hel" }],
          },
        },
      },
      RESTING_RETRY
    );
    const second = liveDeltasOf(
      cursor,
      {
        generation: {
          message: {
            content: [
              { type: "text", text: "Hello" },
              { type: "thinking", thinking: "hm" },
            ],
          },
        },
      },
      RESTING_RETRY
    );

    assert.deepStrictEqual(first, [{ _tag: "TextDelta", text: "Hel" }]);
    assert.deepStrictEqual(second, [
      { _tag: "TextDelta", text: "lo" },
      { _tag: "ThinkingDelta", text: "hm" },
    ]);
    assert.include(
      noteText({
        _tag: "Settlement",
        childThreadId: thread("thr_kid"),
        runId: RunId.make("run_3"),
        outcome: "stopped",
        errorClass: Option.none(),
        handEnding: Option.none(),
        corrects: Option.none(),
        check: Option.none(),
        title: Option.none(),
        workspace: Option.none(),
        summary: Option.none(),
        result: Option.none(),
        resultMissing: false,
        changes: Option.none(),
        errorDetail: Option.none(),
        wakesPaused: false,
        parentStop: Option.none(),
      }),
      "Cairn note: a subagent settled.\nSubagent: thread thr_kid\nOutcome: stopped"
    );
  });

  it.effect(
    "offers each role only its own subagent tools, and every role but a project thread a tool off the project thread's list",
    () =>
      Effect.gen(function* () {
        const { dir, pi } = yield* openRoleKit(newFaux());
        const roles: ReadonlyArray<ThreadRole> = [
          "project",
          "scratch",
          "subagent",
          "workflow_node",
          "judge",
        ];
        const offered = new Map<ThreadRole, ReadonlyArray<string>>();

        for (const role of roles) {
          const threadId = thread(`thr_offer_${role}`);

          yield* pi.createConversation(roleSpec(threadId, dir, role));
          offered.set(role, yield* offeredTools(pi, threadId));
        }

        const subagentsOf = (role: ThreadRole) =>
          subagentToolsOffered(offered.get(role) ?? []);

        assert.deepStrictEqual(
          subagentsOf("project"),
          sorted(DELEGATING_TOOLS)
        );
        assert.deepStrictEqual(subagentsOf("scratch"), sorted(SCRATCH_TOOLS));
        assert.deepStrictEqual(
          subagentsOf("subagent"),
          sorted(DELEGATED_TOOLS)
        );
        assert.deepStrictEqual(
          subagentsOf("workflow_node"),
          sorted(DELEGATED_TOOLS)
        );
        assert.deepStrictEqual(subagentsOf("judge"), []);

        assert.deepStrictEqual(
          roles.map((role) => (offered.get(role) ?? []).includes("plain_tool")),
          [false, true, true, true, true]
        );
      }).pipe(Effect.scoped)
  );

  it.effect("scopes a thread's tools again when it is rebound", () =>
    Effect.gen(function* () {
      const { dir, pi } = yield* openRoleKit(newFaux());
      const threadId = thread("thr_rescope");
      const other = thread("thr_rescope_other");

      yield* pi.createConversation(roleSpec(threadId, dir, "project"));
      yield* pi.createConversation(roleSpec(threadId, dir, "subagent"));

      const reopened = subagentToolsOffered(yield* offeredTools(pi, threadId));

      yield* pi.createConversation(roleSpec(other, dir, "subagent"));

      const changed = yield* pi.rebindRole({
        threadId: other,
        role: "scratch",
        origin: Option.none(),
        projectTitle: Option.none(),
        heldByPlanMode: false,
      });
      const rebound = subagentToolsOffered(yield* offeredTools(pi, other));

      assert.deepStrictEqual(reopened, sorted(DELEGATED_TOOLS));
      assert.strictEqual(changed, "changed");
      assert.deepStrictEqual(rebound, sorted(SCRATCH_TOOLS));
    }).pipe(Effect.scoped)
  );

  it.effect(
    "rebinds an open thread's role once and finds nothing to change after",
    () =>
      Effect.gen(function* () {
        const { dir, pi } = yield* openRoleKit(newFaux());
        const threadId = thread("thr_rebind_twice");
        const permissions = permissionsOf("auto", ["bash"]);
        const binding = {
          threadId,
          role: "subagent",
          origin: Option.some(BrainId.make("brain_peer")),
          projectTitle: Option.some(Title.make("Garden")),
          heldByPlanMode: false,
        } as const;

        yield* pi.createConversation({
          ...specOf(threadId, dir, permissions),
          role: "project",
        });

        const first = yield* pi.rebindRole(binding);
        const toolsAfterFirst = yield* storedModelTools(pi, threadId);
        const second = yield* pi.rebindRole(binding);
        const doc = yield* storedThread(pi, threadId);

        assert.strictEqual(first, "changed");
        assert.strictEqual(second, "unchanged");
        assert.deepStrictEqual(
          yield* storedModelTools(pi, threadId),
          toolsAfterFirst
        );
        assert.deepStrictEqual(doc, {
          threadId,
          permissions: { mode: "auto", allow: ["bash"] },
          role: "subagent",
          origin: "brain_peer",
          projectTitle: "Garden",
          interaction: "default",
          disabledSkills: [],
        });
      }).pipe(Effect.scoped)
  );

  it.effect(
    "rebinds a thread in the middle of a run, and the run's next request uses it",
    () =>
      Effect.gen(function* () {
        const faux = newFaux();
        const { dir, pi } = yield* openRoleKit(faux);
        const threadId = thread("thr_rebind_busy");
        const started = Promise.withResolvers<undefined>();
        const release = Promise.withResolvers<undefined>();
        const roles: Array<Option.Option<string>> = [];
        const offered: Array<ReadonlyArray<string>> = [];

        yield* pi.createConversation(roleSpec(threadId, dir, "project"));
        faux.setResponses([
          async (context) => {
            roles.push(roleSectionOf(context));
            offered.push(toolNamesOf(context));
            started.resolve(undefined);
            await release.promise;

            return toolTurn([["plain_tool", {}]]);
          },
          (context) => {
            roles.push(roleSectionOf(context));
            offered.push(toolNamesOf(context));

            return textTurn("done");
          },
        ]);

        const submitted = yield* pi.submitTurn({
          threadId,
          requestId: request("req_busy"),
          kind: "follow_up",
          inputKind: "user",
          text: Option.some("go"),
          attachments: [],
        });

        yield* Effect.promise(async () => {
          await started.promise;
        });

        const rebound = yield* pi.rebindRole({
          threadId,
          role: "subagent",
          origin: Option.none(),
          projectTitle: Option.none(),
          heldByPlanMode: false,
        });

        release.resolve(undefined);

        if (Option.isSome(submitted.submissionId)) {
          yield* pi.awaitSubmission(submitted.submissionId.value);
        }

        yield* pi.waitForIdle(threadId);

        const entries = yield* pi.readEntries(threadId);
        const [before = Option.none(), after = Option.none()] = roles;

        assert.strictEqual(rebound, "changed");
        assert.deepStrictEqual(visibleKinds(entries), [
          "cairn.user",
          "pi.assistant",
          "pi.tool-result",
          "pi.assistant",
        ]);
        assert.isTrue(
          Option.exists(before, (text) =>
            text.includes("You are the project thread")
          )
        );
        assert.isTrue(
          Option.exists(after, (text) => text.includes("You are a subagent"))
        );
        assert.deepStrictEqual(
          subagentToolsOffered(offered[0] ?? []),
          sorted(DELEGATING_TOOLS)
        );
        assert.deepStrictEqual(
          subagentToolsOffered(offered[1] ?? []),
          sorted(DELEGATED_TOOLS)
        );
      }).pipe(Effect.scoped)
  );

  it.effect(
    "hides subagent tools by name before they exist and still runs the thread",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({
          subagentTools: unregisteredSubagentTools,
        });
        const { pi } = yield* kit.current;
        const child = thread("thr_unregistered_child");
        const parent = thread("thr_unregistered_parent");

        yield* pi.createConversation(roleSpec(child, kit.dir, "subagent"));
        yield* pi.createConversation(roleSpec(parent, kit.dir, "project"));
        kit.faux.setResponses([textTurn("working")]);

        const entries = yield* runTurn(pi, child, "req_child", "brief");

        assert.deepStrictEqual(yield* storedModelTools(pi, child), {
          remove: [...DELEGATING_TOOLS],
        });
        assert.deepStrictEqual(yield* storedModelTools(pi, parent), {
          remove: [...DELEGATED_TOOLS],
        });
        const childOffered = yield* offeredTools(pi, child);

        assert.deepStrictEqual(
          sorted(
            childOffered.filter((name) => !PROJECT_WORK_TOOLS.includes(name))
          ),
          sorted(
            (yield* offeredTools(pi, parent)).filter(
              (name) =>
                !WORKFLOW_TOOLS.includes(name) && name !== PROPOSE_PLAN_TOOL
            )
          )
        );
        assert.deepStrictEqual(
          PROJECT_WORK_TOOLS.filter((name) => childOffered.includes(name)),
          PROJECT_WORK_TOOLS
        );
        assert.deepStrictEqual(visibleKinds(entries), [
          "cairn.user",
          "pi.assistant",
        ]);
      }).pipe(Effect.scoped)
  );

  it.effect("refuses to rebind a thread with no conversation", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const refused = yield* Effect.flip(
        pi.rebindRole({
          threadId: thread("thr_nowhere"),
          role: "project",
          origin: Option.none(),
          projectTitle: Option.none(),
          heldByPlanMode: false,
        })
      );

      assert.strictEqual(refused._tag, "ThreadNotOpen");
    }).pipe(Effect.scoped)
  );

  it.effect(
    "records a brief as a brain input and never expands it as a command",
    () =>
      Effect.gen(function* () {
        const faux = newFaux();
        const agentDir = yield* tempDir;
        const skillDir = path.join(agentDir, "skills", "prune-roses");
        const sent: Array<string> = [];
        const threadId = thread("thr_brain_input");
        yield* homeAt(agentDir);
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(
          path.join(skillDir, "SKILL.md"),
          "---\nname: prune-roses\ndescription: Prunes the roses.\n---\n\nCut above a bud.\n"
        );

        const entries = yield* Effect.gen(function* () {
          const kit = yield* startKit({ faux });
          const { pi } = yield* kit.current;

          yield* pi.createConversation(specOf(threadId, kit.dir));
          faux.setResponses([
            (context) => {
              sent.push(lastUserOf(context));

              return textTurn("on it");
            },
            (context) => {
              sent.push(lastUserOf(context));

              return textTurn("pruned");
            },
          ]);

          const brief = yield* pi.submitTurn({
            threadId,
            requestId: request("req_brief"),
            kind: "initial",
            inputKind: "brain",
            text: Option.some("/skill:prune-roses the old ones"),
            attachments: [],
          });

          if (Option.isSome(brief.submissionId)) {
            yield* pi.awaitSubmission(brief.submissionId.value);
          }

          yield* pi.waitForIdle(threadId);

          return yield* runTurn(
            pi,
            threadId,
            "req_person",
            "/skill:prune-roses the old ones"
          );
        }).pipe(Effect.provideService(AgentDir, Option.some(agentDir)));

        const [briefSent = "", personSent = ""] = sent;
        const turns = entries.filter(
          (entry) => entry.kind === "pi.user" || entry.kind === "cairn.user"
        );

        assert.deepStrictEqual(
          turns.map((entry) => [entry.kind, entry.data]),
          [
            ["pi.user", undefined],
            [
              "cairn.user",
              {
                from: "user",
                requestId: "req_person",
                typed: "/skill:prune-roses the old ones",
              },
            ],
          ]
        );
        assert.strictEqual(
          briefSent,
          JSON.stringify("/skill:prune-roses the old ones")
        );
        assert.notInclude(briefSent, "Cut above a bud.");
        assert.include(personSent, "Cut above a bud.");
        assert.deepStrictEqual(
          turns.map((entry) =>
            Option.map(projectEntry(entry, 0), (item) => [item.role, item.from])
          ),
          [Option.some(["brain_input", null]), Option.some(["user", "user"])]
        );
      }).pipe(Effect.scoped)
  );

  it("says an unknown outcome and a run never started as what they are", () => {
    const texts = [
      settlementOf({
        ...onMac,
        outcome: "failed",
        errorClass: "unknown",
        handEnding: "unknown",
      }),
      settlementOf({
        ...onMac,
        outcome: "failed",
        errorClass: "transport_error",
        handEnding: "never_started",
      }),
    ].map(noteText);

    assert.include(texts[0], "Outcome: outcome unknown");
    assert.include(texts[0], "do not run it again blindly");
    assert.include(texts[1], "Outcome: nothing was started");
    assert.include(
      noteText(settlementOf({ ...onMac, handTitle: "My Mac" })),
      " on My Mac (mac), not on this brain"
    );

    for (const text of texts) {
      assert.notInclude(text, "failed");
    }
  });

  it("labels a correction with what was said before and what happened", () => {
    const text = noteText(
      settlementOf({
        ...onMac,
        handEnding: "confirmed",
        corrects: {
          outcome: "failed",
          errorClass: "unknown",
          errorDetail: null,
          ending: "unknown",
          recordedAt: null,
        },
      })
    );

    assert.include(text, "a correction to an earlier settlement note");
    assert.include(text, "Told before: outcome unknown");
    assert.include(text, "What really happened: completed");
    assert.include(text, "Nothing was run again");
  });

  it("writes a settlement note the model can read", () => {
    const text = noteText(fullSettlement);

    assert.isTrue(text.startsWith("Cairn note: a subagent settled."));
    assert.include(text, "Subagent: Map the parser (thread thr_kid)");
    assert.include(text, "Outcome: failed (provider_error)");
    assert.include(
      text,
      "Workspace: git worktree on branch cairn/map-parser at /work/trees/map-parser, from main"
    );
    assert.include(text, "Done-when check: not met (exit code 1)");
    assert.include(text, "Error: the provider fell over");
    assert.include(
      text,
      "Its report (status: partial):\nFound the parser in src/parse.ts."
    );
    assert.include(
      text,
      `cut at ${String(SETTLEMENT_INLINE_LIMIT)} characters. Call subagent_status with thread_id "thr_kid"`
    );
    assert.include(text, WAKES_PAUSED_TEXT);
    assert.notInclude(text, "{");
  });

  it("leaves out the lines a plain settlement has no use for", () => {
    const text = noteText(
      settlementOf({
        workspace: { _tag: "ProjectCheckout", branch: null, path: "/work" },
        summary: {
          text: "All done.",
          from: "last_message",
          status: null,
          truncated: false,
        },
      })
    );
    const bare = noteText(settlementOf({ outcome: "stopped" }));

    assert.include(text, "Subagent: thread thr_kid");
    assert.include(text, "Outcome: completed");
    assert.include(text, "Workspace: the project's checkout at /work");
    assert.include(
      text,
      "It did not call report. Its last message:\nAll done."
    );
    assert.notInclude(text, "Done-when");
    assert.notInclude(text, "Error:");
    assert.notInclude(text, "subagent_status");
    assert.notInclude(text, "Wakes are paused");
    assert.include(bare, "Outcome: stopped");
    assert.include(bare, "It left no report and no final message.");
  });

  it("says this thread stopped the subagent and why, and that the note did not wake it", () => {
    assert.deepStrictEqual(
      [
        stoppedWith({ reason: "It is rewriting the parser" }),
        stoppedWith({ reason: null }),
        stoppedWith(null),
      ],
      [
        "Cairn note: a subagent settled.\nSubagent: thread thr_kid\nOutcome: stopped\nStopped by: this thread, with subagent_stop, so this note did not wake it\nReason: It is rewriting the parser\n\nIt left no report and no final message.",
        "Cairn note: a subagent settled.\nSubagent: thread thr_kid\nOutcome: stopped\nStopped by: this thread, with subagent_stop, so this note did not wake it\n\nIt left no report and no final message.",
        "Cairn note: a subagent settled.\nSubagent: thread thr_kid\nOutcome: stopped\n\nIt left no report and no final message.",
      ]
    );
  });

  it("writes a question note that names the approval to answer", () => {
    const question = decodeNote({
      _tag: "Question",
      childThreadId: "thr_kid",
      approvalId: "question.q1",
      title: "Map the parser",
      question: "Which parser should I keep?",
      options: ["the old one", "the new one"],
    });
    const text = noteText(question);
    const plain = noteText(
      decodeNote({
        _tag: "Question",
        childThreadId: "thr_kid",
        approvalId: "question.q2",
        title: null,
        question: "Is the build broken on main?",
        options: [],
      })
    );

    assert.isTrue(text.startsWith("Cairn note: a subagent asks a question."));
    assert.include(text, "Subagent: Map the parser (thread thr_kid)");
    assert.include(text, "Question: Which parser should I keep?");
    assert.include(text, "Choices:\n- the old one\n- the new one");
    assert.include(text, 'subagent_reply, approval_id "question.q1"');
    assert.include(plain, "Subagent: thread thr_kid");
    assert.notInclude(plain, "Choices:");
    assert.include(plain, 'approval_id "question.q2"');
  });

  it.effect("keeps a note's data as the encoded note it was given", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_note_data");

      yield* pi.createConversation(specOf(threadId, kit.dir));
      yield* pi.deliverNote({
        threadId,
        requestId: request("req_note_data"),
        note: fullSettlement,
        wake: false,
      });

      const entries = yield* pi.readEntries(threadId);
      const note = entries.find((entry) => entry.kind === "cairn.note");

      assert.deepStrictEqual(decodeNote(note?.data), fullSettlement);
      assert.include(
        JSON.stringify(note?.model),
        "Subagent: Map the parser (thread thr_kid)"
      );
    }).pipe(Effect.scoped)
  );

  it.effect(
    "reads a run's report over its last message, from an earlier round of the run",
    () =>
      Effect.gen(function* () {
        const faux = newFaux();
        const { dir, pi } = yield* openRoleKit(faux);
        const threadId = thread("thr_outcome_report");

        yield* pi.createConversation(roleSpec(threadId, dir, "subagent"));
        faux.setResponses([
          toolTurn([
            [
              "report",
              {
                summary: "Mapped the parser.",
                status: "partial",
                artifacts: ["src/parse.ts", "branch cairn/map"],
              },
            ],
          ]),
          textTurn("Sent my report."),
          textTurn("A later answer."),
        ]);

        const first = yield* runTurn(pi, threadId, "req_1", "map it");
        const firstRun = lastRunOf(first);
        const writers = new Set(
          first
            .filter((entry) => entry.kind === "pi.assistant")
            .map((entry) => entry.byTaskId)
        );
        const later = yield* runTurn(pi, threadId, "req_2", "anything else?");
        const outcome = yield* pi.readOutcome(threadId, firstRun);
        const laterOutcome = yield* pi.readOutcome(threadId, lastRunOf(later));

        assert.strictEqual(writers.size, 2);
        assert.deepStrictEqual(
          outcome.summary,
          Option.some({
            text: "Mapped the parser.\n\nArtifacts:\n- src/parse.ts\n- branch cairn/map",
            from: "report",
            status: Option.some("partial"),
            truncated: false,
          })
        );
        assert.isTrue(Option.isNone(outcome.errorDetail));
        assert.deepStrictEqual(
          laterOutcome.summary,
          Option.some({
            text: "A later answer.",
            from: "last_message",
            status: Option.none(),
            truncated: false,
          })
        );
      }).pipe(Effect.scoped)
  );

  it.effect("cuts a run's last message at the settlement limit", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi } = yield* kit.current;
      const threadId = thread("thr_outcome_long");
      const long = `${"a".repeat(SETTLEMENT_INLINE_LIMIT - 1)}😀 and more`;

      yield* pi.createConversation(roleSpec(threadId, kit.dir, "subagent"));
      kit.faux.setResponses([textTurn(long)]);

      const entries = yield* runTurn(pi, threadId, "req_1", "write a lot");
      const outcome = yield* pi.readOutcome(threadId, lastRunOf(entries));
      const summary = Option.getOrUndefined(outcome.summary);

      assert.strictEqual(summary?.from, "last_message");
      assert.isTrue(summary?.truncated);
      assert.strictEqual(
        summary?.text,
        "a".repeat(SETTLEMENT_INLINE_LIMIT - 1)
      );
    }).pipe(Effect.scoped)
  );

  it.effect("carries the error of a failed run", () =>
    Effect.gen(function* () {
      const kit = yield* startKit({
        settings: { retry: { maxRetries: 0 } },
      });
      const { pi } = yield* kit.current;
      const threadId = thread("thr_outcome_failed");

      yield* pi.createConversation(roleSpec(threadId, kit.dir, "subagent"));
      kit.faux.setResponses([
        textTurn("Looking at the parser first."),
        fauxAssistantMessage([fauxText("")], {
          stopReason: "error",
          errorMessage: "the provider fell over",
        }),
      ]);

      yield* runTurn(pi, threadId, "req_1", "start");

      const entries = yield* runTurn(pi, threadId, "req_2", "go on");
      const failedRun = lastRunOf(entries);
      const outcome = yield* pi.readOutcome(threadId, failedRun);

      assert.isTrue(
        Option.exists(outcome.errorDetail, (detail) =>
          detail.includes("the provider fell over")
        )
      );
      assert.isTrue(Option.isNone(outcome.summary));
    }).pipe(Effect.scoped)
  );

  it.effect("reads no outcome for a run it does not know", () =>
    Effect.gen(function* () {
      const kit = yield* startKit();
      const { pi, port } = yield* kit.current;
      const threadId = thread("thr_outcome_none");

      yield* pi.createConversation(specOf(threadId, kit.dir));

      assert.deepStrictEqual(
        yield* port.readOutcome(threadId, RunId.make("run-9999")),
        NO_RUN_OUTCOME
      );
      assert.deepStrictEqual(
        yield* port.readOutcome(threadId, RunId.make("not-a-run")),
        NO_RUN_OUTCOME
      );
      assert.deepStrictEqual(
        yield* port.readOutcome(thread("thr_nowhere"), RunId.make("run-1")),
        NO_RUN_OUTCOME
      );
    }).pipe(Effect.scoped)
  );
});
