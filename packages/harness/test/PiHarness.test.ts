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
import { AccountId, ApprovalId, AttachmentId, RunId } from "@cairn/domain/Ids";
import { HarnessFailed } from "@cairn/domain/Ports";
import {
  AttachmentRef,
  ModelSpec,
  NOTHING_PREPARED,
} from "@cairn/domain/Types";
import { fauxProvider } from "@earendil-works/pi-ai";
import type { FauxResponseFactory } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import {
  DateTime,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";

import { AgentDir } from "../src/context/ContextSections.ts";
import { durable } from "../src/pi/Durable.ts";
import { HarnessModels } from "../src/pi/HarnessModels.ts";
import {
  freshLiveCursor,
  liveDeltasOf,
  noteText,
} from "../src/pi/PiHarness.ts";
import type { LiveCursor } from "../src/pi/PiHarness.ts";
import { ProviderAccounts } from "../src/providers/ProviderAccounts.ts";
import { ProviderPlaceHook } from "../src/providers/ProviderPlace.ts";
import type { ProviderPlace } from "../src/providers/ProviderPlace.ts";
import {
  ExtraProviders,
  ProviderRegistry,
} from "../src/providers/ProviderRegistry.ts";
import { BASH, WRITE_FILE } from "../src/tools/CodingTools.ts";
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
  textTurn,
  thread,
  toolResultTexts,
  toolTurn,
} from "./PiTestKit.ts";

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

describe("PiHarness", () => {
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
      assert.deepStrictEqual(entries[0]?.data, { from: "user" });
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
        yield* pi.createConversation(specOf(threadId, beds));
        faux.setResponses([
          (context) => {
            sent.push(JSON.stringify(context.messages));

            return textTurn("done");
          },
        ]);
        yield* runTurn(pi, threadId, "req_1", "hello");

        return beds;
      }).pipe(Effect.provideService(AgentDir, Option.some(agentDir)));

      const [prompt = ""] = sent;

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
          { from: "user", typed: "/skill:prune-roses the old ones" },
          { from: "user" },
          { from: "user", typed: "use $prune-roses then keep $PATH" },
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

      yield* pi.createConversation(specOf(parent, kit.dir, full));
      kit.faux.setResponses([textTurn("one")]);

      const firstTurn = yield* runTurn(pi, parent, "req_1", "first");
      const at = firstTurn.at(-1);

      assert.isDefined(at);

      if (at === undefined) {
        return;
      }

      yield* pi.fork(parent, at.id, specOf(child, worktree, full));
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
          check: Option.none(),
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
          text: Option.some("anyone?"),
          attachments: [],
        })
      );

      yield* port.abort(threadId, { _tag: "Conversation" });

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
          check: Option.none(),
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
    const streaming = liveDeltasOf(cursor, {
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
    });
    const running = liveDeltasOf(cursor, {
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
    });
    const unchanged = liveDeltasOf(cursor, {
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
    });
    const settled = liveDeltasOf(cursor, {});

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
    const first = liveDeltasOf(cursor, {
      generation: {
        message: {
          content: [{ type: "text", text: "Hel" }],
        },
      },
    });
    const second = liveDeltasOf(cursor, {
      generation: {
        message: {
          content: [
            { type: "text", text: "Hello" },
            { type: "thinking", thinking: "hm" },
          ],
        },
      },
    });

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
        check: Option.none(),
      }),
      "Settlement"
    );
  });
});
