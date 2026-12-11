import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  ConversationId,
  Extension,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { defineExtension } from "@earendil-works/pi-durable";
import {
  Cause,
  Context,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Result,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { durableRunner } from "../pi/Durable.ts";
import type { DurableRunner } from "../pi/Durable.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import { ANTHROPIC_AUTH_ENV } from "../providers/AnthropicGuard.ts";
import { PROVIDER_DESCRIPTORS } from "../providers/ProviderAuthMethod.ts";
import { TranscriptHub } from "../transcript/TranscriptHub.ts";
import {
  backgroundCommands,
  COMMAND_TIME_LIMIT,
  MAX_LIVE_COMMANDS,
} from "./BackgroundCommands.ts";
import { withTrailerHook } from "./CommitTrailer.ts";
import { toolArgumentsDecoder, toolParameters } from "./SchemaParams.ts";
import type { GatedToolSpec, ToolAction } from "./ToolAction.ts";

export const CODING_TOOLS_EXTENSION = "cairn.coding-tools";

export const MAX_OUTPUT_BYTES = 50 * 1024;

export const MAX_OUTPUT_LINES = 2000;

export const BASH_DEFAULT_TIMEOUT_SECONDS = 120;

export const BASH_MAX_TIMEOUT_SECONDS = 600;

export const READ_FILE = "read_file";
export const WRITE_FILE = "write_file";
export const EDIT_FILE = "edit_file";
export const BASH = "bash";
export const GLOB = "glob";
export const GREP = "grep";

export class ToolFailed extends Schema.TaggedError<ToolFailed>()("ToolFailed", {
  tool: Schema.String,
  message: Schema.String,
}) {}

export interface ToolCallScope {
  readonly cwd: string;
  readonly threadId: Option.Option<ThreadId>;
  readonly conversationId: ConversationId;
  readonly callId: string;
}

export interface ToolOutcome {
  readonly text: string;
  readonly isError: boolean;
}

export interface EffectTool<A, R> {
  readonly name: string;
  readonly description: string;
  readonly parameters: Schema.Codec<A, unknown>;
  readonly action: ToolAction;
  readonly replay: "safe" | "unsafe";
  summarize(args: A): string;
  run(args: A, scope: ToolCallScope): Effect.Effect<ToolOutcome, ToolFailed, R>;
}

const encoder = new TextEncoder();

const decoder = new TextDecoder();

export type Retain = "head" | "tail";

export const MAX_BUFFER_BYTES = 2 * MAX_OUTPUT_BYTES;

const NEWLINE = 0x0a;

const isContinuation = (byte: number | undefined): boolean =>
  byte !== undefined && byte >= 0x80 && byte < 0xc0;

const alignStart = (bytes: Uint8Array, start: number): number => {
  let index = start;

  while (index < bytes.length && isContinuation(bytes[index])) {
    index += 1;
  }

  return index;
};

const alignEnd = (bytes: Uint8Array, end: number): number => {
  let index = end;

  while (index > 0 && index < bytes.length && isContinuation(bytes[index])) {
    index -= 1;
  }

  return index;
};

const truncationNote = (omitted: number): string =>
  `[output truncated: ${omitted} bytes omitted]`;

const withoutPartialLine = (
  lines: ReadonlyArray<string>,
  retain: Retain,
  partial: boolean
): ReadonlyArray<string> => {
  if (!partial || lines.length <= 1) {
    return lines;
  }

  return retain === "head" ? lines.slice(0, -1) : lines.slice(1);
};

const keptLines = (
  lines: ReadonlyArray<string>,
  retain: Retain,
  partial: boolean
): ReadonlyArray<string> => {
  const whole = withoutPartialLine(lines, retain, partial);

  return retain === "head"
    ? whole.slice(0, MAX_OUTPUT_LINES - 1)
    : whole.slice(-(MAX_OUTPUT_LINES - 1));
};

const cutsLine = (
  bytes: Uint8Array,
  retain: Retain,
  start: number,
  end: number,
  dropped: number
): boolean => {
  if (retain === "head") {
    return end < bytes.length
      ? bytes[end] !== NEWLINE && bytes[end - 1] !== NEWLINE
      : dropped > 0;
  }

  return start > 0 ? bytes[start - 1] !== NEWLINE : dropped > 0;
};

export const truncateBytes = (
  bytes: Uint8Array,
  retain: Retain,
  dropped: number
): string => {
  if (dropped === 0 && bytes.length <= MAX_OUTPUT_BYTES) {
    const text = decoder.decode(bytes);

    if (text.split("\n").length <= MAX_OUTPUT_LINES) {
      return text;
    }
  }

  const total = bytes.length + dropped;
  const budget = Math.max(
    0,
    MAX_OUTPUT_BYTES - encoder.encode(truncationNote(total)).length - 1
  );

  const start =
    retain === "head"
      ? 0
      : alignStart(bytes, Math.max(0, bytes.length - budget));
  const end =
    retain === "head"
      ? alignEnd(bytes, Math.min(budget, bytes.length))
      : bytes.length;

  const partial = cutsLine(bytes, retain, start, end, dropped);

  const kept = keptLines(
    decoder.decode(bytes.subarray(start, end)).split("\n"),
    retain,
    partial
  ).join("\n");

  const note = truncationNote(total - encoder.encode(kept).length);

  return retain === "head" ? `${kept}\n${note}` : `${note}\n${kept}`;
};

export const truncateOutput = (text: string, retain: Retain): string =>
  truncateBytes(encoder.encode(text), retain, 0);

interface Captured {
  readonly bytes: Uint8Array;
  readonly dropped: number;
}

const concatBytes = (
  chunks: ReadonlyArray<Uint8Array>,
  length: number
): Uint8Array => {
  const joined = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }

  return joined;
};

const makeCapture = (retain: Retain) => {
  const chunks: Array<Uint8Array> = [];
  let kept = 0;
  let dropped = 0;

  const keepHead = (chunk: Uint8Array) => {
    const room = Math.max(0, MAX_BUFFER_BYTES - kept);
    const taken = chunk.subarray(0, Math.min(room, chunk.length));

    if (taken.length > 0) {
      chunks.push(taken);
      kept += taken.length;
    }

    dropped += chunk.length - taken.length;
  };

  const keepTail = (chunk: Uint8Array) => {
    const taken = chunk.subarray(Math.max(0, chunk.length - MAX_BUFFER_BYTES));

    dropped += chunk.length - taken.length;
    chunks.push(taken);
    kept += taken.length;

    let [first] = chunks;

    while (first !== undefined && kept - first.length >= MAX_BUFFER_BYTES) {
      chunks.shift();
      kept -= first.length;
      dropped += first.length;
      [first] = chunks;
    }
  };

  return {
    push: retain === "head" ? keepHead : keepTail,
    finish: (): Captured => {
      const joined = concatBytes(chunks, kept);
      const excess = Math.max(0, joined.length - MAX_BUFFER_BYTES);

      return {
        bytes: joined.subarray(excess),
        dropped: dropped + excess,
      };
    },
  };
};

const SECRET_ENV_NAMES: ReadonlySet<string> = new Set([
  ...ANTHROPIC_AUTH_ENV,
  ...PROVIDER_DESCRIPTORS.flatMap((descriptor) => descriptor.envVars),
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY",
  "OPENCODE_API_KEY",
  "OPENCODE_GO_API_KEY",
]);

const SECRET_ENV_PATTERN =
  /^(?:ANTHROPIC_|CLAUDE_CODE_)|^CAIRN_(?:.*_)?(?:SECRET|TOKEN|KEY)$/u;

export const isSecretEnvName = (name: string): boolean =>
  SECRET_ENV_NAMES.has(name) || SECRET_ENV_PATTERN.test(name);

export const sanitizedEnvironment = (
  source: Readonly<Record<string, string | undefined>>
): Readonly<Record<string, string>> => {
  const env: Record<string, string> = {};

  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && !isSecretEnvName(name)) {
      env[name] = value;
    }
  }

  return env;
};

const childEnvironment = Effect.sync(() => sanitizedEnvironment(process.env));

const bashEnvironment = (threadId: Option.Option<ThreadId>) =>
  Effect.map(childEnvironment, (base) =>
    Option.match(threadId, {
      onNone: () => base,
      onSome: (bound) => withTrailerHook(base, bound),
    })
  );

const ok = (text: string): ToolOutcome => ({ text, isError: false });

const PathArgument = Schema.String.check(Schema.isMinLength(1)).annotate({
  description: "A path relative to the working directory.",
});

const OptionalSearchPath = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "File or directory to search, relative to the working directory. Default: the working directory.",
  })
);

const ReadFileArgs = Schema.Struct({
  path: PathArgument,
  offset: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description: "First line to read, counting from 1.",
    })
  ),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description: "Most lines to read.",
    })
  ),
});

const WriteFileArgs = Schema.Struct({
  path: PathArgument,
  content: Schema.String.annotate({ description: "The whole new content." }),
});

const EditFileArgs = Schema.Struct({
  path: PathArgument,
  oldText: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "Exact text to replace.",
  }),
  newText: Schema.String.annotate({ description: "Replacement text." }),
  replaceAll: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Replace every occurrence instead of exactly one.",
    })
  ),
});

const BashArgs = Schema.Struct({
  command: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "A bash command line, run in the working directory.",
  }),
  timeoutSeconds: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: BASH_MAX_TIMEOUT_SECONDS })
    ).annotate({
      description: `Timeout in seconds; default ${BASH_DEFAULT_TIMEOUT_SECONDS}, at most ${BASH_MAX_TIMEOUT_SECONDS}.`,
    })
  ),
  background: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: `Run it in the background for up to ${String(Duration.toHours(COMMAND_TIME_LIMIT))} hours, for long builds and test runs: bash returns at once with the command's id, and when it ends its exit code and the end of its output arrive as a note that wakes this thread. timeoutSeconds does not apply. At most ${String(MAX_LIVE_COMMANDS)} run at once per thread, and stopping the thread ends them. A file request_secret gave is removed soon after the turn ends, so the command must read it at its start.`,
    })
  ),
});

const GlobArgs = Schema.Struct({
  pattern: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "A glob such as src/**/*.ts.",
  }),
  path: OptionalSearchPath,
});

const GrepArgs = Schema.Struct({
  pattern: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "A Rust regular expression.",
  }),
  path: OptionalSearchPath,
  glob: Schema.optionalKey(
    Schema.String.annotate({
      description: "Only search files matching this glob, such as *.ts.",
    })
  ),
  ignoreCase: Schema.optionalKey(Schema.Boolean),
});

const failed = (tool: string, message: string) =>
  new ToolFailed({ tool, message });

const isWithin = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);

  return (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const outside = (tool: string, scope: ToolCallScope, target: string) =>
  failed(
    tool,
    `${tool} refused ${target}: it is outside the working directory ${scope.cwd}. Use a path inside the workspace.`
  );

const throughLink = (tool: string, scope: ToolCallScope, target: string) =>
  failed(
    tool,
    `${tool} refused ${target}: it resolves through a symlink outside the working directory ${scope.cwd}. Use a path inside the workspace.`
  );

const fsFailure = (tool: string, target: string) =>
  Effect.mapError((cause: { readonly message: string }) =>
    failed(tool, `${tool} could not use ${target}: ${cause.message}`)
  );

const countOf = (haystack: string, needle: string): number =>
  haystack.split(needle).length - 1;

export class ReadOnlyRoots extends Context.Reference<ReadonlyArray<string>>(
  "cairn/harness/tools/CodingTools/ReadOnlyRoots",
  { defaultValue: () => [] }
) {}

export class CodingTools extends Context.Service<
  CodingTools,
  {
    readonly extension: Extension;
    readonly gated: ReadonlyMap<string, GatedToolSpec>;
  }
>()("cairn/harness/tools/CodingTools") {
  static readonly layerNoDeps = Layer.effect(
    CodingTools,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const hub = yield* TranscriptHub;
      const runner = yield* durableRunner;
      const readOnlyRoots = yield* ReadOnlyRoots;
      const background = yield* backgroundCommands(bashEnvironment);

      const realParent = (
        candidate: string
      ): Effect.Effect<Option.Option<string>> => {
        const parent = path.dirname(candidate);

        return parent === candidate
          ? Effect.succeedNone
          : Effect.map(realTarget(parent), (real) =>
              Option.map(real, (found) =>
                path.join(found, path.basename(candidate))
              )
            );
      };

      const realTarget = (
        candidate: string
      ): Effect.Effect<Option.Option<string>> =>
        fs.realPath(candidate).pipe(
          Effect.matchEffect({
            onSuccess: Effect.succeedSome,
            onFailure: () =>
              fs.lstat(candidate).pipe(
                Effect.matchEffect({
                  onSuccess: () => Effect.succeedNone,
                  onFailure: () => realParent(candidate),
                })
              ),
          })
        );

      const confine = Effect.fnUntraced(function* (
        tool: string,
        scope: ToolCallScope,
        target: string
      ) {
        const resolved = path.resolve(scope.cwd, target);

        if (!isWithin(scope.cwd, resolved)) {
          return yield* outside(tool, scope, target);
        }

        const root = yield* fs
          .realPath(scope.cwd)
          .pipe(fsFailure(tool, scope.cwd));
        const real = yield* realTarget(resolved);

        if (Option.isNone(real) || !isWithin(root, real.value)) {
          return yield* throughLink(tool, scope, target);
        }

        return real.value;
      });

      const readOnlyTarget = Effect.fnUntraced(function* (target: string) {
        if (!path.isAbsolute(target)) {
          return Option.none<string>();
        }

        const resolved = path.resolve(target);
        const root = readOnlyRoots.find((candidate) =>
          isWithin(candidate, resolved)
        );

        if (root === undefined) {
          return Option.none<string>();
        }

        const realRoot = yield* fs
          .realPath(root)
          .pipe(Effect.orElseSucceed(() => root));
        const real = yield* realTarget(resolved);

        return Option.filter(real, (found) => isWithin(realRoot, found));
      });

      const confineRead = Effect.fnUntraced(function* (
        scope: ToolCallScope,
        target: string
      ) {
        const readable = yield* readOnlyTarget(target);

        return Option.isSome(readable)
          ? readable.value
          : yield* confine(READ_FILE, scope, target);
      });

      const collect = Effect.fnUntraced(function* (
        tool: string,
        command: ChildProcess.Command,
        retain: Retain,
        onChunk: (chunk: string) => Effect.Effect<void>
      ) {
        const handle = yield* spawner
          .spawn(command)
          .pipe(
            Effect.mapError((cause) =>
              failed(tool, `${tool} could not start: ${cause.message}`)
            )
          );
        const capture = makeCapture(retain);
        const streamDecoder = new TextDecoder();

        yield* handle.all.pipe(
          Stream.runForEach((chunk) => {
            capture.push(chunk);

            const text = streamDecoder.decode(chunk, { stream: true });

            return text === "" ? Effect.void : onChunk(text);
          }),
          Effect.mapError((cause) =>
            failed(tool, `${tool} output failed: ${cause.message}`)
          )
        );

        const exitCode = yield* handle.exitCode.pipe(
          Effect.mapError((cause) =>
            failed(
              tool,
              `${tool} did not report an exit code: ${cause.message}`
            )
          )
        );

        return { ...capture.finish(), exitCode: Number(exitCode) };
      }, Effect.scoped);

      const search = Effect.fnUntraced(function* (
        tool: string,
        argv: ReadonlyArray<string>,
        scope: ToolCallScope,
        empty: string
      ) {
        const [file = "rg", ...rest] = argv;
        const env = yield* childEnvironment;
        const ran = yield* collect(
          tool,
          ChildProcess.make(file, rest, {
            cwd: scope.cwd,
            env,
            extendEnv: false,
            stdin: "ignore",
          }),
          "head",
          () => Effect.void
        );
        const output = decoder.decode(ran.bytes);

        if (ran.exitCode === 1 && output.trim() === "" && ran.dropped === 0) {
          return ok(empty);
        }

        if (ran.exitCode !== 0) {
          return {
            text: truncateBytes(ran.bytes, "head", ran.dropped),
            isError: true,
          };
        }

        if (ran.dropped > 0) {
          return ok(truncateBytes(ran.bytes, "head", ran.dropped));
        }

        const found = output.trimEnd();

        return ok(found.trim() === "" ? empty : truncateOutput(found, "head"));
      });

      const readFile: EffectTool<typeof ReadFileArgs.Type, never> = {
        name: READ_FILE,
        description:
          "Read a text file in the working directory, or a file the user attached at the path its message gives. Long files are cut; pass offset and limit to read a part.",
        parameters: ReadFileArgs,
        action: "read",
        replay: "safe",
        summarize: (args) => `read ${args.path}`,
        run: Effect.fnUntraced(function* (args, scope) {
          const target = yield* confineRead(scope, args.path);
          const text = yield* fs
            .readFileString(target)
            .pipe(fsFailure(READ_FILE, args.path));
          const lines = text.split("\n");
          const first = (args.offset ?? 1) - 1;
          const taken = lines.slice(
            first,
            args.limit === undefined ? undefined : first + args.limit
          );

          return ok(truncateOutput(taken.join("\n"), "head"));
        }),
      };

      const writeFile: EffectTool<typeof WriteFileArgs.Type, never> = {
        name: WRITE_FILE,
        description:
          "Write a whole file in the working directory, creating it and its directories when absent.",
        parameters: WriteFileArgs,
        action: "edit",
        replay: "safe",
        summarize: (args) => `write ${args.path}`,
        run: Effect.fnUntraced(function* (args, scope) {
          const target = yield* confine(WRITE_FILE, scope, args.path);

          yield* fs
            .makeDirectory(path.dirname(target), { recursive: true })
            .pipe(fsFailure(WRITE_FILE, args.path));
          yield* fs
            .writeFileString(target, args.content)
            .pipe(fsFailure(WRITE_FILE, args.path));

          return ok(
            `Wrote ${encoder.encode(args.content).length} bytes to ${args.path}.`
          );
        }),
      };

      const editFile: EffectTool<typeof EditFileArgs.Type, never> = {
        name: EDIT_FILE,
        description:
          "Replace exact text in a file of the working directory: one occurrence, or every one with replaceAll.",
        parameters: EditFileArgs,
        action: "edit",
        replay: "safe",
        summarize: (args) => `edit ${args.path}`,
        run: Effect.fnUntraced(function* (args, scope) {
          const target = yield* confine(EDIT_FILE, scope, args.path);
          const text = yield* fs
            .readFileString(target)
            .pipe(fsFailure(EDIT_FILE, args.path));
          const found = countOf(text, args.oldText);

          if (found === 0) {
            return yield* failed(
              EDIT_FILE,
              `edit_file found no occurrence of oldText in ${args.path}. Read the file and copy the exact text.`
            );
          }

          if (found > 1 && args.replaceAll !== true) {
            return yield* failed(
              EDIT_FILE,
              `edit_file found ${found} occurrences of oldText in ${args.path}. Add surrounding text to make it unique, or pass replaceAll.`
            );
          }

          yield* fs
            .writeFileString(
              target,
              text.split(args.oldText).join(args.newText)
            )
            .pipe(fsFailure(EDIT_FILE, args.path));

          return ok(
            `Replaced ${found} ${found === 1 ? "occurrence" : "occurrences"} in ${args.path}.`
          );
        }),
      };

      const bash: EffectTool<typeof BashArgs.Type, never> = {
        name: BASH,
        description: `Run a bash command in the working directory. Output is cut to its tail. Without timeoutSeconds a command stops after ${BASH_DEFAULT_TIMEOUT_SECONDS} seconds. With background, it returns at once and the command's end arrives later as a note.`,
        parameters: BashArgs,
        action: "execute",
        replay: "unsafe",
        summarize: (args) =>
          args.background === true
            ? `bash (background): ${args.command}`
            : `bash: ${args.command}`,
        run: Effect.fnUntraced(function* (args, scope) {
          const env = yield* bashEnvironment(scope.threadId);
          const seconds = args.timeoutSeconds ?? BASH_DEFAULT_TIMEOUT_SECONDS;

          const ran = yield* collect(
            BASH,
            ChildProcess.make("bash", ["-c", args.command], {
              cwd: scope.cwd,
              env,
              extendEnv: false,
              detached: true,
              stdin: "ignore",
            }),
            "tail",
            (chunk) =>
              hub.publish(scope.conversationId, {
                _tag: "ToolOutput",
                callId: scope.callId,
                chunk,
              })
          ).pipe(Effect.timeoutOption(Duration.seconds(seconds)));

          if (Option.isNone(ran)) {
            return {
              text: `bash stopped the command after ${seconds} seconds. Pass a longer timeoutSeconds, up to ${BASH_MAX_TIMEOUT_SECONDS}, or run it in the background.`,
              isError: true,
            };
          }

          const output = truncateBytes(
            ran.value.bytes,
            "tail",
            ran.value.dropped
          );

          return ran.value.exitCode === 0
            ? ok(output === "" ? "(no output)" : output)
            : {
                text: `${output}\n[exit code ${ran.value.exitCode}]`.trimStart(),
                isError: true,
              };
        }),
      };

      const glob: EffectTool<typeof GlobArgs.Type, never> = {
        name: GLOB,
        description:
          "List files matching a glob, one path per line, sorted. Respects .gitignore.",
        parameters: GlobArgs,
        action: "read",
        replay: "safe",
        summarize: (args) => `glob ${args.pattern}`,
        run: Effect.fnUntraced(function* (args, scope) {
          yield* confine(GLOB, scope, args.path ?? ".");

          return yield* search(
            GLOB,
            [
              "rg",
              "--no-config",
              "--no-follow",
              "--files",
              "--sort",
              "path",
              "--color=never",
              "--glob",
              args.pattern,
              ...(args.path === undefined ? [] : ["--", args.path]),
            ],
            scope,
            "No files matched."
          );
        }),
      };

      const grep: EffectTool<typeof GrepArgs.Type, never> = {
        name: GREP,
        description:
          "Search file contents with ripgrep. Returns path:line:text, sorted by path. Respects .gitignore.",
        parameters: GrepArgs,
        action: "read",
        replay: "safe",
        summarize: (args) => `grep ${args.pattern}`,
        run: Effect.fnUntraced(function* (args, scope) {
          yield* confine(GREP, scope, args.path ?? ".");

          return yield* search(
            GREP,
            [
              "rg",
              "--no-config",
              "--no-follow",
              "--line-number",
              "--no-heading",
              "--sort",
              "path",
              "--color=never",
              ...(args.ignoreCase === true ? ["--ignore-case"] : []),
              ...(args.glob === undefined ? [] : ["--glob", args.glob]),
              "--regexp",
              args.pattern,
              ...(args.path === undefined ? [] : ["--", args.path]),
            ],
            scope,
            "No matches."
          );
        }),
      };

      const registrations = [
        registrationOf(readFile, runner),
        registrationOf(writeFile, runner),
        registrationOf(editFile, runner),
        background.withBackground(registrationOf(bash, runner)),
        registrationOf(glob, runner),
        registrationOf(grep, runner),
      ];

      return CodingTools.of({
        extension: defineExtension({
          name: CODING_TOOLS_EXTENSION,
          tools: registrations,
          tasks: [background.task],
        }),
        gated: new Map([
          gatedSpecOf(writeFile),
          gatedSpecOf(editFile),
          gatedSpecOf(bash),
        ]),
      });
    })
  );
}

export const errorResult = (text: string): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  isError: true,
});

const outcomeResult = (
  exit: Exit.Exit<ToolOutcome, ToolFailed>
): ToolExecutionResult =>
  Exit.match(exit, {
    onSuccess: (outcome) => ({
      output: [{ type: "text", text: outcome.text }],
      isError: outcome.isError,
    }),
    onFailure: (cause) =>
      errorResult(
        Option.match(Cause.findErrorOption(cause), {
          onNone: () =>
            Cause.hasInterruptsOnly(cause)
              ? "The tool call was stopped before it finished."
              : Cause.pretty(cause),
          onSome: (failure) => failure.message,
        })
      ),
  });

export const toolScopeOf = async (
  api: ToolExecutionApi,
  context: ChordContext
): Promise<Option.Option<ToolCallScope>> => {
  const agent = await api.agent(context);
  const binding = await readThreadBinding(api, api.conversationId, context);

  return Option.map(Option.fromUndefinedOr(agent.cwd), (cwd) => ({
    cwd,
    threadId: binding.threadId,
    conversationId: api.conversationId,
    callId: api.callId,
  }));
};

export const registrationOf = <A>(
  tool: EffectTool<A, never>,
  runner: DurableRunner
): ToolRegistration => {
  const decode = toolArgumentsDecoder(tool.name, tool.parameters);

  return {
    name: tool.name,
    description: tool.description,
    parameters: toolParameters(tool.parameters),
    replay: tool.replay,
    execute: async (args, api, context) => {
      const decoded = decode(args);

      if (Result.isFailure(decoded)) {
        return errorResult(decoded.failure.message);
      }

      const scope = await toolScopeOf(api, context);

      if (Option.isNone(scope)) {
        return errorResult(
          `${tool.name} has no working directory for this thread, so it cannot run.`
        );
      }

      return outcomeResult(
        await runner.exit(tool.run(decoded.success, scope.value), context)
      );
    },
  };
};

const gatedSpecOf = <A>(
  tool: EffectTool<A, never>
): readonly [string, GatedToolSpec] => {
  const decode = toolArgumentsDecoder(tool.name, tool.parameters);

  return [
    tool.name,
    {
      action: tool.action,
      summarize: (args: unknown) =>
        Result.match(decode(args), {
          onSuccess: (decoded) => tool.summarize(decoded),
          onFailure: () => tool.name,
        }),
    },
  ];
};
