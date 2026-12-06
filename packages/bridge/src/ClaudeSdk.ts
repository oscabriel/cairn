import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type {
  Options,
  Query,
  SDKUserMessage,
  SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  forkSession,
  getSessionMessages,
  query,
} from "@anthropic-ai/claude-agent-sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  Array as Arr,
  Context,
  Deferred,
  Effect,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Schema,
  Stream,
} from "effect";
import type { Cause, Scope } from "effect";

import type { ClaudeEvent } from "./ClaudeEvents.ts";
import { decodeClaudeEvent } from "./ClaudeEvents.ts";
import type { ChildOptions } from "./ClaudeGuards.ts";
import {
  CLAUDE_MD_EXCLUDES,
  CLEANUP_PERIOD_DAYS,
  QUIET_ENV,
  refuseBuiltinTools,
  TOOL_TIMEOUT_MS,
} from "./ClaudeGuards.ts";
import { listTools, MCP_SERVER_NAME, TOOL_USE_ID_META } from "./ClaudeMcp.ts";
import type { PromptBlock, PromptMessage } from "./ClaudePrompt.ts";
import type { PromptStream } from "./ClaudePromptStream.ts";
import { openPromptStream } from "./ClaudePromptStream.ts";
import type { ClaudeToolResult } from "./ClaudeToolResults.ts";

export class ClaudeStartError extends Schema.TaggedError<ClaudeStartError>()(
  "ClaudeStartError",
  {
    message: Schema.String,
    reason: Schema.Literals(["Refused", "SpawnFailed"]),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export class ClaudeQueryError extends Schema.TaggedError<ClaudeQueryError>()(
  "ClaudeQueryError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export class ClaudeSessionError extends Schema.TaggedError<ClaudeSessionError>()(
  "ClaudeSessionError",
  {
    message: Schema.String,
    operation: Schema.Literals(["fork", "read"]),
    sessionId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export class ClaudeProbeError extends Schema.TaggedError<ClaudeProbeError>()(
  "ClaudeProbeError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export interface ProbeOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly executable: Option.Option<string>;
}

export interface RawProbe {
  readonly account: unknown;
  readonly usage: Option.Option<unknown>;
  readonly usageError: Option.Option<string>;
}

const PROBE_RETRY_DELAY = "500 millis";

const PROBE_RETRIES = 10;

export interface ToolCallRequest {
  readonly toolUseId: string;
  readonly name: string;
  readonly signal: Option.Option<AbortSignal>;
}

export type ToolHandler = (
  call: ToolCallRequest
) => Effect.Effect<ClaudeToolResult>;

export interface ClaudeQuery {
  readonly events: Stream.Stream<ClaudeEvent, ClaudeQueryError>;
  readonly input: PromptStream;
  readonly interrupt: Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
}

export interface SessionEntry {
  readonly uuid: string;
  readonly role: "user" | "assistant" | "system";
  readonly toolUseIds: ReadonlyArray<string>;
  readonly toolResultIds: ReadonlyArray<string>;
}

const ContentBlock = Schema.Struct({
  type: Schema.String,
  id: Schema.optional(Schema.String),
  tool_use_id: Schema.optional(Schema.String),
});

const SessionMessageBody = Schema.Struct({
  content: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(ContentBlock)])
  ),
});

const decodeSessionBody = Schema.decodeUnknownOption(SessionMessageBody);

const blocksOf = (
  body: SessionMessage["message"]
): ReadonlyArray<typeof ContentBlock.Type> =>
  Option.match(decodeSessionBody(body), {
    onNone: () => [],
    onSome: ({ content }) =>
      content === undefined || Predicate.isString(content) ? [] : content,
  });

const SdkPackage = Schema.Struct({ version: Schema.String });

const decodeSdkPackage = Schema.decodeUnknownOption(
  Schema.fromJsonString(SdkPackage)
);

const sdkVersion = (): string => {
  const entry = fileURLToPath(
    import.meta.resolve("@anthropic-ai/claude-agent-sdk")
  );

  const text = readFileSync(
    path.join(path.dirname(entry), "package.json"),
    "utf-8"
  );

  return Option.match(decodeSdkPackage(text), {
    onNone: () => "unknown",
    onSome: ({ version }) => version,
  });
};

type SdkContent = Exclude<SDKUserMessage["message"]["content"], string>;

const sdkBlocks = (blocks: ReadonlyArray<PromptBlock>): SdkContent =>
  blocks.map((block) =>
    block.type === "text"
      ? { type: "text", text: block.text }
      : {
          type: "image",
          source: {
            type: "base64",
            media_type: block.mediaType,
            data: block.data,
          },
        }
  );

const sdkUserMessage = (message: PromptMessage): SDKUserMessage => {
  const user: SDKUserMessage = {
    type: "user",
    message: { role: "user", content: sdkBlocks(message.blocks) },
    parent_tool_use_id: null,
  };

  if (Option.isSome(message.priority)) {
    user.priority = message.priority.value;
  }

  return user;
};

const sdkOptions = (
  options: ChildOptions,
  mcp: Option.Option<McpServer>
): Options => {
  const sdk: Options = {
    cwd: options.cwd,
    env: { ...options.env },
    model: options.model,
    tools: [...options.builtinTools],
    settingSources: [],
    strictMcpConfig: true,
    settings: {
      disableAllHooks: true,
      autoMemoryEnabled: false,
      includeGitInstructions: false,
      claudeMdExcludes: [...CLAUDE_MD_EXCLUDES],
      cleanupPeriodDays: CLEANUP_PERIOD_DAYS,
    },
    permissionMode: "bypassPermissions",
    allowDangerouslySkipPermissions: true,
    includePartialMessages: true,
    persistSession: options.persistSession,
    systemPrompt: { type: "preset", preset: "claude_code" },
  };

  if (Option.isSome(options.append)) {
    sdk.systemPrompt = {
      type: "preset",
      preset: "claude_code",
      append: options.append.value,
    };
  }

  if (Option.isSome(options.effort)) {
    sdk.effort = options.effort.value;
    sdk.extraArgs = { "thinking-display": "summarized" };
  }

  if (options.thinking === "disabled") {
    sdk.thinking = { type: "disabled" };
  }

  if (Option.isSome(options.maxTurns)) {
    sdk.maxTurns = options.maxTurns.value;
  }

  if (Option.isSome(options.executable)) {
    sdk.pathToClaudeCodeExecutable = options.executable.value;
  }

  if (options.session.kind === "new") {
    if (Option.isSome(options.session.sessionId)) {
      sdk.sessionId = options.session.sessionId.value;
    }
  } else {
    sdk.resume = options.session.sessionId;
    sdk.forkSession = options.session.fork;

    if (Option.isSome(options.session.at)) {
      sdk.resumeSessionAt = options.session.at.value;
    }
  }

  if (Option.isSome(mcp)) {
    sdk.mcpServers = {
      [MCP_SERVER_NAME]: {
        type: "sdk",
        name: MCP_SERVER_NAME,
        instance: mcp.value,
        timeout: TOOL_TIMEOUT_MS,
      },
    };
  }

  return sdk;
};

const thrownText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : "unknown failure";

type Runner = <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;

const toolServer = (
  options: ChildOptions,
  onToolCall: ToolHandler,
  run: Runner
): Option.Option<McpServer> => {
  if (options.tools.length === 0) {
    return Option.none();
  }

  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  const listed = listTools(options.tools);
  const names = new Set(options.tools.map((tool) => tool.name));

  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: listed.map((tool) => ({ ...tool })),
  }));

  server.server.setRequestHandler(
    CallToolRequestSchema,
    async (request, extra) => {
      const { name } = request.params;
      const toolUseId: unknown = request.params._meta?.[TOOL_USE_ID_META];

      if (!names.has(name)) {
        return {
          content: [{ type: "text" as const, text: `Unknown tool: ${name}` }],
          isError: true,
        };
      }

      if (!Predicate.isString(toolUseId)) {
        return {
          content: [
            {
              type: "text" as const,
              text: `${name}: tools/call is missing _meta["${TOOL_USE_ID_META}"], so its result cannot be paired with the call.`,
            },
          ],
          isError: true,
        };
      }

      const result = await run(
        onToolCall({ toolUseId, name, signal: Option.some(extra.signal) })
      );

      return {
        content: result.content.map((block) => ({ ...block })),
        isError: result.isError,
      };
    }
  );

  return Option.some(server);
};

const promptIterable = (
  input: PromptStream,
  run: Runner
): AsyncIterable<SDKUserMessage> => ({
  [Symbol.asyncIterator]: () => ({
    next: async () =>
      await run(
        Effect.map(input.take, (next) =>
          Option.match(next, {
            onNone: (): IteratorResult<SDKUserMessage, undefined> => ({
              done: true,
              value: undefined,
            }),
            onSome: (message): IteratorResult<SDKUserMessage, undefined> => ({
              done: false,
              value: sdkUserMessage(message),
            }),
          })
        )
      ),
  }),
});

const probeSdkOptions = (options: ProbeOptions): Options => {
  const env = Object.fromEntries(
    Object.entries(options.env).filter(([key]) => key !== QUIET_ENV)
  );

  const sdk: Options = {
    cwd: options.cwd,
    env,
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    persistSession: false,
    settings: {
      disableAllHooks: true,
      autoMemoryEnabled: false,
      includeGitInstructions: false,
      claudeMdExcludes: [...CLAUDE_MD_EXCLUDES],
      cleanupPeriodDays: CLEANUP_PERIOD_DAYS,
    },
  };

  if (Option.isSome(options.executable)) {
    sdk.pathToClaudeCodeExecutable = options.executable.value;
  }

  return sdk;
};

const realProbe = Effect.fn("ClaudeSdk.probe")(function* (
  options: ProbeOptions
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const input = yield* openPromptStream;
      const run: Runner = yield* FiberSet.makeRuntimePromise();

      const child = yield* Effect.acquireRelease(
        Effect.try({
          try: (): Query =>
            query({
              prompt: promptIterable(input, run),
              options: probeSdkOptions(options),
            }),
          catch: (cause) =>
            new ClaudeProbeError({
              message: `Claude Code did not start: ${thrownText(cause)}`,
              cause,
            }),
        }),
        (started) =>
          Effect.andThen(
            input.fail("Usage probe ended."),
            Effect.sync(() => {
              started.close();
            })
          )
      );

      yield* Effect.forkScoped(
        Effect.ignore(
          Stream.runDrain(
            Stream.fromAsyncIterable(
              child,
              (cause) =>
                new ClaudeQueryError({
                  message: `Claude Code probe child failed: ${thrownText(cause)}`,
                  cause,
                })
            )
          )
        )
      );

      const init = yield* Effect.tryPromise({
        try: async () => await child.initializationResult(),
        catch: (cause) =>
          new ClaudeProbeError({
            message: `Claude Code did not initialize: ${thrownText(cause)}`,
            cause,
          }),
      });

      const account: unknown = init.account;

      const ask = Effect.tryPromise({
        try: async () =>
          await child.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(
            { skipBehaviors: true }
          ),
        catch: thrownText,
      });

      return yield* Effect.gen(function* () {
        let answer = yield* ask;

        for (
          let retry = 0;
          retry < PROBE_RETRIES &&
          (answer.rate_limits_available ||
            Predicate.isString(answer.subscription_type)) &&
          answer.rate_limits === null;
          retry += 1
        ) {
          yield* Effect.sleep(PROBE_RETRY_DELAY);
          answer = yield* ask;
        }

        return answer;
      }).pipe(
        Effect.match({
          onFailure: (failure): RawProbe => ({
            account,
            usage: Option.none(),
            usageError: Option.some(failure),
          }),
          onSuccess: (answer): RawProbe => ({
            account,
            usage: Option.some(answer),
            usageError: Option.none(),
          }),
        })
      );
    })
  );
});

const sessionEntry = (message: SessionMessage): SessionEntry => {
  const blocks = blocksOf(message.message);

  return {
    uuid: message.uuid,
    role: message.type,
    toolUseIds: blocks.flatMap((block) =>
      block.type === "tool_use" && block.id !== undefined ? [block.id] : []
    ),
    toolResultIds: blocks.flatMap((block) =>
      block.type === "tool_result" && block.tool_use_id !== undefined
        ? [block.tool_use_id]
        : []
    ),
  };
};

export interface FakeIO {
  readonly options: ChildOptions;
  readonly nextPrompt: Effect.Effect<Option.Option<PromptMessage>>;
  readonly written: Effect.Effect<ReadonlyArray<PromptMessage>>;
  callTool(
    name: string,
    toolUseId: string,
    signal?: AbortSignal
  ): Effect.Effect<ClaudeToolResult>;
  emit(...events: ReadonlyArray<ClaudeEvent>): Effect.Effect<void>;
  emitUnwritten(...events: ReadonlyArray<ClaudeEvent>): Effect.Effect<void>;
  record(sessionId: string, entry: SessionEntry): Effect.Effect<void>;
  die(message: string): Effect.Effect<void>;
  readonly stopReading: Effect.Effect<void>;
}

export type FakeScript = (io: FakeIO) => Effect.Effect<void>;

export interface FakeRun {
  readonly options: ChildOptions;
  readonly interrupted: number;
  readonly closed: number;
}

export interface FakeFork {
  readonly sessionId: string;
  readonly upTo: Option.Option<string>;
}

export type FakeProbe = Effect.Effect<RawProbe, ClaudeProbeError>;

export class ClaudeSdkScripts extends Context.Service<
  ClaudeSdkScripts,
  {
    readonly scripts: ReadonlyArray<FakeScript>;
    readonly runs: Ref.Ref<ReadonlyArray<FakeRun>>;
    readonly sessions: Ref.Ref<
      ReadonlyMap<string, ReadonlyArray<SessionEntry>>
    >;
    readonly forks: Ref.Ref<ReadonlyArray<FakeFork>>;
    readonly probes: ReadonlyArray<FakeProbe>;
    readonly probed: Ref.Ref<ReadonlyArray<ProbeOptions>>;
    readonly wedged: ReadonlySet<number>;
  }
>()("cairn/bridge/ClaudeSdk/ClaudeSdkScripts") {
  static readonly make = (
    scripts: ReadonlyArray<FakeScript>,
    probes: ReadonlyArray<FakeProbe> = [],
    wedged: ReadonlySet<number> = new Set()
  ): Effect.Effect<ClaudeSdkScripts["Service"]> =>
    Effect.gen(function* () {
      const runs = yield* Ref.make<ReadonlyArray<FakeRun>>([]);

      const sessions = yield* Ref.make<
        ReadonlyMap<string, ReadonlyArray<SessionEntry>>
      >(new Map());

      const forks = yield* Ref.make<ReadonlyArray<FakeFork>>([]);

      const probed = yield* Ref.make<ReadonlyArray<ProbeOptions>>([]);

      return ClaudeSdkScripts.of({
        scripts,
        runs,
        sessions,
        forks,
        probes,
        probed,
        wedged,
      });
    });
}

export class ClaudeSdk extends Context.Service<
  ClaudeSdk,
  {
    open(
      options: ChildOptions,
      onToolCall: ToolHandler
    ): Effect.Effect<ClaudeQuery, ClaudeStartError, Scope.Scope>;
    fork(
      sessionId: string,
      upTo: Option.Option<string>,
      cwd: string
    ): Effect.Effect<string, ClaudeSessionError>;
    entries(
      sessionId: string,
      cwd: string
    ): Effect.Effect<ReadonlyArray<SessionEntry>, ClaudeSessionError>;
    probe(options: ProbeOptions): Effect.Effect<RawProbe, ClaudeProbeError>;
    readonly sdkVersion: string;
  }
>()("cairn/bridge/ClaudeSdk") {
  static readonly layer = Layer.sync(ClaudeSdk, () => {
    const open = Effect.fn("ClaudeSdk.open")(function* (
      options: ChildOptions,
      onToolCall: ToolHandler
    ) {
      const refused = refuseBuiltinTools(options);

      if (Option.isSome(refused)) {
        return yield* new ClaudeStartError({
          message:
            "Claude bridge refused to start a child with Claude Code tools of its own; every tool must be pi's.",
          reason: "Refused",
        });
      }

      const input = yield* openPromptStream;
      const run: Runner = yield* FiberSet.makeRuntimePromise();
      const mcp = toolServer(options, onToolCall, run);

      const child = yield* Effect.try({
        try: (): Query =>
          query({
            prompt: promptIterable(input, run),
            options: sdkOptions(options, mcp),
          }),
        catch: (cause) =>
          new ClaudeStartError({
            message: `Claude Code did not start: ${thrownText(cause)}`,
            reason: "SpawnFailed",
            cause,
          }),
      });

      const close = Effect.sync(() => {
        child.close();
      });

      yield* Effect.addFinalizer(() =>
        Effect.andThen(input.fail("Claude Code child closed."), close)
      );

      const events = Stream.fromAsyncIterable(
        child,
        (cause) =>
          new ClaudeQueryError({
            message: `Claude Code child failed: ${thrownText(cause)}`,
            cause,
          })
      ).pipe(
        Stream.map((message) => decodeClaudeEvent(message)),
        Stream.filter(Option.isSome),
        Stream.map((event) => event.value)
      );

      return {
        events,
        input,
        interrupt: Effect.ignore(
          Effect.tryPromise(async () => await child.interrupt())
        ),
        close,
      };
    });

    const fork = Effect.fn("ClaudeSdk.fork")(function* (
      sessionId: string,
      upTo: Option.Option<string>,
      cwd: string
    ) {
      const result = yield* Effect.tryPromise({
        try: async () =>
          await forkSession(
            sessionId,
            Option.match(upTo, {
              onNone: () => ({ dir: cwd }),
              onSome: (upToMessageId) => ({ dir: cwd, upToMessageId }),
            })
          ),
        catch: (cause) =>
          new ClaudeSessionError({
            message: `Forking Claude Code session ${sessionId} failed: ${thrownText(cause)}`,
            operation: "fork",
            sessionId,
            cause,
          }),
      });

      return result.sessionId;
    });

    const entries = Effect.fn("ClaudeSdk.entries")(function* (
      sessionId: string,
      cwd: string
    ) {
      const messages = yield* Effect.tryPromise({
        try: async () => await getSessionMessages(sessionId, { dir: cwd }),
        catch: (cause) =>
          new ClaudeSessionError({
            message: `Reading Claude Code session ${sessionId} failed: ${thrownText(cause)}`,
            operation: "read",
            sessionId,
            cause,
          }),
      });

      return messages.map(sessionEntry);
    });

    return ClaudeSdk.of({
      open,
      fork,
      entries,
      probe: realProbe,
      sdkVersion: sdkVersion(),
    });
  });

  static readonly layerTest = Layer.effect(
    ClaudeSdk,
    Effect.gen(function* () {
      const fake = yield* ClaudeSdkScripts;
      const started = yield* Ref.make(0);
      const forks = yield* Ref.make(0);

      const updateRun = (index: number, change: (run: FakeRun) => FakeRun) =>
        Ref.update(fake.runs, (runs) =>
          runs.map((run, at) => (at === index ? change(run) : run))
        );

      const record = (sessionId: string, entry: SessionEntry) =>
        Ref.update(fake.sessions, (sessions) =>
          new Map(sessions).set(
            sessionId,
            Arr.append(sessions.get(sessionId) ?? [], entry)
          )
        );

      const open = Effect.fn("ClaudeSdk.open")(function* (
        options: ChildOptions,
        onToolCall: ToolHandler
      ) {
        const refused = refuseBuiltinTools(options);

        if (Option.isSome(refused)) {
          return yield* new ClaudeStartError({
            message:
              "Claude bridge refused to start a child with Claude Code tools of its own; every tool must be pi's.",
            reason: "Refused",
          });
        }

        const index = yield* Ref.getAndUpdate(started, (n) => n + 1);
        const script = fake.scripts[index];

        if (script === undefined) {
          return yield* new ClaudeStartError({
            message: `No script for child ${index + 1}.`,
            reason: "SpawnFailed",
          });
        }

        yield* Ref.update(fake.runs, (runs) => [
          ...runs,
          { options, interrupted: 0, closed: 0 },
        ]);

        const input = yield* openPromptStream;

        const out = yield* Queue.unbounded<
          ClaudeEvent,
          ClaudeQueryError | Cause.Done
        >();

        const closed = yield* Deferred.make<true>();

        const written = yield* Queue.unbounded<PromptMessage, Cause.Done>();
        const writtenLog = yield* Ref.make<ReadonlyArray<PromptMessage>>([]);

        const session = yield* Ref.make(Option.none<string>());

        const writeEntry = (event: ClaudeEvent) =>
          Effect.gen(function* () {
            if (event.type === "system" && "session_id" in event) {
              yield* Ref.set(session, Option.some(event.session_id));

              return;
            }

            const sessionId = yield* Ref.get(session);

            if (
              event.type !== "assistant" ||
              Predicate.isNotNullish(event.parent_tool_use_id) ||
              Option.isNone(sessionId)
            ) {
              return;
            }

            const chain =
              (yield* Ref.get(fake.sessions)).get(sessionId.value) ?? [];

            if (chain.some((entry) => entry.uuid === event.uuid)) {
              return;
            }

            yield* record(sessionId.value, {
              uuid: event.uuid,
              role: "assistant",
              toolUseIds: event.message.content.flatMap((block) =>
                block.type === "tool_use" && "id" in block ? [block.id] : []
              ),
              toolResultIds: [],
            });
          });

        const reads = Effect.gen(function* () {
          let next = yield* input.take;

          while (Option.isSome(next)) {
            const message = next.value;

            yield* Ref.update(writtenLog, (log) => [...log, message]);
            yield* Queue.offer(written, message);
            next = yield* input.take;
          }

          yield* Queue.end(written);
        });

        const pump = yield* Effect.forkDetach(
          fake.wedged.has(index) ? Effect.never : reads
        );

        const io: FakeIO = {
          options,
          nextPrompt: Effect.option(Queue.take(written)),
          written: Ref.get(writtenLog),
          callTool: (name, toolUseId, signal) =>
            onToolCall({
              toolUseId,
              name,
              signal: Option.fromNullishOr(signal),
            }),
          emit: (...events) =>
            Effect.gen(function* () {
              for (const event of events) {
                yield* writeEntry(event);
              }

              yield* Queue.offerAll(out, events);
            }),
          emitUnwritten: (...events) =>
            Effect.asVoid(Queue.offerAll(out, events)),
          record,
          die: (message) =>
            Effect.asVoid(Queue.fail(out, new ClaudeQueryError({ message }))),
          stopReading: Fiber.interrupt(pump),
        };

        const fiber = yield* Effect.forkDetach(
          Effect.raceFirst(
            Effect.andThen(script(io), Queue.end(out)),
            Deferred.await(closed)
          )
        );

        const close = Effect.gen(function* () {
          yield* updateRun(index, (run) => ({
            ...run,
            closed: run.closed + 1,
          }));
          yield* Deferred.succeed(closed, true);
          yield* Queue.end(out);
        });

        yield* Effect.addFinalizer(() =>
          Effect.andThen(input.fail("Claude Code child closed."), close).pipe(
            Effect.andThen(Fiber.interrupt(fiber)),
            Effect.andThen(Fiber.interrupt(pump))
          )
        );

        return {
          events: Stream.fromQueue(out),
          input,
          interrupt: updateRun(index, (run) => ({
            ...run,
            interrupted: run.interrupted + 1,
          })),
          close,
        };
      });

      const fork = Effect.fn("ClaudeSdk.fork")(function* (
        sessionId: string,
        upTo: Option.Option<string>,
        _cwd: string
      ) {
        yield* Ref.update(fake.forks, (all) => [...all, { sessionId, upTo }]);

        const sessions = yield* Ref.get(fake.sessions);
        const chain = sessions.get(sessionId) ?? [];

        const cut = Option.match(upTo, {
          onNone: () => chain.length,
          onSome: (uuid) => chain.findIndex((entry) => entry.uuid === uuid) + 1,
        });

        const n = yield* Ref.getAndUpdate(forks, (count) => count + 1);
        const forked = `fork-${n + 1}-of-${sessionId}`;

        yield* Ref.update(fake.sessions, (all) =>
          new Map(all).set(forked, chain.slice(0, cut))
        );

        return forked;
      });

      const entries = Effect.fn("ClaudeSdk.entries")(function* (
        sessionId: string,
        _cwd: string
      ) {
        const sessions = yield* Ref.get(fake.sessions);

        return sessions.get(sessionId) ?? [];
      });

      const probe = Effect.fn("ClaudeSdk.probe")(function* (
        options: ProbeOptions
      ) {
        const index = yield* Ref.getAndUpdate(fake.probed, (all) => [
          ...all,
          options,
        ]).pipe(Effect.map((all) => all.length));

        const answer =
          fake.probes[Math.min(index, fake.probes.length - 1)] ??
          Effect.fail(
            new ClaudeProbeError({ message: "No scripted usage probe." })
          );

        return yield* answer;
      });

      return ClaudeSdk.of({
        open,
        fork,
        entries,
        probe,
        sdkVersion: "scripted",
      });
    })
  );
}
