import type {
  ToolExecutionResult,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { Cause, Exit, Option, Schema } from "effect";
import type { Effect } from "effect";

import { JsonObject } from "./ExecutorMcp.ts";
import type {
  ExecutorMcpError,
  ExecutorTool,
  ExecutorToolResult,
} from "./ExecutorMcp.ts";

export interface EffectRunner {
  run<A, E>(
    effect: Effect.Effect<A, E>,
    signal: AbortSignal | undefined
  ): Promise<Exit.Exit<A, E>>;
}

export const EXECUTOR_TOOL_PREFIX = "executor_";

export const INTERRUPTED_TEXT =
  "The Executor call was interrupted and is not retried: it may have run. Check the current state with a safe read before running anything again.";

const NOT_TOOL_NAME = /[^A-Za-z0-9_-]+/gu;

export const durableToolName = (prefix: string, name: string): string =>
  `${prefix}${name}`.replaceAll(NOT_TOOL_NAME, "_").slice(0, 128);

const decodeArgs = Schema.decodeUnknownOption(JsonObject);

export const executionResultOf = (
  exit: Exit.Exit<ExecutorToolResult, ExecutorMcpError>
): ToolExecutionResult =>
  Exit.match(exit, {
    onSuccess: (result): ToolExecutionResult => ({
      output: [
        ...(result.text.length > 0
          ? [{ type: "text" as const, text: result.text }]
          : []),
        ...result.images.map((image) => ({
          type: "image" as const,
          data: image.data,
          mimeType: image.mimeType,
        })),
      ],
      isError: result.isError,
      ...Option.match(result.structured, {
        onNone: () => ({}),
        onSome: (details) => ({ details }),
      }),
    }),
    onFailure: (cause): ToolExecutionResult => ({
      output: [
        {
          type: "text",
          text: Option.match(Cause.findErrorOption(cause), {
            onNone: () => INTERRUPTED_TEXT,
            onSome: (failure) => failure.message,
          }),
        },
      ],
      isError: true,
    }),
  });

export interface ExecutorToolBridge {
  readonly tools: ReadonlyArray<ExecutorTool>;
  readonly runner: EffectRunner;
  call(
    name: string,
    args: JsonObject
  ): Effect.Effect<ExecutorToolResult, ExecutorMcpError>;
  readonly prefix?: string;
}

export const runExecutorTool = async (
  bridge: ExecutorToolBridge,
  toolName: string,
  args: unknown,
  signal: AbortSignal | undefined
): Promise<ToolExecutionResult> => {
  const decoded = decodeArgs(args);

  if (Option.isNone(decoded)) {
    return {
      output: [
        {
          type: "text",
          text: `The ${toolName} arguments must be a JSON object.`,
        },
      ],
      isError: true,
    };
  }

  const exit = await bridge.runner.run(
    bridge.call(toolName, decoded.value),
    signal
  );

  return executionResultOf(exit);
};

export const executorToolRegistrations = (
  bridge: ExecutorToolBridge
): ReadonlyArray<ToolRegistration> =>
  bridge.tools.map((tool): ToolRegistration => ({
    name: durableToolName(bridge.prefix ?? EXECUTOR_TOOL_PREFIX, tool.name),
    description: Option.getOrElse(
      tool.description,
      () => `Executor tool ${tool.name}.`
    ),
    parameters: tool.inputSchema,
    replay: "unsafe",
    execute: async (args, _api, context) =>
      await runExecutorTool(bridge, tool.name, args, context.abortSignal),
  }));
